import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * How loud each Mic sings, remembered across turns, so a song's gain can
 * start where that voice needs it instead of finding it over the first
 * seconds of every song.
 *
 * Keyed by participant and input device: the same person on an iPhone's own
 * microphone and on AirPods sang 10 dB apart. Stored with the gain it was
 * measured at; a later gain shifts the prediction by the difference.
 */

type Entry = { lufs: number; gainDb: number; updatedAtMs: number };
const MAX_ENTRIES = 500;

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

  remember(key: string, lufs: number, gainDb: number) {
    if (!Number.isFinite(lufs) || !Number.isFinite(gainDb)) return;
    this.entries.delete(key);
    this.entries.set(key, { lufs: Math.round(lufs * 10) / 10, gainDb, updatedAtMs: Date.now() });
    while (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    this.persist();
  }

  private persist() {
    const file = this.options.file;
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.part`, `${JSON.stringify(Object.fromEntries(this.entries))}\n`);
      renameSync(`${file}.part`, file);
    } catch (error) {
      this.options.log?.({ event: 'memory-write-failed', error: error instanceof Error ? error.message : String(error) });
    }
  }
}
