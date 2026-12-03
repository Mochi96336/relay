/**
 * A gentle compressor on one singer's voice, ahead of its peak limiter.
 *
 * The song's gain follows the voice a few dB per second (backing-follow.ts);
 * a voice moves 20 dB within a phrase. Soft lines sank under the song and
 * loud ones ran into the limiter: on 2026-11-28 the limiter held 3 dB or more
 * on up to 76% of a Take. Narrowing the voice's own dynamics is what the gain
 * cannot do, and it is the first stage of any vocal chain.
 *
 * It keeps the voice's loudness, which the singer sets with the Mic gain:
 * - The threshold follows this voice's own singing level, not a fixed dBFS,
 *   since Mics sing 10 dB apart at their right gains.
 * - Make-up restores the singing energy the reduction took, so the voice is
 *   as loud as before: loud phrases come down, soft ones come up, and the
 *   limiter after it has less to do.
 *
 * Singing is judged against the voice's own floor, as in backing-follow.ts.
 * It compresses only a voice shown not to carry the song (`setAllowed`, fed
 * by voice-bleed-detector.ts); until then, and while it does, it is unity.
 */

export const VOICE_COMPRESSOR_RATIO = 3;
const KNEE_DB = 6;
/**
 * Threshold against the voice's singing level, dB. Under it, most phrases see
 * the 3-6 dB of reduction a vocal chain usually runs: on 2026-11-28 Takes it
 * held p50 near 4 dB and narrowed the sung loudness spread (p10-p90 of
 * momentary) from 10-11 dB to about 7, with loudness kept within 1 dB.
 */
const THRESHOLD_OVER_SINGING_DB = -6;
/** Past this the singing itself is the problem; the limiter is still there. */
export const VOICE_COMPRESSOR_MAX_REDUCTION_DB = 8;
const ATTACK_MS = 10;
const RELEASE_MS = 150;
/**
 * The singing level and make-up average over about this long. A short window
 * follows the song's own sections and undoes the compression: at 5 s the
 * spread did not narrow at all.
 */
const TRACKING_SECONDS = 60;
const SINGING_OVER_FLOOR_DB = 10;
const SINGING_MIN_DBFS = -60;
const SINGING_RELATIVE_GATE_DB = 20;
/** Make-up is whole within the relative gate and gone this far under the singing level. */
const MAKEUP_FADE_END_DB = 30;
const FLOOR_RISE_DB_PER_SECOND = 0.5;
const SILENT_MEAN_SQUARE = 1e-15;
/** How fast the compressor fades in or out when a Mic is shown clean or bleeding. */
const AMOUNT_FADE_SECONDS = 2;

function onePoleCoefficient(timeConstantMs: number, sampleRate: number) {
  return 1 - Math.exp(-1 / ((timeConstantMs / 1000) * sampleRate));
}

/** Reduction for a level `overDb` above the threshold: 3:1 with a 6 dB soft knee. */
export function compressorReductionDb(overDb: number) {
  const slope = 1 - 1 / VOICE_COMPRESSOR_RATIO;
  let reduction: number;
  if (overDb <= -KNEE_DB / 2) reduction = 0;
  else if (overDb < KNEE_DB / 2) reduction = (slope * (overDb + KNEE_DB / 2) ** 2) / (2 * KNEE_DB);
  else reduction = slope * overDb;
  return Math.min(reduction, VOICE_COMPRESSOR_MAX_REDUCTION_DB);
}

export class VoiceCompressor {
  private readonly attack: number;
  private readonly release: number;
  private readonly tracking: number;
  private readonly floorRisePerSample: number;
  private readonly amountStep: number;
  private enabled = true;
  /** 0..1, how much of the compression is applied; it keeps learning the voice at 0. */
  private amount = 0;
  private amountTarget = 0;
  private meanSquare = 0;
  private floorDb: number | null = null;
  /** Singing energy before and after the reduction: the threshold and the loudness-keeping make-up. */
  private singingIn = 0;
  private singingOut = 0;
  private singingSamples = 0;
  private makeupDb = 0;
  private reductionDb = 0;

  constructor(sampleRate: number) {
    this.attack = onePoleCoefficient(ATTACK_MS, sampleRate);
    this.release = onePoleCoefficient(RELEASE_MS, sampleRate);
    this.tracking = onePoleCoefficient(TRACKING_SECONDS * 1000, sampleRate);
    this.floorRisePerSample = FLOOR_RISE_DB_PER_SECOND / sampleRate;
    this.amountStep = 1 / (AMOUNT_FADE_SECONDS * sampleRate);
  }

  /**
   * Whether this voice may be compressed: only once it is shown not to carry
   * the song (voice-bleed-detector.ts). A copy of the song in the voice would
   * move with the compression against the song itself. Fades over 2 s.
   */
  setAllowed(allowed: boolean) {
    this.amountTarget = allowed ? 1 : 0;
  }

  /** A premixed capture carries the song: compressing it would pump the music. */
  setEnabled(enabled: boolean) {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.reset();
  }

  /** A new capture is a new voice to learn. */
  reset() {
    this.meanSquare = 0;
    this.floorDb = null;
    this.singingIn = 0;
    this.singingOut = 0;
    this.singingSamples = 0;
    this.makeupDb = 0;
    this.reductionDb = 0;
    this.amount = 0;
    this.amountTarget = 0;
  }

  /** This voice's singing level, dBFS mean square; null before it has sung. */
  get singingDbfs() {
    return this.singingSamples === 0 ? null : 10 * Math.log10(Math.max(this.singingIn, SILENT_MEAN_SQUARE));
  }

  /** The gain for this sample of voice (after the Mic gain); 1 while off. */
  gainFor(value: number) {
    if (!this.enabled) return 1;
    const square = value * value;
    this.meanSquare += (square - this.meanSquare) * (square > this.meanSquare ? this.attack : this.release);
    const levelDb = 10 * Math.log10(Math.max(this.meanSquare, SILENT_MEAN_SQUARE));

    if (this.floorDb === null || levelDb < this.floorDb) this.floorDb = levelDb;
    else this.floorDb += this.floorRisePerSample;
    const singingDb = this.singingDbfs;
    // Over its own floor, and (as in BS.1770's relative gate) not far under
    // how loud it sings: a clean Mic's breaths and tails are not the singing.
    const singing = levelDb > Math.max(
      this.floorDb + SINGING_OVER_FLOOR_DB,
      SINGING_MIN_DBFS,
      singingDb === null ? -Infinity : singingDb - SINGING_RELATIVE_GATE_DB,
    );

    this.reductionDb = singingDb === null
      ? 0
      : compressorReductionDb(levelDb - (singingDb + THRESHOLD_OVER_SINGING_DB));
    if (singing) {
      // Energy means, so the loud singing sets the level rather than the many
      // quiet moments. A plain running mean at first, so no one phrase sets
      // the threshold; then a window long enough to hold a song's dynamics.
      this.singingSamples += 1;
      const k = Math.max(1 / this.singingSamples, this.tracking);
      const reduced = this.meanSquare * 10 ** (-this.reductionDb / 10);
      this.singingIn += (this.meanSquare - this.singingIn) * k;
      this.singingOut += (reduced - this.singingOut) * k;
      if (this.singingOut > 0) {
        this.makeupDb = Math.min(VOICE_COMPRESSOR_MAX_REDUCTION_DB, 10 * Math.log10(this.singingIn / this.singingOut));
      }
    }
    // The make-up is for the singing. Far under it, it fades out, so room
    // noise and the silence between lines are not lifted with it. Judged
    // against the singing level rather than the floor: the floor creeps up
    // through a held phrase and would take the make-up off soft lines.
    const makeupShare = singingDb === null ? 0 : Math.min(1, Math.max(0,
      (levelDb - (singingDb - MAKEUP_FADE_END_DB)) / (MAKEUP_FADE_END_DB - SINGING_RELATIVE_GATE_DB)));
    if (this.amount !== this.amountTarget) {
      this.amount = this.amountTarget > this.amount
        ? Math.min(this.amountTarget, this.amount + this.amountStep)
        : Math.max(this.amountTarget, this.amount - this.amountStep);
    }
    if (this.amount === 0) return 1;
    return 10 ** ((this.amount * (this.makeupDb * makeupShare - this.reductionDb)) / 20);
  }

  status() {
    return {
      enabled: this.enabled,
      amount: Math.round(this.amount * 100) / 100,
      singingDbfs: this.singingDbfs === null ? null : Math.round(this.singingDbfs * 10) / 10,
      reductionDb: Math.round(this.reductionDb * 10) / 10,
      makeupDb: Math.round(this.makeupDb * 10) / 10,
    };
  }
}
