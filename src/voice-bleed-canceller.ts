import { Fft } from './fft.js';

/**
 * Takes the song's copy out of a Mic that carries it.
 *
 * A phone or earbud playing the song back into its microphone puts a copy of
 * the song in the voice (voice-bleed-detector.ts): 7-20 dB under the song in
 * the mix on all three Takes of 2026-11-28. Left in, it moves with anything
 * that moves the voice's gain, it reads as singing to the song's own gain and
 * to the voice's memory, and it sums with the song a few ms off.
 *
 * The room has the song exactly as delivered, so the copy is an echo of a
 * known signal: a partitioned frequency-domain block NLMS (as in Speex's MDF)
 * learns the path from song to Mic and subtracts its estimate. The bulk delay
 * comes from the detector's measured lag; the taps cover 3 ms before it and
 * about 32 after, for the speaker's own ringing and the room around it: 5.5
 * ms of taps took a real Take's copy down by 1-2 dB, where an offline 32 ms
 * filter had taken it to nothing. Seven 240-tap partitions share each block's
 * reference spectrum, and one is constrained per block. The filter runs only
 * while the detector hears a copy; a clean Mic passes untouched, sample for
 * sample.
 *
 * It must never learn the voice. Each frequency's step goes with the
 * coherence of the song and what is left of the Mic there: high while copy
 * remains, near zero once it is gone or where a singer fills that band, since
 * the voice does not correlate with the song. A plain step learned the voice
 * as noise: with a singer as loud as the copy, 8.6 dB of copy was left
 * under the voice; with coherence, 27 dB. A Mic 30 dB over what the
 * copy can explain is not learned from at all, and a filter whose output
 * grows the Mic is reset.
 *
 * Works on the Mic before its gain, so the gain may move freely. A copy may
 * arrive a little ahead of the song as mixed (one Take sat at -0.4 to -3 ms):
 * the room reads that much of the song ahead of the frame, from what it has
 * already buffered, so the output is not delayed for it.
 */

/** Taps before the detector's lag, ms, for its rounding and the path's onset. */
const PRE_LAG_MS = 3;
/** Taps in all, ms: the speaker's ringing and the room around it. */
const TAPS_MS = 35;
/**
 * Normalized step, against the reference's power summed over the partitions.
 * Normalizing by the newest block's power alone ran away at a song's
 * transient (old loud blocks, a quiet now) and popped a real Take 12 dB over
 * the Mic.
 */
const STEP = 0.5;
/**
 * It may only take energy out. Taking the whole estimate adds energy to a
 * window exactly when the estimate's best fit to the Mic, g = <mic,y>/<y,y>,
 * is under 1/2; there it is scaled by 2g, which leaves the window's energy
 * where the Mic had it. A right estimate is taken whole, a wrong one (a
 * filter running away at a transient, a phone gating its own Mic) not at
 * all: on a real Take that was a 12 dB pop over the Mic. Scaling by g itself
 * also cut a right estimate under a loud singer, whose voice makes g noisy.
 * Scales are interpolated across windows, never above a window's own.
 */
const SAFE_WINDOW_MS = 5;
/** Per-bin power smoothing across blocks. */
const POWER_SMOOTHING = 0.9;
/** Cross-spectrum smoothing for the coherence: about 30 blocks, 150 ms. */
const COHERENCE_SMOOTHING = 0.97;
/** What that smoothing reads between unrelated signals, doubled for margin. */
const COHERENCE_BIAS = (2 * (1 - COHERENCE_SMOOTHING)) / (1 + COHERENCE_SMOOTHING);
/** A Mic this much over the copy it carries is a singer: hold. */
const SINGER_OVER_COPY = 1_000;
/** The filter's output fades in and out over this, so engaging is not a step. */
const FADE_MS = 50;
/**
 * The filter moves only when the copy leaves the span it covers well: under
 * half its lead, or into its last 10 ms. Moving for every lag reading (one
 * copy read 0.5 to 5 ms block to block) threw away what was learned.
 */
const KEEP_LATE_MS = 10;
/** Output this much over the Mic for this many frames is a filter gone wrong. */
const DIVERGED_RATIO = 1.26;
const DIVERGED_FRAMES = 3;
/**
 * A filter gone wrong fades out over this before it starts over. Zeroed at
 * once, the copy it was taking out came back within one sample.
 */
const RECOVER_FADE_MS = 20;
const SONG_HISTORY = 1 << 15;
/**
 * The song read past the frame, ms: how far ahead of the song a copy can be
 * cancelled, less PRE_LAG_MS. One Take's copy drifted from -10 to -23 ms with
 * the phone's clock; the live song timeline holds about 400 ms ahead of the
 * mix, and the detector searches to -100.
 */
export const BLEED_CANCEL_LOOKAHEAD_MS = 100;
const BLOCKS_PER_FRAME = 4;

const nextPowerOfTwo = (n: number) => 2 ** Math.ceil(Math.log2(n));

export type BleedPath = {
  /**
   * The copy's lag behind the song as mixed, samples; negative when it runs
   * ahead. Null, or further ahead than the song is read ahead: nothing to cancel.
   */
  lagSamples: number | null;
  /** The copy's gain against the song as delivered, in the Mic's own (pre-gain) units. */
  copyGain: number;
};

export class VoiceBleedCanceller {
  readonly block: number;
  readonly partitions: number;
  private readonly size: number;
  private readonly fft: Fft;
  private readonly preLag: number;
  private readonly lookahead: number;
  private readonly ahead: Float64Array;
  private readonly keepLate: number;
  private readonly fadeStep: number;
  private readonly recoverFadeStep: number;
  private readonly song = new Float64Array(SONG_HISTORY);
  private songCount = 0;
  /** Reference spectra of recent blocks, the newest at blockCount - 1. */
  private readonly spectraRe: Float64Array[];
  private readonly spectraIm: Float64Array[];
  private blockCount = 0;
  /** This frame's first block. */
  private frameBlock = 0;
  private readonly weightsRe: Float64Array[];
  private readonly weightsIm: Float64Array[];
  private readonly crossRe: Float64Array[];
  private readonly crossIm: Float64Array[];
  private readonly power: Float64Array;
  private readonly errorPower: Float64Array;
  private readonly blockReferencePower = new Float64Array(BLOCKS_PER_FRAME);
  private readonly estimate: Float64Array;
  private readonly mic: Float64Array;
  private readonly scratchRe: Float64Array;
  private readonly scratchIm: Float64Array;
  private readonly scratchPower: Float64Array;
  private constrainNext = 0;
  private delay = 0;
  private engaged = false;
  private copyGain = 0;
  private running = false;
  private fade = 0;
  private divergedFrames = 0;
  /** Diverged: fading out, to start over once silent. */
  private recovering = false;
  private pendingPath: BleedPath | null = null;
  private pathPending = false;
  /** The filter's own estimate, unscaled, for learning. */
  private readonly rawEstimate: Float64Array;
  private readonly safeWindow: number;
  private readonly windowScales: Float64Array;
  private lastWindowScale = 1;
  private learned = false;
  private runaways = 0;
  private micEnergy = 0;
  private residualEnergy = 0;

  constructor(sampleRate: number, private readonly frameSamples: number) {
    this.block = frameSamples / BLOCKS_PER_FRAME;
    if (!Number.isInteger(this.block)) throw new Error(`frame of ${frameSamples} samples does not split into 4 blocks`);
    this.size = nextPowerOfTwo(2 * this.block);
    this.partitions = Math.ceil(((TAPS_MS / 1000) * sampleRate) / this.block);
    this.fft = new Fft(this.size);
    this.preLag = Math.round((PRE_LAG_MS / 1000) * sampleRate);
    this.lookahead = Math.round((BLEED_CANCEL_LOOKAHEAD_MS / 1000) * sampleRate);
    this.ahead = new Float64Array(this.lookahead);
    this.keepLate = Math.round((KEEP_LATE_MS / 1000) * sampleRate);
    this.fadeStep = 1 / Math.max(1, Math.round((FADE_MS / 1000) * sampleRate));
    this.recoverFadeStep = 1 / Math.max(1, Math.round((RECOVER_FADE_MS / 1000) * sampleRate));
    const spectra = this.partitions + BLOCKS_PER_FRAME;
    const make = (count: number) => Array.from({ length: count }, () => new Float64Array(this.size));
    this.spectraRe = make(spectra);
    this.spectraIm = make(spectra);
    this.weightsRe = make(this.partitions);
    this.weightsIm = make(this.partitions);
    this.crossRe = make(this.partitions);
    this.crossIm = make(this.partitions);
    this.power = new Float64Array(this.size);
    this.errorPower = new Float64Array(this.size);
    this.estimate = new Float64Array(frameSamples);
    this.rawEstimate = new Float64Array(frameSamples);
    this.safeWindow = Math.max(1, Math.round((SAFE_WINDOW_MS / 1000) * sampleRate));
    this.windowScales = new Float64Array(Math.ceil(frameSamples / this.safeWindow));
    this.mic = new Float64Array(frameSamples);
    this.scratchRe = new Float64Array(this.size);
    this.scratchIm = new Float64Array(this.size);
    this.scratchPower = new Float64Array(this.size);
  }

  /** Taps in all. */
  get taps() {
    return this.partitions * this.block;
  }

  /** Song samples it wants past each frame. */
  get lookaheadSamples() {
    return this.lookahead;
  }

  /** Whether it is cancelling a copy, or will from the next frame. */
  get active() {
    return this.pathPending ? this.engages(this.pendingPath) : this.engaged;
  }

  private engages(path: BleedPath | null) {
    const lag = path?.lagSamples ?? null;
    return lag !== null && lag - this.preLag >= -this.lookahead;
  }

  private spectrum(blockIndex: number) {
    const slot = ((blockIndex % this.spectraRe.length) + this.spectraRe.length) % this.spectraRe.length;
    return { re: this.spectraRe[slot], im: this.spectraIm[slot] };
  }

  /**
   * The detector's latest copy: where it is, how strong, and whether to
   * cancel it. Taken at the next frame: this one was estimated at the old
   * placement, and learning from it against spectra moved halfway would
   * step the far partitions wrong.
   */
  setPath(path: BleedPath | null) {
    this.pendingPath = path;
    this.pathPending = true;
  }

  private applyPath(path: BleedPath | null) {
    const lag = path?.lagSamples ?? null;
    this.engaged = this.engages(path);
    if (!this.engaged || lag === null) return;
    this.copyGain = path!.copyGain;
    const delay = lag - this.preLag;
    if (!this.learned) {
      this.delay = delay;
    } else if (lag < this.delay + this.preLag / 2 || lag > this.delay + this.taps - this.keepLate) {
      this.moveWeights(delay);
    }
  }

  /** The Mic's alignment or capture jumped: what was learned no longer lines up. */
  resetWeights() {
    for (const w of [...this.weightsRe, ...this.weightsIm, ...this.crossRe, ...this.crossIm]) w.fill(0);
    this.power.fill(0);
    this.errorPower.fill(0);
    this.divergedFrames = 0;
    this.recovering = false;
    this.learned = false;
  }

  /** A new voice: forget everything but the song. */
  reset() {
    this.resetWeights();
    this.pendingPath = null;
    this.pathPending = false;
    this.engaged = false;
    this.running = false;
    this.fade = 0;
    this.lastWindowScale = 1;
    this.micEnergy = 0;
    this.residualEnergy = 0;
  }

  /**
   * The song for this frame, as delivered and aligned with the frame the mix
   * is about to sum, the song buffered past it (`lookaheadSamples`, or
   * fewer), and this frame's Mic as it will be read, for the scaling that
   * keeps the canceller from adding anything. Returns whether this frame
   * carries an estimate.
   */
  prepare(song: Int16Array, ahead: Int16Array | null = null, mic: Int16Array | null = null) {
    if (this.pathPending) {
      this.pathPending = false;
      this.applyPath(this.pendingPath);
    }
    for (let i = 0; i < this.frameSamples; i += 1) {
      this.song[(this.songCount + i) & (SONG_HISTORY - 1)] = (song[i] ?? 0) / 32768;
    }
    this.songCount += this.frameSamples;
    for (let i = 0; i < this.lookahead; i += 1) this.ahead[i] = ahead && i < ahead.length ? ahead[i] / 32768 : 0;
    this.frameBlock = this.blockCount;
    const wasRunning = this.running;
    this.running = this.engaged || this.fade > 0;
    if (!this.running) {
      this.blockCount += BLOCKS_PER_FRAME;
      if (this.learned) this.resetWeights();
      return false;
    }
    // The partitions reach back over earlier blocks: just started, those
    // spectra were never taken.
    if (!wasRunning) this.rebuildPastSpectra();
    for (let b = 0; b < BLOCKS_PER_FRAME; b += 1) {
      this.blockReferencePower[b] = this.fillSpectrum(this.blockCount);
      this.blockCount += 1;
    }
    for (let b = 0; b < BLOCKS_PER_FRAME; b += 1) this.estimateBlock(b);
    this.rawEstimate.set(this.estimate);
    if (mic) this.scaleToMic(mic);
    return true;
  }

  /** Scale the estimate, window by window, so that it never adds energy to `mic`. */
  private scaleToMic(mic: Int16Array) {
    const w = this.safeWindow;
    const n = this.frameSamples;
    for (let k = 0; k * w < n; k += 1) {
      let cross = 0;
      let energy = 0;
      for (let i = k * w; i < Math.min(n, (k + 1) * w); i += 1) {
        const m = (mic[i] ?? 0) / 32768;
        const y = this.rawEstimate[i];
        cross += m * y;
        energy += y * y;
      }
      this.windowScales[k] = energy > 0 ? Math.min(1, Math.max(0, (2 * cross) / energy)) : 1;
    }
    // Interpolated from window centre to centre, from the last frame's last.
    for (let i = 0; i < n; i += 1) {
      const position = (i - (w - 1) / 2) / w;
      const k = Math.floor(position);
      const fraction = position - k;
      const from = k < 0 ? this.lastWindowScale : this.windowScales[Math.min(k, this.windowScales.length - 1)];
      const to = this.windowScales[Math.min(Math.max(k + 1, 0), this.windowScales.length - 1)];
      // Never over the sample's own window's safe scale: a drop takes hold at
      // once (a gated Mic stays silent), a rise is still smooth.
      const own = this.windowScales[Math.floor(i / w)];
      this.estimate[i] = this.rawEstimate[i] * Math.min(own, from + (to - from) * fraction);
    }
    this.lastWindowScale = this.windowScales[this.windowScales.length - 1];
  }

  /** The reference spectrum of block `blockIndex` at the current delay; returns its new samples' mean power. */
  private fillSpectrum(blockIndex: number) {
    const { size, block } = this;
    const { re, im } = this.spectrum(blockIndex);
    const blockStart = blockIndex * block;
    let referencePower = 0;
    for (let j = 0; j < size; j += 1) {
      const t = blockStart - (size - block) + j - this.delay;
      const value = t < 0 ? 0 : t < this.songCount ? this.song[t & (SONG_HISTORY - 1)] : this.ahead[t - this.songCount] ?? 0;
      re[j] = value;
      im[j] = 0;
      if (j >= size - block) referencePower += value * value;
    }
    this.fft.transform(re, im);
    return referencePower / block;
  }

  private rebuildPastSpectra() {
    for (let p = this.partitions - 1; p >= 1; p -= 1) {
      if (this.blockCount - p >= 0) this.fillSpectrum(this.blockCount - p);
    }
  }

  private estimateBlock(b: number) {
    const { size, block } = this;
    const yRe = this.scratchRe;
    const yIm = this.scratchIm;
    yRe.fill(0);
    yIm.fill(0);
    for (let p = 0; p < this.partitions; p += 1) {
      const { re, im } = this.spectrum(this.frameBlock + b - p);
      const wr = this.weightsRe[p];
      const wi = this.weightsIm[p];
      for (let k = 0; k < size; k += 1) {
        yRe[k] += re[k] * wr[k] - im[k] * wi[k];
        yIm[k] += re[k] * wi[k] + im[k] * wr[k];
      }
    }
    this.fft.transform(yRe, yIm, true);
    for (let i = 0; i < block; i += 1) this.estimate[b * block + i] = yRe[size - block + i];
  }

  /**
   * The copy to take out of Mic sample `i` of this frame, in the Mic's own
   * units, with the fade applied; `mic` is that sample as read, for learning.
   */
  cancel(i: number, mic: number) {
    this.mic[i] = mic;
    if (!this.running) return 0;
    const target = this.engaged && !this.recovering ? 1 : 0;
    if (this.fade !== target) {
      this.fade = target > this.fade
        ? Math.min(1, this.fade + this.fadeStep)
        : Math.max(0, this.fade - (this.recovering ? this.recoverFadeStep : this.fadeStep));
    }
    return this.estimate[i] * this.fade;
  }

  /**
   * The copy this frame will take out of a later sample `j`, for a limiter
   * that looks ahead; null past this frame, where nothing is estimated yet.
   */
  peek(j: number) {
    if (!this.running) return 0;
    return j < this.frameSamples ? this.estimate[j] * this.fade : null;
  }

  /** After the frame is mixed: learn from it. `learn` false holds the filter (a gap, a jump). */
  finishFrame(learn: boolean) {
    if (!this.running) return;
    if (this.recovering) {
      // Nothing learned while fading out; once out, start over.
      if (this.fade === 0) this.resetWeights();
      return;
    }
    const { size, block } = this;
    let micEnergy = 0;
    let residualEnergy = 0;
    for (let b = 0; b < BLOCKS_PER_FRAME; b += 1) {
      const eRe = this.scratchRe;
      const eIm = this.scratchIm;
      eRe.fill(0);
      eIm.fill(0);
      let blockMic = 0;
      let blockEstimate = 0;
      for (let i = 0; i < block; i += 1) {
        const m = this.mic[b * block + i];
        const y = this.rawEstimate[b * block + i];
        const e = m - y;
        eRe[size - block + i] = e;
        blockMic += m * m;
        blockEstimate += y * y;
        residualEnergy += e * e;
      }
      micEnergy += blockMic;
      if (!learn || !this.engaged) continue;
      const expected = Math.max(this.copyGain ** 2 * this.blockReferencePower[b], blockEstimate / block);
      const micPower = blockMic / block;
      if (micPower <= 0 || expected <= 0 || micPower > SINGER_OVER_COPY * expected) continue;
      this.learnBlock(b, eRe, eIm);
    }
    this.micEnergy = micEnergy;
    this.residualEnergy = residualEnergy;
    if (micEnergy > 1e-9 && residualEnergy > DIVERGED_RATIO * micEnergy) {
      this.divergedFrames += 1;
      if (this.divergedFrames >= DIVERGED_FRAMES) {
        this.recovering = true;
        this.runaways += 1;
      }
    } else {
      this.divergedFrames = 0;
    }
  }

  private learnBlock(b: number, eRe: Float64Array, eIm: Float64Array) {
    const { size, block, partitions } = this;
    this.fft.transform(eRe, eIm);
    // The reference power each partition actually carries, summed (as MDF
    // does), so an old loud block is not stepped as if the song were quiet.
    const summed = this.scratchPower;
    summed.fill(0);
    for (let p = 0; p < partitions; p += 1) {
      const { re, im } = this.spectrum(this.frameBlock + b - p);
      for (let k = 0; k < size; k += 1) summed[k] += re[k] * re[k] + im[k] * im[k];
    }
    let floor = 0;
    for (let k = 0; k < size; k += 1) {
      const x2 = summed[k];
      this.power[k] = this.power[k] === 0 ? x2 : POWER_SMOOTHING * this.power[k] + (1 - POWER_SMOOTHING) * x2;
      floor += this.power[k];
      const e2 = eRe[k] ** 2 + eIm[k] ** 2;
      this.errorPower[k] = COHERENCE_SMOOTHING * this.errorPower[k] + (1 - COHERENCE_SMOOTHING) * e2;
    }
    const regularization = (floor / size) * 1e-3 + 1e-12;
    const c = COHERENCE_SMOOTHING;
    for (let p = 0; p < partitions; p += 1) {
      const { re, im } = this.spectrum(this.frameBlock + b - p);
      const wr = this.weightsRe[p];
      const wi = this.weightsIm[p];
      const cr = this.crossRe[p];
      const ci = this.crossIm[p];
      for (let k = 0; k < size; k += 1) {
        // conj(X) E: the gradient, and smoothed, this partition's cross-spectrum.
        const xr = re[k] * eRe[k] + im[k] * eIm[k];
        const xi = re[k] * eIm[k] - im[k] * eRe[k];
        cr[k] = c * cr[k] + (1 - c) * xr;
        ci[k] = c * ci[k] + (1 - c) * xi;
        // Coherence against this partition's share of the summed power.
        const share = this.power[k] / partitions;
        const measured = share > 0 && this.errorPower[k] > 0
          ? Math.min(1, (cr[k] ** 2 + ci[k] ** 2) / (share * this.errorPower[k]))
          : 0;
        // Unrelated signals still read about 1/66 over these 66-odd blocks;
        // that bias, learned, left the voice with noise 22 dB under it.
        const coherence = Math.max(0, (measured - COHERENCE_BIAS) / (1 - COHERENCE_BIAS));
        if (coherence === 0) continue;
        const scale = (STEP * coherence) / (this.power[k] + regularization);
        wr[k] += scale * xr;
        wi[k] += scale * xi;
      }
    }
    // One partition a block is held to its taps, in turn, as MDF does: a
    // circular wrap left alone would learn nonsense.
    const p = this.constrainNext;
    this.constrainNext = (this.constrainNext + 1) % partitions;
    const re = this.scratchRe;
    const im = this.scratchIm;
    re.set(this.weightsRe[p]);
    im.set(this.weightsIm[p]);
    this.fft.transform(re, im, true);
    re.fill(0, block);
    im.fill(0);
    this.fft.transform(re, im);
    this.weightsRe[p].set(re);
    this.weightsIm[p].set(im);
    this.learned = true;
  }

  /** Re-place the learned taps for a copy whose lag moved, keeping what still lines up. */
  private moveWeights(delay: number) {
    const shift = this.delay - delay;
    const taps = new Float64Array(this.taps);
    const re = this.scratchRe;
    const im = this.scratchIm;
    for (let p = 0; p < this.partitions; p += 1) {
      re.set(this.weightsRe[p]);
      im.set(this.weightsIm[p]);
      this.fft.transform(re, im, true);
      for (let j = 0; j < this.block; j += 1) taps[p * this.block + j] = re[j];
    }
    const moved = new Float64Array(this.taps);
    for (let k = 0; k < this.taps; k += 1) {
      const from = k - shift;
      if (from >= 0 && from < this.taps) moved[k] = taps[from];
    }
    for (let p = 0; p < this.partitions; p += 1) {
      re.fill(0);
      im.fill(0);
      for (let j = 0; j < this.block; j += 1) re[j] = moved[p * this.block + j];
      this.fft.transform(re, im);
      this.weightsRe[p].set(re);
      this.weightsIm[p].set(im);
    }
    // The cross-spectra and the past blocks' spectra were for the old placement.
    for (const w of [...this.crossRe, ...this.crossIm]) w.fill(0);
    this.delay = delay;
    if (this.running) this.rebuildPastSpectra();
  }

  status() {
    const reduction = this.micEnergy > 0 && this.residualEnergy > 0 ? 10 * Math.log10(this.micEnergy / this.residualEnergy) : null;
    return {
      engaged: this.engaged,
      fade: Math.round(this.fade * 100) / 100,
      delaySamples: this.delay,
      runaways: this.runaways,
      /** Mic over what is left of it, dB, over the last frame: singing keeps this small. */
      lastFrameReductionDb: reduction === null ? null : Math.round(reduction * 10) / 10,
    };
  }
}
