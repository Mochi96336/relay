/**
 * A little room around the voice, added to the mix only.
 *
 * A phone's microphone hears the singer dry and close, while the song comes
 * mixed in its own space; side by side the voice sits outside the song. On
 * 2026-11-30 three amounts were heard on two Takes against none, and 14 dB
 * under the voice, decaying in about 1.2 s (RT60), was chosen. Heavier (8 dB
 * under, 1.5 s) was clearly heard as reverb. On 2026-12-12, heard live in a
 * full room, 14 dB was too much: it is now about 18 dB under, same decay.
 *
 * - 25 ms pre-delay, so each word is heard before its room and the voice is
 *   not pushed back behind the song.
 * - Only 300 Hz to 6 kHz is sent: a reverberant low end muddies the song's
 *   bass, and a reverberant top lifts the Mic's hiss.
 * - Freeverb (Jezar, public domain): eight damped combs and four all-passes,
 *   tunings scaled from 44.1 kHz. It is fixed and linear, nothing adapts.
 *
 * Its gain is fixed, not measured from the voice: on the 11-28 Takes the
 * old gain gave −12.6 and −15.6 dB of reverb energy against the voice; this
 * one is 4 dB lower. Take stems keep the dry voice.
 */

/** The send's band. */
const SEND_LOW_HZ = 300;
const SEND_HIGH_HZ = 6_000;
const PRE_DELAY_MS = 25;
/** Comb feedback for an RT60 of about 1.2 s; damping of the combs' highs. */
const FEEDBACK = 0.84;
const DAMPING = 0.4;
/** The reverb's output against the voice: about −18 dB of its energy (4 dB under the −41.3 chosen on 11-30). */
export const VOICE_REVERB_WET_DB = -45.3;
const COMB_TUNING = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNING = [556, 441, 341, 225];
const ALLPASS_FEEDBACK = 0.5;
const TUNING_RATE = 44_100;

class Biquad {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private readonly b: [number, number, number];
  private readonly a1: number;
  private readonly a2: number;

  constructor(kind: 'low' | 'high', hz: number, sampleRate: number) {
    const w = (2 * Math.PI * hz) / sampleRate;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;
    this.b = kind === 'low'
      ? [(1 - cos) / 2 / a0, (1 - cos) / a0, (1 - cos) / 2 / a0]
      : [(1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0];
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  apply(x: number) {
    const y = this.b[0] * x + this.b[1] * this.x1 + this.b[2] * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }

  reset() {
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
}

type Line = { buffer: Float64Array; at: number; store: number };

export class VoiceReverb {
  private readonly high: Biquad;
  private readonly low: Biquad;
  private readonly preDelay: Line;
  private readonly combs: Line[];
  private readonly allpasses: Line[];
  private readonly wetGain = 10 ** (VOICE_REVERB_WET_DB / 20);

  constructor(sampleRate: number) {
    const scale = sampleRate / TUNING_RATE;
    const line = (samples: number): Line => ({ buffer: new Float64Array(Math.max(1, Math.round(samples))), at: 0, store: 0 });
    this.high = new Biquad('high', SEND_LOW_HZ, sampleRate);
    this.low = new Biquad('low', SEND_HIGH_HZ, sampleRate);
    this.preDelay = line((PRE_DELAY_MS / 1000) * sampleRate);
    this.combs = COMB_TUNING.map((n) => line(n * scale));
    this.allpasses = ALLPASS_TUNING.map((n) => line(n * scale));
  }

  /**
   * The reverb to add to this voice sample. A sample that is not a number is
   * taken as silence: once inside the filters and combs it would recirculate,
   * and the mix's own guard would then hold the room silent until a reset.
   */
  wetFor(voice: number) {
    const delay = this.preDelay;
    const sent = delay.buffer[delay.at];
    delay.buffer[delay.at] = this.low.apply(this.high.apply(Number.isFinite(voice) ? voice : 0));
    delay.at = (delay.at + 1) % delay.buffer.length;

    let out = 0;
    for (const comb of this.combs) {
      const held = comb.buffer[comb.at];
      comb.store = held * (1 - DAMPING) + comb.store * DAMPING;
      comb.buffer[comb.at] = sent + comb.store * FEEDBACK;
      comb.at = (comb.at + 1) % comb.buffer.length;
      out += held;
    }
    for (const allpass of this.allpasses) {
      const held = allpass.buffer[allpass.at];
      allpass.buffer[allpass.at] = out + held * ALLPASS_FEEDBACK;
      allpass.at = (allpass.at + 1) % allpass.buffer.length;
      out = held - out;
    }
    return out * this.wetGain;
  }

  /** A new mix clock: no tail carries over. */
  reset() {
    this.high.reset();
    this.low.reset();
    for (const line of [this.preDelay, ...this.combs, ...this.allpasses]) {
      line.buffer.fill(0);
      line.at = 0;
      line.store = 0;
    }
  }
}
