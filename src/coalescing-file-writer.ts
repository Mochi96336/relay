import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

/** A write slower than this is logged; it no longer holds up anything else. */
export const SLOW_FILE_WRITE_MS = 1_000;

type Report = {
  failed: (error: unknown) => void;
  slow: (ms: number) => void;
};

/**
 * Replaces a small file atomically (write `.part`, then rename) off the
 * event loop. One write is in flight at a time; asking again meanwhile
 * replaces whatever was waiting, so a burst of changes costs at most one
 * more write, with the newest contents.
 *
 * The contents are taken when a write starts, not when it is asked for.
 * This exists because the synchronous version ran on the mixer's thread:
 * one write to the SD card took 1.3 s on 2026-12-02 and the room's audio
 * stopped for as long, mid-song.
 */
export class CoalescingFileWriter {
  #writing: Promise<void> | null = null;
  #waiting: (() => string) | null = null;

  constructor(private readonly file: string, private readonly report: Report) {}

  write(contents: () => string) {
    this.#waiting = contents;
    this.#writing ??= this.#drain();
  }

  /** Resolves once nothing is waiting or being written. */
  async flush() {
    while (this.#writing) await this.#writing;
  }

  async #drain() {
    try {
      // Yield first: a caller asking from inside a burst of changes adds the
      // rest before the contents are taken.
      await Promise.resolve();
      while (this.#waiting) {
        const take = this.#waiting;
        this.#waiting = null;
        const startedAt = performance.now();
        try {
          const contents = take();
          await mkdir(path.dirname(this.file), { recursive: true });
          await writeFile(`${this.file}.part`, contents);
          await rename(`${this.file}.part`, this.file);
        } catch (error) {
          this.report.failed(error);
        }
        const ms = performance.now() - startedAt;
        if (ms > SLOW_FILE_WRITE_MS) this.report.slow(ms);
      }
    } finally {
      this.#writing = null;
    }
  }
}
