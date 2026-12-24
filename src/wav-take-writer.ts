import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { durableRemove, durableRename } from './file-durability.js';

const WAV_HEADER_BYTES = 44;
const MAX_WAV_DATA_BYTES = 0xffff_ffff - 36;
const DEFAULT_MAX_PENDING_BYTES = 8 * 1024 * 1024;

type PositionedWriter = {
  write(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesWritten: number }>;
};

/** Samples to put over a recording's own, from `startSample` of it; may start before it. */
export type WavPcmPatch = { startSample: number; samples: Int16Array };

export type WavFileArtifact = {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  sampleRate: number;
  channels: 1;
  bitsPerSample: 16;
  sampleCount: number;
  durationMs: number;
};

export function encodePcm16WavHeader(sampleRate: number, dataBytes: number) {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) throw new Error('Invalid WAV sample rate.');
  if (!Number.isInteger(dataBytes) || dataBytes < 0 || dataBytes > MAX_WAV_DATA_BYTES || dataBytes % 2 !== 0) {
    throw new Error('Invalid WAV PCM payload length.');
  }

  const channels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(WAV_HEADER_BYTES);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

export async function writeBufferFullyAt(
  writer: PositionedWriter,
  buffer: Buffer,
  position: number,
) {
  let offset = 0;
  while (offset < buffer.byteLength) {
    const remaining = buffer.byteLength - offset;
    const { bytesWritten } = await writer.write(buffer, offset, remaining, position + offset);
    if (!Number.isSafeInteger(bytesWritten) || bytesWritten <= 0 || bytesWritten > remaining) {
      throw new Error('Take WAV header write did not make valid forward progress.');
    }
    offset += bytesWritten;
  }
}

/**
 * Streams the already-authoritative server mix directly to disk.
 *
 * The file stays as `.wav.part` while recording. Only finalization patches the
 * RIFF sizes and renames it to `.wav`, so an interrupted writer can never be
 * mistaken for a ready Take artifact.
 *
 * Disk I/O is never allowed to stall the mixer. Node may buffer a short burst
 * internally, but an unhealthy filesystem is bounded: if the pending write
 * queue grows beyond the configured ceiling the Take fails explicitly instead
 * of turning recording backpressure into unbounded process memory.
 */
export class WavTakeWriter {
  readonly takeId: string;
  readonly sampleRate: number;
  readonly fileName: string;
  readonly filePath: string;

  private readonly partPath: string;
  private readonly stream: WriteStream;
  private readonly maxPendingBytes: number;
  private readonly maxDataBytes: number;
  private dataBytes = 0;
  private closed = false;
  private finalized = false;
  private failure: Error | null = null;

  constructor(options: {
    directory: string;
    takeId: string;
    sampleRate: number;
    maxPendingBytes?: number;
    maxDataBytes?: number;
    onError?: (error: Error) => void;
  }) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(options.takeId)) throw new Error('Invalid Take ID.');
    if (!Number.isInteger(options.sampleRate) || options.sampleRate <= 0) throw new Error('Invalid Take sample rate.');

    const maxPendingBytes = options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES;
    if (!Number.isInteger(maxPendingBytes) || maxPendingBytes <= 0) {
      throw new Error('Invalid Take WAV pending-byte limit.');
    }

    const requestedMaxDataBytes = options.maxDataBytes ?? MAX_WAV_DATA_BYTES;
    if (!Number.isFinite(requestedMaxDataBytes) || requestedMaxDataBytes <= 0) {
      throw new Error('Invalid Take WAV data-byte limit.');
    }
    const maxDataBytes = Math.floor(Math.min(requestedMaxDataBytes, MAX_WAV_DATA_BYTES) / 2) * 2;
    if (maxDataBytes <= 0) throw new Error('Invalid Take WAV data-byte limit.');

    mkdirSync(options.directory, { recursive: true });
    this.takeId = options.takeId;
    this.sampleRate = options.sampleRate;
    this.maxPendingBytes = maxPendingBytes;
    this.maxDataBytes = maxDataBytes;
    this.fileName = `${options.takeId}.wav`;
    this.filePath = path.join(options.directory, this.fileName);
    this.partPath = `${this.filePath}.part`;
    this.stream = createWriteStream(this.partPath, { flags: 'wx' });
    this.stream.on('error', (error) => {
      if (this.failure) return;
      this.failure = error;
      options.onError?.(error);
    });
    this.stream.write(encodePcm16WavHeader(this.sampleRate, 0));
  }

  get sampleCount() {
    return this.dataBytes / 2;
  }

  /** Whether `byteLength` more PCM stays within this Take's storage budget. */
  fits(byteLength: number) {
    return this.dataBytes + byteLength <= this.maxDataBytes;
  }

  append(frame: Buffer) {
    if (this.closed) throw new Error('Take WAV writer is closed.');
    if (this.failure) throw this.failure;
    if (frame.byteLength % 2 !== 0) throw new Error('Take PCM frame is not 16-bit aligned.');
    if (this.dataBytes + frame.byteLength > this.maxDataBytes) {
      throw new Error('Take exceeded the available WAV storage budget.');
    }
    if (this.stream.writableLength + frame.byteLength > this.maxPendingBytes) {
      throw new Error('Take WAV writer could not keep up with the authoritative mix.');
    }

    this.dataBytes += frame.byteLength;
    this.stream.write(frame);
  }

  /**
   * `patches` replace samples already written, before the file is published. One
   * that cannot be written leaves the recording as it was: `onPatchError` hears
   * of it, and the Take goes on.
   */
  async finalize(
    patches: readonly WavPcmPatch[] = [],
    onPatchError: (error: unknown) => void = () => {},
  ): Promise<WavFileArtifact> {
    if (this.closed) throw new Error('Take WAV writer is already closed.');
    this.closed = true;

    await new Promise<void>((resolve, reject) => {
      if (this.failure) {
        reject(this.failure);
        return;
      }
      const onError = (error: Error) => reject(error);
      this.stream.once('error', onError);
      this.stream.once('finish', () => {
        this.stream.off('error', onError);
        resolve();
      });
      this.stream.end();
    });

    if (this.failure) throw this.failure;
    const handle = await open(this.partPath, 'r+');
    try {
      try {
        for (const patch of patches) await this.writePatch(handle, patch);
      } catch (error) {
        onPatchError(error);
      }
      const header = encodePcm16WavHeader(this.sampleRate, this.dataBytes);
      await writeBufferFullyAt(handle, header, 0);
      await handle.sync();
    } finally {
      await handle.close();
    }

    await durableRename(this.partPath, this.filePath);
    try {
      const info = await stat(this.filePath);
      const expectedSizeBytes = WAV_HEADER_BYTES + this.dataBytes;
      if (info.size !== expectedSizeBytes) {
        throw new Error(
          `Take WAV publication size mismatch: expected ${expectedSizeBytes} bytes, found ${info.size}.`,
        );
      }
      const artifact = {
        fileName: this.fileName,
        filePath: this.filePath,
        sizeBytes: info.size,
        sampleRate: this.sampleRate,
        channels: 1 as const,
        bitsPerSample: 16 as const,
        sampleCount: this.sampleCount,
        durationMs: (this.sampleCount / this.sampleRate) * 1000,
      };
      this.finalized = true;
      return artifact;
    } catch (error) {
      // If publication cannot be validated, make removal of the stable path a
      // durability boundary too; otherwise sudden power loss can resurrect it.
      // Cleanup failure is intentionally preserved: TakeController will retry
      // it through abort(), and a repeated failure must reach storage diagnostics.
      try {
        await durableRemove(this.filePath);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'Take WAV publication validation failed and published-file cleanup also failed.',
        );
      }
      throw error;
    }
  }

  /** Only over samples this recording has: a patch reaching past either end is cut there. */
  private async writePatch(writer: PositionedWriter, patch: WavPcmPatch) {
    const from = Math.max(0, -patch.startSample);
    const to = Math.min(patch.samples.length, this.sampleCount - patch.startSample);
    if (from >= to) return;
    const pcm = Buffer.allocUnsafe((to - from) * 2);
    for (let i = from; i < to; i += 1) pcm.writeInt16LE(patch.samples[i], (i - from) * 2);
    await writeBufferFullyAt(writer, pcm, WAV_HEADER_BYTES + (patch.startSample + from) * 2);
  }

  async abort() {
    this.closed = true;

    // `createWriteStream()` opens the file asynchronously. Removing the partial
    // path immediately after `destroy()` can race that pending open: rm wins,
    // then the stream opens with `wx` and recreates the orphan `.wav.part`.
    // Wait until the stream is actually closed before unlinking the path.
    if (!this.stream.closed) {
      await new Promise<void>((resolve) => {
        this.stream.once('close', resolve);
        this.stream.destroy();
      });
    }

    await rm(this.partPath, { force: true }).catch(() => {});
    // durableRename() renames before syncing the parent directory. If that sync
    // fails, finalization rejects even though the stable `.wav` path may already
    // exist. A failed/aborted Take must not be resurrected as a legacy WAV after
    // restart, while a fully successful finalize must remain published. Stable
    // cleanup errors are not best-effort: callers must observe/report them.
    if (!this.finalized) await durableRemove(this.filePath);
  }

  async discardFinalized() {
    // Once a finalized artifact is rejected by lifecycle validation it is no
    // longer authoritative. Clear the publication state before removal so a
    // failed discard remains eligible for abort() to retry.
    this.finalized = false;
    try {
      await durableRemove(this.filePath);
    } finally {
      await rm(this.partPath, { force: true }).catch(() => {});
    }
  }
}
