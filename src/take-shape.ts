import { open, stat } from 'node:fs/promises';

/**
 * A recording's shape for the page's waveform (public/media-transport.js):
 * the loudness (RMS, dBFS) of each of TAKE_SHAPE_BINS equal slices. Read
 * from the finished WAV when asked for, so every Take has one, older ones
 * too, without a field in the Take's own record.
 *
 * Loudness, not the loudest sample: a mixed Take's peaks sit near -6 dBFS
 * the whole song through (the song plays under every phrase), so a peak
 * waveform is a solid block. The page scales these to the recording's own
 * range (public/audio-shape.js).
 */
export const TAKE_SHAPE_BINS = 240;
/** The floor for a silent slice, in dBFS. */
export const TAKE_SHAPE_FLOOR_DB = -90;

/**
 * Read in slices so a long Take never sits whole in memory, and the event
 * loop (which also paces the room's audio) is never held for long: one
 * slice is about a millisecond of work on the Pi.
 */
const READ_BYTES = 64 * 1024;

type WavData = { channels: number; dataOffset: number; dataBytes: number };

async function readWavData(handle: Awaited<ReturnType<typeof open>>, fileBytes: number): Promise<WavData> {
  const head = Buffer.alloc(12);
  await handle.read(head, 0, 12, 0);
  if (head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV file');
  }
  let channels = 0;
  let offset = 12;
  const chunk = Buffer.alloc(16);
  while (offset + 8 <= fileBytes) {
    await handle.read(chunk, 0, 8, offset);
    const id = chunk.toString('ascii', 0, 4);
    const size = chunk.readUInt32LE(4);
    const body = offset + 8;
    if (id === 'fmt ') {
      await handle.read(chunk, 0, 16, body);
      const format = chunk.readUInt16LE(0);
      const bits = chunk.readUInt16LE(14);
      if (format !== 1 || bits !== 16) throw new Error('not 16-bit PCM');
      channels = chunk.readUInt16LE(2);
    } else if (id === 'data') {
      if (channels < 1) throw new Error('data before fmt');
      // A Take cut off by a crash may still carry the writer's placeholder
      // size (0): then the file's own length is the truth.
      const rest = fileBytes - body;
      const dataBytes = size === 0 || size > rest ? rest : size;
      return { channels, dataOffset: body, dataBytes };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('no data chunk');
}

export async function readWavShape(filePath: string, bins = TAKE_SHAPE_BINS): Promise<number[]> {
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const { channels, dataOffset, dataBytes } = await readWavData(handle, size);
    const frameBytes = 2 * channels;
    const frames = Math.floor(dataBytes / frameBytes);
    const energy = new Array<number>(bins).fill(0);
    const counts = new Array<number>(bins).fill(0);
    if (frames === 0) return energy.map(() => TAKE_SHAPE_FLOOR_DB);
    const sliceBytes = Math.max(frameBytes, Math.floor(READ_BYTES / frameBytes) * frameBytes);
    const buffer = Buffer.alloc(sliceBytes);
    // Little-endian samples, read in place (the Pi and every phone are LE).
    const samples = new Int16Array(buffer.buffer, buffer.byteOffset, sliceBytes / 2);
    let frame = 0;
    while (frame < frames) {
      const want = Math.min(sliceBytes, (frames - frame) * frameBytes);
      const { bytesRead } = await handle.read(buffer, 0, want, dataOffset + frame * frameBytes);
      const got = Math.floor(bytesRead / frameBytes);
      if (got === 0) break;
      let i = 0;
      while (i < got) {
        // The frames of this slice that fall in one bin, scanned together.
        const bin = Math.min(bins - 1, Math.floor(((frame + i) * bins) / frames));
        const binEnd = bin === bins - 1 ? frames : Math.ceil(((bin + 1) * frames) / bins);
        const stop = Math.min(got, binEnd - frame) * channels;
        let sum = 0;
        for (let k = i * channels; k < stop; k += 1) {
          const value = samples[k];
          sum += value * value;
        }
        energy[bin] += sum;
        counts[bin] += stop - i * channels;
        i = stop / channels;
      }
      frame += got;
    }
    return energy.map((sum, bin) => {
      const meanSquare = counts[bin] > 0 ? sum / counts[bin] / (32768 * 32768) : 0;
      const db = meanSquare > 0 ? 10 * Math.log10(meanSquare) : TAKE_SHAPE_FLOOR_DB;
      return Math.round(Math.max(TAKE_SHAPE_FLOOR_DB, db) * 10) / 10;
    });
  } finally {
    await handle.close();
  }
}

/**
 * Shapes per Take file, kept while the file is unchanged. Several pages
 * opening the same recording at once share one read.
 */
export class TakeShapeCache {
  readonly #entries = new Map<string, { key: string; shape: Promise<number[]> }>();

  constructor(private readonly limit = 32) {}

  async get(filePath: string): Promise<number[]> {
    const info = await stat(filePath);
    const key = `${info.size}:${info.mtimeMs}`;
    const known = this.#entries.get(filePath);
    if (known && known.key === key) return known.shape;
    const shape = readWavShape(filePath);
    this.#entries.delete(filePath);
    this.#entries.set(filePath, { key, shape });
    while (this.#entries.size > this.limit) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    // A failed read is not kept: the next request tries again.
    shape.catch(() => {
      if (this.#entries.get(filePath)?.shape === shape) this.#entries.delete(filePath);
    });
    return shape;
  }
}
