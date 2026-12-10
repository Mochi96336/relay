/**
 * Whether the two singers of a duet sit near each other in the room mix.
 *
 * Each window is the two voices' RMS as the sum takes them (after gain,
 * compressor and limiter), over about a second while B is heard. A window
 * counts only when both voices sing in it (`singingDbfs`): one singer resting
 * says nothing about the balance. Over the last `windows` counted windows the
 * median difference decides, so a phrase one singer leads, or a breath, does
 * not:
 *
 * - `onDb` or more apart raises the verdict for the quieter side. Two voices
 *   8 dB apart: the quieter one is about a sixth of the louder's power and is
 *   lost under it and the song.
 * - It clears once the median is within `clearDb` of even, or past it on the
 *   other side, so a balance hovering near the limit does not flap and a
 *   singer who turned up past the other is not told to turn up further.
 * - A solo long enough to release the correction (`soloReleaseWindows`)
 *   clears it too: advice about a duet no one is singing is stale. It comes
 *   back with the next window both sing, from the windows already counted.
 *
 * A harmony sung softer on purpose can raise it; it is advice, and the gain is
 * each singer's own.
 *
 * With `autoBalance` the room also takes part of the gap away itself
 * (`duetBalanceCorrectionDb`, applied by `DuetBalanceGain`), and the advice
 * judges what is left: the balance the room actually hears. The correction
 * is the duet's, so it holds through a breath or a break, but a stretch one
 * voice sings alone (`soloReleaseWindows`) lets the mix go back to unity; it
 * comes back as soon as both sing again. Without `autoBalance` the monitor is
 * diagnostic evidence only and changes no audio.
 */

export type DuetBalance = 'secondary-quieter' | 'secondary-louder';

export type DuetBalanceOptions = {
  windows?: number;
  onDb?: number;
  clearDb?: number;
  singingDbfs?: number;
  /** Correct part of the gap in the mix, and advise on what remains. */
  autoBalance?: boolean;
  /** Windows in a row one voice sings alone before the mix stops correcting. */
  soloReleaseWindows?: number;
};

/** Gaps up to this, dB, are left as sung. */
export const DUET_BALANCE_DEADBAND_DB = 2;
/** The share of the gap beyond the deadband that is corrected. */
export const DUET_BALANCE_SHARE = 0.5;
/** The most either voice is turned down, dB. */
export const DUET_BALANCE_MAX_CUT_DB = 6;
/** How fast the correction moves, dB per second. */
export const DUET_BALANCE_RATE_DB_PER_S = 1;

/**
 * The correction for a duet whose voices are `differenceDb` apart (primary
 * minus secondary): positive turns A down by that much, negative turns B down.
 *
 * Gentle on purpose. Only half of the gap beyond 2 dB is taken, at most 6 dB:
 * 8 dB apart becomes 5, 12 becomes 7, so a harmony sung softer keeps most of
 * its shape. Only the louder voice is turned down; the quieter one is never
 * raised, so its noise and the song leaking into its Mic are not either, and
 * nothing can pass the ceiling. The song follows the summed voice and the
 * output stage restores the overall loudness.
 */
export function duetBalanceCorrectionDb(differenceDb: number): number {
  if (!Number.isFinite(differenceDb)) return 0;
  const magnitude = Math.min(
    DUET_BALANCE_MAX_CUT_DB,
    Math.max(0, (Math.abs(differenceDb) - DUET_BALANCE_DEADBAND_DB) * DUET_BALANCE_SHARE),
  );
  return magnitude === 0 ? 0 : Math.sign(differenceDb) * magnitude;
}

/**
 * The two voices' gains in the mix, eased toward a correction at
 * DUET_BALANCE_RATE_DB_PER_S, one sample at a time. While B is not in the mix
 * both ease back to unity, so a singer alone ends up untouched.
 */
export class DuetBalanceGain {
  primary = 1;
  secondary = 1;
  private correctionDb = 0;
  private readonly step: number;

  constructor(sampleRate: number, rateDbPerSecond = DUET_BALANCE_RATE_DB_PER_S) {
    this.step = 10 ** (rateDbPerSecond / 20 / sampleRate);
  }

  /** The target, as `duetBalanceCorrectionDb` gives it. */
  setCorrectionDb(correctionDb: number) {
    this.correctionDb = Number.isFinite(correctionDb)
      ? Math.max(-DUET_BALANCE_MAX_CUT_DB, Math.min(DUET_BALANCE_MAX_CUT_DB, correctionDb))
      : 0;
  }

  get targetDb() {
    return this.correctionDb;
  }

  /** Advances one sample; `secondaryInMix` false eases both back to unity. */
  next(secondaryInMix: boolean) {
    const correction = secondaryInMix ? this.correctionDb : 0;
    this.primary = this.ease(this.primary, correction > 0 ? 10 ** (-correction / 20) : 1);
    this.secondary = this.ease(this.secondary, correction < 0 ? 10 ** (correction / 20) : 1);
    return this;
  }

  private ease(gain: number, target: number) {
    if (gain === target) return gain;
    return gain < target ? Math.min(target, gain * this.step) : Math.max(target, gain / this.step);
  }

  /** The cut now applied to each voice, dB (0 = untouched). */
  status() {
    const db = (gain: number) => gain === 1 ? 0 : Math.round(-20 * Math.log10(gain) * 10) / 10;
    return { targetDb: this.correctionDb, primaryCutDb: db(this.primary), secondaryCutDb: db(this.secondary) };
  }
}

export class DuetBalanceMonitor {
  readonly windows: number;
  readonly onDb: number;
  readonly clearDb: number;
  readonly singingDbfs: number;
  readonly autoBalance: boolean;
  readonly soloReleaseWindows: number;
  /** The duet's correction, kept while one voice sings alone. */
  private correctionValue = 0;
  /** Windows in a row only one voice sang. */
  private soloWindows = 0;
  /** Primary minus secondary, dB, of the counted windows, newest last. */
  private differences: number[] = [];
  private verdictValue: DuetBalance | null = null;

  constructor(options: DuetBalanceOptions = {}) {
    this.windows = options.windows ?? 10;
    this.onDb = options.onDb ?? 8;
    this.clearDb = options.clearDb ?? 5;
    this.singingDbfs = options.singingDbfs ?? -45;
    this.autoBalance = options.autoBalance ?? false;
    this.soloReleaseWindows = options.soloReleaseWindows ?? 5;
    if (!Number.isInteger(this.windows) || this.windows < 1) throw new RangeError('windows must be a positive integer');
    if (!(this.clearDb < this.onDb)) throw new RangeError('clearDb must be under onDb');
  }

  get verdict(): DuetBalance | null {
    return this.verdictValue;
  }

  /**
   * The correction the mix should take now, dB (see `duetBalanceCorrectionDb`):
   * 0 without autoBalance, and while one voice has been singing alone.
   */
  get correctionDb(): number {
    return this.soloWindows >= this.soloReleaseWindows ? 0 : this.correctionValue;
  }

  /** Primary minus secondary over the counted windows, dB; null before any. */
  get differenceDb(): number | null {
    if (this.differences.length === 0) return null;
    const sorted = [...this.differences].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  /**
   * One window's RMS of each voice before any correction, dBFS (null when it
   * held nothing). Returns true when the verdict changed.
   */
  observeWindow(primaryDbfs: number | null, secondaryDbfs: number | null): boolean {
    const sings = (value: number | null): value is number =>
      value !== null && Number.isFinite(value) && value >= this.singingDbfs;
    const primarySings = sings(primaryDbfs);
    const secondarySings = sings(secondaryDbfs);
    if (!primarySings || !secondarySings) {
      // Both quiet is a break and changes nothing; one alone is a solo.
      if (primarySings === secondarySings) return false;
      this.soloWindows += 1;
      if (this.soloWindows < this.soloReleaseWindows || this.verdictValue === null) return false;
      this.verdictValue = null;
      return true;
    }
    this.soloWindows = 0;
    this.differences.push(primaryDbfs - secondaryDbfs);
    if (this.differences.length > this.windows) this.differences.shift();
    if (this.differences.length < this.windows) return false;
    const before = this.verdictValue;
    const measured = this.differenceDb!;
    if (this.autoBalance) this.correctionValue = duetBalanceCorrectionDb(measured);
    // What the room hears once the correction has settled.
    const difference = measured - this.correctionValue;
    if (difference >= this.onDb) this.verdictValue = 'secondary-quieter';
    else if (difference <= -this.onDb) this.verdictValue = 'secondary-louder';
    else if (before === 'secondary-quieter' ? difference <= this.clearDb : difference >= -this.clearDb) {
      this.verdictValue = null;
    }
    return this.verdictValue !== before;
  }

  status() {
    const difference = this.differenceDb;
    return {
      verdict: this.verdictValue,
      /** Primary minus secondary, dB: positive when B is the quieter. */
      differenceDb: difference === null ? null : Math.round(difference * 10) / 10,
      /** The part of it the mix takes away now (positive turns A down); 0 without autoBalance or in a solo. */
      correctionDb: Math.round(this.correctionDb * 10) / 10,
      /** The duet's correction, held through a solo for when both sing again. */
      duetCorrectionDb: Math.round(this.correctionValue * 10) / 10,
      windows: this.differences.length,
      windowsNeeded: this.windows,
    };
  }

  /** A new singer or a new capture: nothing measured carries over. */
  reset() {
    this.differences = [];
    this.verdictValue = null;
    this.correctionValue = 0;
    this.soloWindows = 0;
  }
}
