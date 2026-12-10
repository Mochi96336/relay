import { open, stat } from 'node:fs/promises';

/**
 * A recording's shape for the page's waveform (public/media-transport.js):
 * the loudest sample of each of TAKE_PEAK_BINS equal slices, 0..1. Read from
 * the finished WAV when asked for, so every Take has one, older ones too,
 * without a field in the Take's own record.
 */
export const TAKE_PEAK_BINS = 240;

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

export async function readWavPeaks(filePath: string, bins = TAKE_PEAK_BINS): Promise<number[]> {
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const { channels, dataOffset, dataBytes } = await readWavData(handle, size);
    const frameBytes = 2 * channels;
    const frames = Math.floor(dataBytes / frameBytes);
    const peaks = new Array<number>(bins).fill(0);
    if (frames === 0) return peaks;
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
        let loudest = 0;
        for (let k = i * channels; k < stop; k += 1) {
          const value = samples[k];
          const level = value < 0 ? -value : value;
          if (level > loudest) loudest = level;
        }
        if (loudest / 32768 > peaks[bin]) peaks[bin] = loudest / 32768;
        i = stop / channels;
      }
      frame += got;
    }
    return peaks.map((peak) => Math.round(Math.min(1, peak) * 1000) / 1000);
  } finally {
    await handle.close();
  }
}

/**
 * Peaks per Take file, kept while the file is unchanged. Several pages
 * opening the same recording at once share one read.
 */
export class TakePeaksCache {
  readonly #entries = new Map<string, { key: string; peaks: Promise<number[]> }>();

  constructor(private readonly limit = 32) {}

  async get(filePath: string): Promise<number[]> {
    const info = await stat(filePath);
    const key = `${info.size}:${info.mtimeMs}`;
    const known = this.#entries.get(filePath);
    if (known && known.key === key) return known.peaks;
    const peaks = readWavPeaks(filePath);
    this.#entries.delete(filePath);
    this.#entries.set(filePath, { key, peaks });
    while (this.#entries.size > this.limit) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    // A failed read is not kept: the next request tries again.
    peaks.catch(() => {
      if (this.#entries.get(filePath)?.peaks === peaks) this.#entries.delete(filePath);
    });
    return peaks;
  }
}
