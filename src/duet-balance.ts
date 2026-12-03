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
 * - It clears once the median is within `clearDb`, so a balance hovering near
 *   the limit does not flap.
 *
 * A harmony sung softer on purpose can raise it; it is advice, and the gain is
 * each singer's own.
 *
 * Diagnostic evidence only: this changes no audio.
 */

export type DuetBalance = 'secondary-quieter' | 'secondary-louder';

export type DuetBalanceOptions = {
  windows?: number;
  onDb?: number;
  clearDb?: number;
  singingDbfs?: number;
};

export class DuetBalanceMonitor {
  readonly windows: number;
  readonly onDb: number;
  readonly clearDb: number;
  readonly singingDbfs: number;
  /** Primary minus secondary, dB, of the counted windows, newest last. */
  private differences: number[] = [];
  private verdictValue: DuetBalance | null = null;

  constructor(options: DuetBalanceOptions = {}) {
    this.windows = options.windows ?? 10;
    this.onDb = options.onDb ?? 8;
    this.clearDb = options.clearDb ?? 5;
    this.singingDbfs = options.singingDbfs ?? -45;
    if (!Number.isInteger(this.windows) || this.windows < 1) throw new RangeError('windows must be a positive integer');
    if (!(this.clearDb < this.onDb)) throw new RangeError('clearDb must be under onDb');
  }

  get verdict(): DuetBalance | null {
    return this.verdictValue;
  }

  /** Primary minus secondary over the counted windows, dB; null before any. */
  get differenceDb(): number | null {
    if (this.differences.length === 0) return null;
    const sorted = [...this.differences].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  /**
   * One window's RMS of each voice, dBFS (null when it held nothing).
   * Returns true when the verdict changed.
   */
  observeWindow(primaryDbfs: number | null, secondaryDbfs: number | null): boolean {
    if (
      primaryDbfs === null || secondaryDbfs === null
      || !Number.isFinite(primaryDbfs) || !Number.isFinite(secondaryDbfs)
      || primaryDbfs < this.singingDbfs || secondaryDbfs < this.singingDbfs
    ) return false;
    this.differences.push(primaryDbfs - secondaryDbfs);
    if (this.differences.length > this.windows) this.differences.shift();
    if (this.differences.length < this.windows) return false;
    const before = this.verdictValue;
    const difference = this.differenceDb!;
    if (difference >= this.onDb) this.verdictValue = 'secondary-quieter';
    else if (difference <= -this.onDb) this.verdictValue = 'secondary-louder';
    else if (Math.abs(difference) <= this.clearDb) this.verdictValue = null;
    return this.verdictValue !== before;
  }

  status() {
    const difference = this.differenceDb;
    return {
      verdict: this.verdictValue,
      /** Primary minus secondary, dB: positive when B is the quieter. */
      differenceDb: difference === null ? null : Math.round(difference * 10) / 10,
      windows: this.differences.length,
      windowsNeeded: this.windows,
    };
  }

  /** A new singer or a new capture: nothing measured carries over. */
  reset() {
    this.differences = [];
    this.verdictValue = null;
  }
}
