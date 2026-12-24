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
 * - A voice sung in hotter than the limiter can take is brought down to where
 *   it can. Past that point the Mic gain adds no loudness, only flattening: on
 *   2026-12-09 one singer went from 15 to 30 dB of gain, the voice stayed
 *   within 3 dB as the room heard it, and the limiter held 3 dB or more on up
 *   to 87% of a Take. The trim is one slow gain, so it also takes down the
 *   room and speaker noise such a gain raises between the lines.
 *
 * Singing is judged against the voice's own floor, as in backing-follow.ts.
 *
 * It compresses a voice that carries the song too. That copy moves with the
 * compressor's gain against the song itself, but on 2026-11-28's Takes, with
 * the copy 3-15 dB under the song in the mix, forced compression moved the
 * song in the mix by about 1 dB (1.7 at most) and could not be heard, while
 * the compressed voice was steadier. Holding such a voice uncompressed cost
 * the singers it was there for.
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
/**
 * The hottest singing level that reaches the limiter, dBFS mean square. Well
 * set Mics on 2026-12-12 sang at -12 to -5; at -9 the limiter held 3 dB or
 * more on 0.2 s of a 152 s Take, at -6 on 16 s of 259.
 */
export const VOICE_SINGING_CEILING_DBFS = -8;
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
  private enabled = true;
  private meanSquare = 0;
  private floorDb: number | null = null;
  /** Singing energy before and after the reduction: the threshold and the loudness-keeping make-up. */
  private singingIn = 0;
  private singingOut = 0;
  private singingSamples = 0;
  private makeupDb = 0;
  private reductionDb = 0;
  private dynamicsDbNow = 0;

  constructor(sampleRate: number) {
    this.attack = onePoleCoefficient(ATTACK_MS, sampleRate);
    this.release = onePoleCoefficient(RELEASE_MS, sampleRate);
    this.tracking = onePoleCoefficient(TRACKING_SECONDS * 1000, sampleRate);
    this.floorRisePerSample = FLOOR_RISE_DB_PER_SECOND / sampleRate;
  }

  /** A premixed capture carries the song: compressing it would pump the music. */
  setEnabled(enabled: boolean) {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.reset();
  }

  /** A second compressor that goes on from what this one has learned. */
  clone() {
    return Object.assign(new VoiceCompressor(1), this);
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
    this.dynamicsDbNow = 0;
  }

  /** This voice's singing level, dBFS mean square; null before it has sung. */
  get singingDbfs() {
    return this.singingSamples === 0 ? null : 10 * Math.log10(Math.max(this.singingIn, SILENT_MEAN_SQUARE));
  }

  /** How far this voice is brought down for the limiter, dB; 0 for one at or under the ceiling. */
  get trimDb() {
    const singingDb = this.singingDbfs;
    return singingDb === null ? 0 : Math.max(0, singingDb - VOICE_SINGING_CEILING_DBFS);
  }

  /** What the compression does to the voice now, make-up included: loud phrases below 0 dB, soft ones above. */
  get dynamicsDb() {
    return this.dynamicsDbNow;
  }

  /**
   * The Mic gain moved by `db`: the voice is the same one at another level.
   * Left to the tracking, a singer who turned down by 10 dB would keep the old
   * level's trim, and be that much too quiet, for most of a minute.
   */
  micGainChanged(db: number) {
    const ratio = 10 ** (db / 10);
    this.singingIn *= ratio;
    this.singingOut *= ratio;
    if (this.floorDb !== null) this.floorDb += db;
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
    this.dynamicsDbNow = this.makeupDb * makeupShare - this.reductionDb;
    return 10 ** ((this.dynamicsDbNow - this.trimDb) / 20);
  }

  status() {
    return {
      enabled: this.enabled,
      singingDbfs: this.singingDbfs === null ? null : Math.round(this.singingDbfs * 10) / 10,
      reductionDb: Math.round(this.reductionDb * 10) / 10,
      makeupDb: Math.round(this.makeupDb * 10) / 10,
      trimDb: Math.round(this.trimDb * 10) / 10,
    };
  }
}
