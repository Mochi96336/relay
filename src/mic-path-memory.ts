import { readFileSync } from 'node:fs';
import { CoalescingFileWriter } from './coalescing-file-writer.js';

/** Captures a Mic's offset is taken over, so one night's odd result does not decide the next. */
const CAPTURES_KEPT = 5;
/** A Mic may need more than this (Bluetooth), but the one capture so far that said so did not hold for the next. */
const UNCONFIRMED_LIMIT_MS = 250;
/** Captures this close to each other say the same: 60 of 71 successive pairs on one Mic were. */
const AGREE_MS = 60;
const MAX_MICS = 500;

type Entry = { offsetsMs: number[]; updatedAtMs: number };

/**
 * What sample/song left out on each Mic (see FallbackPathOffset), remembered
 * across turns, for a singer whose Mic cannot be calibrated this time.
 *
 * The estimate is off by the phone's or computer's own delays, and those go
 * with the singer's device rather than with the evening. On one desk Mic the
 * difference was 36 to 82 ms on each of nine calibrated occasions over a
 * month; on 2026-12-12 the same Mic heard neither the probe nor the song, and
 * the whole song was sung that far off. Over that month, starting each of 44
 * captures from the median of the Mic's earlier ones takes the estimate from
 * a median 34 ms off to 20, and the 17 that were 40 ms or more off from 69 to 19.
 *
 * An offset past UNCONFIRMED_LIMIT_MS waits for a second capture near it. On
 * 2026-12-26 a phone was remembered at 312 ms from one capture and needed 95 on
 * the next, which opened with the voice jumping there and back.
 *
 * Keyed like VoiceLoudnessMemory, by participant and input device. A capture
 * counts once, with the last offset learned on it.
 */
export class MicPathMemory {
  private readonly entries = new Map<string, Entry>();
  private readonly writer: CoalescingFileWriter;
  /** Per Mic: the input may change and change back within one capture. */
  private readonly lastCapture = new Map<string, string>();

  constructor(private readonly options: { file: string; log?: (event: Record<string, unknown>) => void }) {
    this.writer = new CoalescingFileWriter(options.file, {
      failed: (error) => options.log?.({ event: 'memory-write-failed', error: error instanceof Error ? error.message : String(error) }),
      slow: (ms) => options.log?.({ event: 'memory-write-slow', ms: Math.round(ms), entries: this.entries.size }),
    });
    try {
      const stored = JSON.parse(readFileSync(options.file, 'utf8')) as Record<string, Entry>;
      for (const [key, entry] of Object.entries(stored)) {
        if (!Array.isArray(entry?.offsetsMs)) continue;
        const offsetsMs = entry.offsetsMs.filter(Number.isFinite).slice(-CAPTURES_KEPT);
        if (offsetsMs.length > 0) this.entries.set(key, { offsetsMs, updatedAtMs: Number(entry.updatedAtMs) || 0 });
      }
    } catch {
      // No file yet, or not one of ours: start with nothing known.
    }
  }

  /** The offset to expect on this Mic, or null for one that has taught nothing to rely on. */
  predict(key: string | null): number | null {
    const offsetsMs = (key === null ? undefined : this.entries.get(key)?.offsetsMs) ?? [];
    const sorted = offsetsMs.filter((ms, index) => Math.abs(ms) <= UNCONFIRMED_LIMIT_MS
      || offsetsMs.some((other, at) => at !== index && Math.abs(other - ms) <= AGREE_MS))
      .sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  }

  remember(key: string, capture: string, offsetMs: number) {
    if (!Number.isFinite(offsetMs)) return;
    const offsetsMs = [...(this.entries.get(key)?.offsetsMs ?? [])];
    if (this.lastCapture.get(key) === capture) offsetsMs.pop();
    offsetsMs.push(Math.round(offsetMs));
    this.lastCapture.set(key, capture);
    this.entries.delete(key);
    this.entries.set(key, { offsetsMs: offsetsMs.slice(-CAPTURES_KEPT), updatedAtMs: Date.now() });
    while (this.entries.size > MAX_MICS) {
      const oldest = this.entries.keys().next().value!;
      this.entries.delete(oldest);
      this.lastCapture.delete(oldest);
    }
    this.writer.write(() => `${JSON.stringify(Object.fromEntries(this.entries))}\n`);
  }

  /** Resolves once what has been remembered is on disk. */
  flush() {
    return this.writer.flush();
  }
}
