import { LoudnessMeter } from '../shared/loudness-meter.js';
import { SingingGate } from './backing-follow.js';
import { MicLimiter } from './mic-limiter.js';

/**
 * The room's output held at one loudness while someone sings.
 *
 * Once the song follows the voice (backing-follow.ts), the mix is about as
 * loud as the voice, and voices differ by Mic: replaying 2026-11-28 Takes
 * with the song following put them at -17, -25 and -28 LUFS, where the fixed
 * song gain had left them at -18 to -24. Listeners heard each singer change
 * as a volume jump.
 *
 * One gain on the whole mix, so the balance the song's gain set is kept:
 * - While a voice sings over a song, the gain moves at most `rateDbPerSecond`
 *   toward the mix at `targetLufs`, bounded by `maxBoostDb` and `maxCutDb`.
 * - Otherwise it holds, so an instrumental under a held Mic does not swell
 *   back into what the song's gain took out of it.
 * - It is scaled by the bus's duck: when the singer leaves, the song returns
 *   to its own level and the boost leaves with it, on the same ramp. Once
 *   the duck is out the gain is forgotten, with the voice's floor: kept, a
 *   quiet singer's +10 dB came straight back on the next singer's first
 *   150 ms and held a loud one in the limiter until it walked down. A new
 *   singer or device (`voiceChanged`) releases it within 20 ms,
 *   since a quick hand-over may never take the duck out. Either way the
 *   level then waits 3 s, until the window it reads holds the new voice.
 *
 * Boosting can lift peaks the summing headroom had kept clear, so a peak
 * limiter at the Mic limiter's ceiling follows, its look-ahead bought with a
 * 3 ms delay of the whole output. That delay is the same for voice and song.
 * The target is measured on the mix before this gain, so it never measures
 * itself.
 */

export type MixOutputLoudnessOptions = {
  targetLufs: number;
  maxBoostDb: number;
  maxCutDb: number;
  rateDbPerSecond: number;
};

/** Under this the mix is a gap, not something to set a level from. */
const MIX_PRESENT_LUFS = -50;
/** The voice meter reports every 100 ms block. */
const VOICE_BLOCK_MS = 100;
/**
 * A new voice takes the last one's gain away this fast: quick, but not a
 * step. At 150 ms a loud next singer's first word came out up to 8.5 dB over
 * the unleveled room; within 20 ms the limiter holds what is left.
 */
const NEW_VOICE_RELEASE_MS = 20;
/** Short-term loudness covers 3 s: a new voice leaves the last one's mix in it that long. */
const NEW_VOICE_SETTLE_MS = 3_000;

export class MixOutputLoudness {
  private readonly meter: LoudnessMeter;
  private readonly limiter: MicLimiter;
  private readonly delay: Float64Array;
  private readonly stepDbPerSample: number;
  private readonly releaseSamples: number;
  /** dB per sample while a new voice's start takes the old gain away; 0 otherwise. */
  private releaseStepDb = 0;
  private readonly settleSamplesAfterVoice: number;
  /** Samples left before a new voice's own mix fills the window the level is set from. */
  private settleSamples = 0;
  private readonly gate = new SingingGate();
  private delayIndex = 0;
  private gainDb = 0;
  private wantedDb = 0;
  private appliedDb = 0;
  private appliedLinear = 1;
  private limitedSamples = 0;

  constructor(sampleRate: number, private readonly options: MixOutputLoudnessOptions) {
    this.meter = new LoudnessMeter(sampleRate);
    this.limiter = new MicLimiter(sampleRate);
    this.delay = new Float64Array(this.limiter.lookaheadSamples);
    this.stepDbPerSample = options.rateDbPerSecond / sampleRate;
    this.releaseSamples = Math.round((NEW_VOICE_RELEASE_MS / 1000) * sampleRate);
    this.settleSamplesAfterVoice = Math.round((NEW_VOICE_SETTLE_MS / 1000) * sampleRate);
  }

  /**
   * Another singer or input device holds the Mic. The duck may never have
   * gone out between them, so the last voice's gain and floor go now, within
   * 20 ms, and the next is leveled from 0 dB.
   */
  voiceChanged() {
    this.gate.reset();
    this.wantedDb = 0;
    this.releaseStepDb = Math.abs(this.gainDb) / this.releaseSamples;
    this.settleSamples = this.settleSamplesAfterVoice;
  }

  /**
   * The mix clock restarted: nothing of the old mix may come out of the
   * delay into the new one, nor set its level.
   */
  reset() {
    this.delay.fill(0);
    this.delayIndex = 0;
    this.limiter.reset();
    this.meter.reset();
    this.gate.reset();
    this.gainDb = 0;
    this.wantedDb = 0;
    this.appliedDb = 0;
    this.appliedLinear = 1;
    this.releaseStepDb = 0;
    this.settleSamples = 0;
  }

  /** The gain on the last sample in, linear; the limiter comes after it. */
  get appliedGain() {
    return this.appliedLinear;
  }

  /** The limiter and what its look-ahead holds, oldest first, to go on from elsewhere (`late-voice.ts`). */
  limiterState() {
    const delayed = new Float64Array(this.delay.length);
    for (let i = 0; i < delayed.length; i += 1) delayed[i] = this.delay[(this.delayIndex + i) % this.delay.length];
    return { limiter: this.limiter.clone(), delayed };
  }

  /** Output delay, samples: the limiter's look-ahead. */
  get latencySamples() {
    return this.delay.length;
  }

  /** The voice's momentary loudness, once per 100 ms block; decides when the level may move. */
  observeVoice(momentaryLufs: number | null) {
    this.gate.update(momentaryLufs, VOICE_BLOCK_MS);
  }

  /** One mixed sample in, one delayed and leveled sample out. `duck` is the bus's 0..1 voice-over-song share. */
  process(value: number, duck: number) {
    if (duck === 0 && (this.gainDb !== 0 || this.wantedDb !== 0 || this.gate.floor !== null)) {
      this.gainDb = 0;
      this.wantedDb = 0;
      this.releaseStepDb = 0;
      this.gate.reset();
      this.settleSamples = this.settleSamplesAfterVoice;
    }
    if (this.settleSamples > 0 && duck > 0) this.settleSamples -= 1;
    if (this.meter.push(value) && this.releaseStepDb === 0 && this.settleSamples === 0) {
      const mix = this.meter.shortTermLufs;
      // Holding stops a move in progress too, not only the next one.
      this.wantedDb = duck >= 1 && this.gate.singing && mix !== null && Number.isFinite(mix) && mix > MIX_PRESENT_LUFS
        ? Math.min(this.options.maxBoostDb, Math.max(-this.options.maxCutDb, this.options.targetLufs - mix))
        : this.gainDb;
    }
    if (this.gainDb !== this.wantedDb) {
      const step = Math.min(this.releaseStepDb || this.stepDbPerSample, Math.abs(this.wantedDb - this.gainDb));
      this.gainDb += this.wantedDb > this.gainDb ? step : -step;
    }
    if (this.releaseStepDb !== 0 && this.gainDb === this.wantedDb) this.releaseStepDb = 0;
    const applied = this.gainDb * duck;
    if (applied !== this.appliedDb) {
      this.appliedDb = applied;
      this.appliedLinear = 10 ** (applied / 20);
    }
    const gained = value * this.appliedLinear;
    const delayed = this.delay[this.delayIndex];
    this.delay[this.delayIndex] = gained;
    this.delayIndex = (this.delayIndex + 1) % this.delay.length;
    const out = this.limiter.apply(delayed, gained);
    if (this.limiter.limiting) this.limitedSamples += 1;
    return out;
  }

  status() {
    return {
      gainDb: Math.round(this.appliedDb * 10) / 10,
      wantedDb: Math.round(this.wantedDb * 10) / 10,
      singing: this.gate.singing,
      limitedSamples: this.limitedSamples,
    };
  }
}
