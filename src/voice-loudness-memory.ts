import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

/**
 * How loud each Mic sings, remembered across turns, so a song's gain can
 * start where that voice needs it instead of finding it over the first
 * seconds of every song.
 *
 * Keyed by participant and input device: the same person on an iPhone's own
 * microphone and on AirPods sang 10 dB apart. Stored with the gain it was
 * measured at; a later gain shifts the prediction by the difference. Its
 * floor is kept too, so the next turn knows when it is singing from the start.
 *
 * Written synchronously on the mixer's thread, at most every 30 s and only
 * when something changed; a write slower than `SLOW_WRITE_MS` is logged.
 */

type Entry = { lufs: number; gainDb: number; floorLufs?: number; updatedAtMs: number };
const MAX_ENTRIES = 500;
const SLOW_WRITE_MS = 5;
const tenth = (value: number) => Math.round(value * 10) / 10;

export class VoiceLoudnessMemory {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly options: { file: string | null; log?: (event: Record<string, unknown>) => void }) {
    if (!options.file) return;
    try {
      const stored = JSON.parse(readFileSync(options.file, 'utf8')) as Record<string, Entry>;
      for (const [key, entry] of Object.entries(stored)) {
        if (Number.isFinite(entry?.lufs) && Number.isFinite(entry?.gainDb)) this.entries.set(key, entry);
      }
    } catch {}
  }

  static key(participantId: string, inputLabel: string | null) {
    return `${participantId}\u0000${inputLabel ?? ''}`;
  }

  /** The singing loudness expected at `gainDb`, or null for a Mic never heard singing. */
  predict(key: string | null, gainDb: number) {
    const entry = key === null ? undefined : this.entries.get(key);
    return entry ? entry.lufs + (gainDb - entry.gainDb) : null;
  }

  /** The floor expected at `gainDb`, or null when none was kept. */
  predictFloor(key: string | null, gainDb: number) {
    const entry = key === null ? undefined : this.entries.get(key);
    return entry && Number.isFinite(entry.floorLufs) ? entry.floorLufs! + (gainDb - entry.gainDb) : null;
  }

  remember(key: string, lufs: number, gainDb: number, floorLufs: number | null = null) {
    if (!Number.isFinite(lufs) || !Number.isFinite(gainDb)) return;
    const previous = this.entries.get(key);
    const entry: Entry = { lufs: tenth(lufs), gainDb, updatedAtMs: Date.now() };
    const floor = floorLufs !== null && Number.isFinite(floorLufs) ? tenth(floorLufs) : previous?.floorLufs;
    if (floor !== undefined) entry.floorLufs = floor;
    if (previous && previous.lufs === entry.lufs && previous.gainDb === gainDb && previous.floorLufs === entry.floorLufs) return;
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    this.persist();
  }

  private persist() {
    const file = this.options.file;
    if (!file) return;
    const startedAt = performance.now();
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.part`, `${JSON.stringify(Object.fromEntries(this.entries))}\n`);
      renameSync(`${file}.part`, file);
    } catch (error) {
      this.options.log?.({ event: 'memory-write-failed', error: error instanceof Error ? error.message : String(error) });
    }
    const ms = performance.now() - startedAt;
    if (ms > SLOW_WRITE_MS) this.options.log?.({ event: 'memory-write-slow', ms: Math.round(ms), entries: this.entries.size });
  }
}
