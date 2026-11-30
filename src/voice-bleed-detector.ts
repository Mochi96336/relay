/**
 * Whether a Mic carries the song it is singing over.
 *
 * A phone or earbud playing the song back into its own microphone puts a
 * copy of the song in the voice. Anything that moves the voice's gain over
 * time then moves that copy against the song itself: on 2026-11-28 one Mic
 * carried the song inverted and 0.4 ms off, 5-11 dB under the voice channel's
 * energy, and compressing that voice made the guitar's level and tone waver
 * as the copy cancelled more or less of it. All three Takes measured that
 * day carried the song for part of their length, at a steady lag (drifting
 * 36 to 29 ms on one), 7-20 dB under the song in the mix. The tuned
 * compressor moved the song about 1 dB on them, which was not heard, so it
 * no longer waits on this; the detector places the canceller.
 *
 * The room has both signals, so it measures the copy directly: at the lag
 * where voice and song correlate most, per 2 s block, the regression of voice
 * on song is the copy's gain. The lag is searched over -100 to +200 ms, since
 * a phone's own playback can run ahead of the room's song or well behind it
 * (0-60 ms missed a copy at 80 ms and at -10 ms). Searching that at 8 kHz
 * took 7.6% of a Pi core per Mic, so the search runs at 2 kHz as the audio
 * arrives, and only the lags around its best are measured at 8 kHz when the
 * block ends. The copy's level and lag come from that 8 kHz measurement. What a moving voice
 * gain does to the song depends on that copy against the song as the mix
 * carries it, so the copy is judged relative to the song's gain in the mix.
 * At -24 dB a compressor's swing of about 2x moves the song under half a dB.
 * Judging it against the voice channel's energy instead called a clean
 * earbud bleeding through every instrumental, where a faint copy is all the
 * voice channel holds. A block with no song playing, or no voice, says nothing.
 *
 * The verdict is asymmetric and starts unproven: a new capture reads clean
 * after `FIRST_CLEAN_BLOCKS` blocks with any copy under the level; two blocks
 * over it at the same lag call it bleeding, and an ambiguous block (over the
 * level at a wandering lag) changes nothing. After bleeding it takes
 * `CLEAN_BLOCKS_AFTER_BLEED` clean blocks with no copy between them, so a
 * voice-dynamics stage does not flap on and off through a song.
 */

/** 48 kHz to 8 kHz for the measurement, then 8 kHz to 2 kHz for the search. */
const FINE_DECIMATION = 6;
const COARSE_DECIMATION = 4;
const BLOCK_SECONDS = 2;
/** The copy may arrive this early (negative) or late against the song. */
const MIN_LAG_MS = -100;
const MAX_LAG_MS = 200;
/** The 8 kHz measurement covers the search's best lag this far either side (2 kHz steps are 0.5 ms). */
const FINE_SPAN_MS = 0.75;
/** A copy of the song this far under the song in the mix is too faint to waver it. */
export const BLEED_RELATIVE_DB = -24;
/** A new capture: 6 s of the song not in the voice. */
const FIRST_CLEAN_BLOCKS = 3;
/** After the song was heard in it: 40 s. */
const CLEAN_BLOCKS_AFTER_BLEED = 20;
/**
 * A copy is a path, so it sits at the same lag block after block (one drifted
 * 0.15 ms per block with the clocks). The largest lag between unrelated
 * signals lands anywhere in the search, and a loud voice over a quiet song
 * lifts it past the level alone. Music's own correlation spreads a real copy
 * over many lags, so a peak standing out of the rest is no test.
 */
const SAME_PATH_LAG_MS = 1;
/** Under this mean square a block has no song (or no voice) to judge from. */
const PRESENT_MEAN_SQUARE = 1e-7;
/** 8 kHz history: a block, its earliest lag and its latest, with room to spare. */
const FINE_RING = 1 << 15;
const COARSE_RING = 1 << 10;

export class VoiceBleedDetector {
  private readonly fineRate: number;
  private readonly coarseBlock: number;
  /** The voice is searched this many 2 kHz samples late, so a copy ahead of the song is in reach. */
  private readonly coarseVoiceDelay: number;
  private readonly coarseLags: number;
  private readonly minFineLag: number;
  private readonly maxFineLag: number;
  private readonly fineSpan: number;
  private readonly fineVoice = new Float64Array(FINE_RING);
  private readonly fineSong = new Float64Array(FINE_RING);
  private readonly coarseVoice = new Float64Array(COARSE_RING);
  private readonly coarseSong = new Float64Array(COARSE_RING);
  private readonly coarseSums: Float64Array;
  /** 8 kHz and 2 kHz samples written so far. */
  private fineCount = 0;
  private coarseCount = 0;
  private voiceAccumulator = 0;
  private songAccumulator = 0;
  private phase = 0;
  private coarseVoiceAccumulator = 0;
  private coarseSongAccumulator = 0;
  private coarsePhase = 0;
  private blockFill = 0;
  private songGainSum = 0;
  private songGainSamples = 0;
  /** The last block's copy lag, 8 kHz samples, positive when the copy is late. */
  private lastLag: number | null = null;
  private cleanBlocks = 0;
  private cleanBlocksNeeded = FIRST_CLEAN_BLOCKS;
  /** Not yet shown clean: a voice stage waits for the proof. */
  private bleeding = true;
  private lastRelativeDb: number | null = null;
  /**
   * The copy as the last block that convicted it measured: over the level at
   * a steady lag. An ambiguous or clean block leaves it: a loud voice over a
   * quiet song lands its best match at any lag, and a canceller moved there
   * throws away what it learned.
   */
  private pathLag: number | null = null;
  /** Its gain against the song as delivered, in the voice's units. */
  private pathCopyGain: number | null = null;

  constructor(sampleRate: number) {
    this.fineRate = sampleRate / FINE_DECIMATION;
    const coarseRate = this.fineRate / COARSE_DECIMATION;
    this.coarseBlock = Math.round(BLOCK_SECONDS * coarseRate);
    this.coarseVoiceDelay = Math.round((-MIN_LAG_MS / 1000) * coarseRate);
    this.coarseLags = this.coarseVoiceDelay + Math.round((MAX_LAG_MS / 1000) * coarseRate) + 1;
    this.coarseSums = new Float64Array(this.coarseLags);
    this.minFineLag = Math.round((MIN_LAG_MS / 1000) * this.fineRate);
    this.maxFineLag = Math.round((MAX_LAG_MS / 1000) * this.fineRate);
    this.fineSpan = Math.round((FINE_SPAN_MS / 1000) * this.fineRate);
  }

  /** True until the Mic is shown not to carry the song, and again once heard carrying it. */
  get bleedingSong() {
    return this.bleeding;
  }

  /**
   * The copy this Mic is carrying, for a canceller: its lag in input-rate
   * samples and its gain against the song as delivered. Null unless the Mic
   * has been heard carrying one (`bleedingSong` after a copy, not merely unproven).
   */
  get copy() {
    if (!this.bleeding || this.pathLag === null || this.pathCopyGain === null || this.cleanBlocksNeeded !== CLEAN_BLOCKS_AFTER_BLEED) return null;
    return { lagSamples: this.pathLag * FINE_DECIMATION, copyGain: this.pathCopyGain };
  }

  /**
   * One sample of voice and of the song as delivered, aligned as the mix sums
   * them, with the song's gain in the mix. Returns true when a block ended.
   */
  push(voice: number, song: number, songGain: number) {
    this.voiceAccumulator += voice;
    this.songAccumulator += song;
    this.phase += 1;
    if (this.phase < FINE_DECIMATION) return false;
    const v = this.voiceAccumulator / FINE_DECIMATION;
    const s = this.songAccumulator / FINE_DECIMATION;
    this.voiceAccumulator = 0;
    this.songAccumulator = 0;
    this.phase = 0;
    const fineIndex = this.fineCount & (FINE_RING - 1);
    this.fineVoice[fineIndex] = v;
    this.fineSong[fineIndex] = s;
    this.fineCount += 1;
    this.songGainSum += songGain;
    this.songGainSamples += 1;

    this.coarseVoiceAccumulator += v;
    this.coarseSongAccumulator += s;
    this.coarsePhase += 1;
    if (this.coarsePhase < COARSE_DECIMATION) return false;
    const cv = this.coarseVoiceAccumulator / COARSE_DECIMATION;
    const cs = this.coarseSongAccumulator / COARSE_DECIMATION;
    this.coarseVoiceAccumulator = 0;
    this.coarseSongAccumulator = 0;
    this.coarsePhase = 0;
    const c = this.coarseCount;
    this.coarseVoice[c & (COARSE_RING - 1)] = cv;
    this.coarseSong[c & (COARSE_RING - 1)] = cs;
    this.coarseCount += 1;

    // sums[k] pairs the voice `coarseVoiceDelay` back with the song k back:
    // the copy's lag is k - coarseVoiceDelay.
    const delayed = c >= this.coarseVoiceDelay ? this.coarseVoice[(c - this.coarseVoiceDelay) & (COARSE_RING - 1)] : 0;
    if (delayed !== 0) {
      const sums = this.coarseSums;
      for (let k = 0; k < this.coarseLags; k += 1) sums[k] += delayed * this.coarseSong[(c - k) & (COARSE_RING - 1)];
    }
    this.blockFill += 1;
    if (this.blockFill < this.coarseBlock) return false;
    this.endBlock(c);
    return true;
  }

  private endBlock(lastCoarse: number) {
    let best = 0;
    let bestK = 0;
    for (let k = 0; k < this.coarseLags; k += 1) {
      if (Math.abs(this.coarseSums[k]) > best) {
        best = Math.abs(this.coarseSums[k]);
        bestK = k;
      }
    }
    const songGain = this.songGainSamples > 0 ? this.songGainSum / this.songGainSamples : 0;
    // The voice samples the search just covered, at 8 kHz.
    const voiceEnd = (lastCoarse - this.coarseVoiceDelay) * COARSE_DECIMATION + COARSE_DECIMATION - 1;
    // The first block of a capture starts before its first sample by the search's delay.
    const voiceStart = Math.max(0, voiceEnd - this.coarseBlock * COARSE_DECIMATION + 1);
    const candidate = (bestK - this.coarseVoiceDelay) * COARSE_DECIMATION;
    const fine = voiceEnd > voiceStart && best > 0 ? this.measure(voiceStart, voiceEnd, candidate) : null;
    const n = voiceEnd - voiceStart + 1;
    const present = fine !== null
      && fine.voiceEnergy / n > PRESENT_MEAN_SQUARE && fine.songEnergy / n > PRESENT_MEAN_SQUARE && songGain > 0;
    if (fine && present) {
      const previousLag = this.lastLag;
      this.lastLag = fine.lag;
      this.lastRelativeDb = 20 * Math.log10(Math.max(fine.copyGain / songGain, 1e-6));
      const samePath = previousLag !== null
        && Math.abs(fine.lag - previousLag) <= (SAME_PATH_LAG_MS / 1000) * this.fineRate;
      // Over the level at a steady lag is a copy; under the level is clean.
      // Over it at a wandering lag is either a copy on a shifting path or an
      // unrelated loud voice: that block changes nothing.
      if (this.lastRelativeDb <= BLEED_RELATIVE_DB) {
        this.cleanBlocks += 1;
        if (this.cleanBlocks >= this.cleanBlocksNeeded) this.bleeding = false;
      } else if (samePath) {
        this.bleeding = true;
        this.cleanBlocks = 0;
        this.cleanBlocksNeeded = CLEAN_BLOCKS_AFTER_BLEED;
        this.pathLag = fine.lag;
        this.pathCopyGain = fine.copyGain;
      }
    }
    this.coarseSums.fill(0);
    this.songGainSum = 0;
    this.songGainSamples = 0;
    this.blockFill = 0;
  }

  /** The copy at 8 kHz over `voiceStart..voiceEnd`, at the lags around `candidate`. */
  private measure(voiceStart: number, voiceEnd: number, candidate: number) {
    const mask = FINE_RING - 1;
    const from = Math.max(this.minFineLag, candidate - this.fineSpan);
    const to = Math.min(this.maxFineLag, candidate + this.fineSpan);
    let voiceEnergy = 0;
    for (let m = voiceStart; m <= voiceEnd; m += 1) voiceEnergy += this.fineVoice[m & mask] ** 2;
    let best = { lag: from, copyGain: 0, songEnergy: 0, cross: 0 };
    for (let lag = from; lag <= to; lag += 1) {
      let cross = 0;
      let songEnergy = 0;
      for (let m = voiceStart; m <= voiceEnd; m += 1) {
        const song = m - lag >= 0 ? this.fineSong[(m - lag) & mask] : 0;
        cross += this.fineVoice[m & mask] * song;
        songEnergy += song * song;
      }
      if (Math.abs(cross) >= Math.abs(best.cross)) {
        best = { lag, copyGain: songEnergy > 0 ? Math.abs(cross) / songEnergy : 0, songEnergy, cross };
      }
    }
    return { lag: best.lag, copyGain: best.copyGain, voiceEnergy, songEnergy: best.songEnergy };
  }

  /** A new capture may be a new device: forget the verdict. */
  reset() {
    this.fineVoice.fill(0);
    this.fineSong.fill(0);
    this.coarseVoice.fill(0);
    this.coarseSong.fill(0);
    this.coarseSums.fill(0);
    this.fineCount = 0;
    this.coarseCount = 0;
    this.voiceAccumulator = 0;
    this.songAccumulator = 0;
    this.phase = 0;
    this.coarseVoiceAccumulator = 0;
    this.coarseSongAccumulator = 0;
    this.coarsePhase = 0;
    this.blockFill = 0;
    this.songGainSum = 0;
    this.songGainSamples = 0;
    this.cleanBlocks = 0;
    this.cleanBlocksNeeded = FIRST_CLEAN_BLOCKS;
    this.bleeding = true;
    this.lastRelativeDb = null;
    this.lastLag = null;
    this.pathLag = null;
    this.pathCopyGain = null;
  }

  status() {
    return {
      bleeding: this.bleeding,
      copyUnderSongDb: this.lastRelativeDb === null ? null : Math.round(this.lastRelativeDb * 10) / 10,
      copyLagMs: this.lastLag === null ? null : Math.round((this.lastLag / this.fineRate) * 10_000) / 10,
      cleanBlocks: this.cleanBlocks,
    };
  }
}
