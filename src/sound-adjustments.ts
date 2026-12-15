/**
 * What Relay did to the sound by itself, song by song.
 *
 * Five gains move on their own between a Mic and the room: a too-hot voice is
 * brought down, its dynamics are narrowed, its peaks are limited, the song
 * follows the voice, and the whole mix is held at one loudness. Someone who
 * hears a voice pressed flat, or a song too quiet, needs to see which of them
 * did it and by how much, now and for a song already over.
 *
 * Measurement only: nothing here moves a gain. Values are the gain applied,
 * in dB, so negative is turned down. They count only while someone sings,
 * because between lines most of them rest or hold.
 */

export const SOUND_ADJUSTMENTS = ['voiceTrim', 'voiceDynamics', 'voiceLimiter', 'song', 'output'] as const;
export type SoundAdjustment = (typeof SOUND_ADJUSTMENTS)[number];
/** The gain each stage applies now; null for a stage that is switched off. */
export type SoundAdjustmentGains = Record<SoundAdjustment, number | null>;

export type AdjustmentRange = {
  lowDb: number;
  /** The median: where it was most of the time. */
  usualDb: number;
  highDb: number;
};

export type SoundAdjustmentRecord = {
  /** Wall clock, ms: what a person matches against a recording's time. */
  startedAtMs: number;
  endedAtMs: number | null;
  /** Over a song, or a voice alone. */
  withSong: boolean;
  sungSeconds: number;
  /** Share of the singing the limiter held down by more than 3 dB, 0..1. */
  heavyLimitShare: number;
  ranges: Record<SoundAdjustment, AdjustmentRange | null>;
};

export type SoundAdjustmentSample = {
  wallClockMs: number;
  elapsedMs: number;
  /** Who holds the Mic; null while nobody does. */
  ownerId: string | null;
  song: string | null;
  singing: boolean;
  gains: SoundAdjustmentGains;
  /** Share of this frame the limiter held down by more than 3 dB, 0..1. */
  heavyLimitShare: number;
};

export type ClosedSoundAdjustments = { ownerId: string; song: string | null; record: SoundAdjustmentRecord };

/** Shorter than this is a Mic check, not a song to look back on. */
const MIN_SUNG_MS = 5_000;
const KEPT_RECORDS = 20;

const roundDb = (db: number) => Math.round(db * 10) / 10 || 0;

/** Every value seen, in 0.1 dB steps: enough for a range and a median. */
class GainTally {
  private readonly counts = new Map<number, number>();
  private total = 0;

  add(db: number) {
    const step = Math.round(db * 10);
    this.counts.set(step, (this.counts.get(step) ?? 0) + 1);
    this.total += 1;
  }

  range(): AdjustmentRange | null {
    if (this.total === 0) return null;
    const steps = [...this.counts.keys()].sort((a, b) => a - b);
    let seen = 0;
    const usual = steps.find((step) => (seen += this.counts.get(step)!) * 2 >= this.total)!;
    return { lowDb: roundDb(steps[0] / 10), usualDb: roundDb(usual / 10), highDb: roundDb(steps.at(-1)! / 10) };
  }
}

type OpenRecord = {
  ownerId: string;
  song: string | null;
  startedAtMs: number;
  sungMs: number;
  heavyLimitMs: number;
  tallies: Record<SoundAdjustment, GainTally>;
};

function recordOf(open: OpenRecord, endedAtMs: number | null): SoundAdjustmentRecord {
  return {
    startedAtMs: open.startedAtMs,
    endedAtMs,
    withSong: open.song !== null,
    sungSeconds: Math.round(open.sungMs / 1000),
    heavyLimitShare: open.sungMs === 0 ? 0 : Math.round((open.heavyLimitMs / open.sungMs) * 100) / 100,
    ranges: Object.fromEntries(SOUND_ADJUSTMENTS.map((key) => [key, open.tallies[key].range()])) as SoundAdjustmentRecord['ranges'],
  };
}

export class SoundAdjustments {
  private open: OpenRecord | null = null;
  private gains: SoundAdjustmentGains | null = null;
  private readonly recent: SoundAdjustmentRecord[] = [];

  /** One mixed frame. Returns the record it closed: another song, another singer, or the Mic put down. */
  observe(sample: SoundAdjustmentSample): ClosedSoundAdjustments | null {
    const same = this.open !== null && this.open.ownerId === sample.ownerId && this.open.song === sample.song;
    const closed = same ? null : this.close(sample.wallClockMs);
    if (sample.ownerId === null) return closed;
    this.open ??= {
      ownerId: sample.ownerId,
      song: sample.song,
      startedAtMs: sample.wallClockMs,
      sungMs: 0,
      heavyLimitMs: 0,
      tallies: Object.fromEntries(SOUND_ADJUSTMENTS.map((key) => [key, new GainTally()])) as OpenRecord['tallies'],
    };
    this.gains = sample.gains;
    if (!sample.singing) return closed;
    this.open.sungMs += sample.elapsedMs;
    this.open.heavyLimitMs += sample.elapsedMs * sample.heavyLimitShare;
    for (const key of SOUND_ADJUSTMENTS) {
      const db = sample.gains[key];
      if (db !== null && Number.isFinite(db)) this.open.tallies[key].add(db);
    }
    return closed;
  }

  /** Ends the record in progress, also when the mix stops and no frame will say so. */
  close(wallClockMs: number): ClosedSoundAdjustments | null {
    const { open } = this;
    this.open = null;
    this.gains = null;
    if (open === null || open.sungMs < MIN_SUNG_MS) return null;
    const record = recordOf(open, wallClockMs);
    this.recent.unshift(record);
    this.recent.length = Math.min(this.recent.length, KEPT_RECORDS);
    return { ownerId: open.ownerId, song: open.song, record };
  }

  /** For /statusz, which carries no names: not who sang, nor which song. */
  status() {
    return {
      current: this.open === null || this.gains === null ? null : {
        ...recordOf(this.open, null),
        nowDb: Object.fromEntries(SOUND_ADJUSTMENTS.map((key) => {
          const db = this.gains![key];
          return [key, db === null || !Number.isFinite(db) ? null : roundDb(db)];
        })) as SoundAdjustmentGains,
      },
      recent: this.recent,
    };
  }
}
