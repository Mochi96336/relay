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
 * 36 to 29 ms on one), 7-20 dB under the song in the mix.
 *
 * The room has both signals, so it measures the copy directly: at the lag
 * (0-60 ms, at 8 kHz, per 2 s block) where voice and song correlate most,
 * the regression of voice on song is the copy's gain. What a moving voice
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

const DECIMATION = 6;
const BLOCK_SECONDS = 2;
const MAX_LAG_MS = 60;
/** A copy of the song this far under the song in the mix is too faint to waver it. */
export const BLEED_RELATIVE_DB = -24;
/** A new capture: 6 s of the song not in the voice. */
const FIRST_CLEAN_BLOCKS = 3;
/** After the song was heard in it: 40 s. */
const CLEAN_BLOCKS_AFTER_BLEED = 20;
/**
 * A copy is a path, so it sits at the same lag block after block (one drifted
 * 0.15 ms per block with the clocks). The largest lag between unrelated
 * signals lands anywhere in 0-60 ms, and a loud voice over a quiet song lifts
 * it past the level alone. Music's own correlation spreads a real copy over
 * many lags, so a peak standing out of the rest is no test.
 */
const SAME_PATH_LAG_MS = 1;
/** Under this mean square a block has no song (or no voice) to judge from. */
const PRESENT_MEAN_SQUARE = 1e-7;

export class VoiceBleedDetector {
  private readonly decimatedRate: number;
  private readonly blockLength: number;
  private readonly lags: number;
  private readonly songHistory: Float64Array;
  private readonly crossSums: Float64Array;
  private historyIndex = 0;
  private voiceAccumulator = 0;
  private songAccumulator = 0;
  private phase = 0;
  private blockFill = 0;
  private voiceEnergy = 0;
  private songEnergy = 0;
  private songGainSum = 0;
  private lastLag: number | null = null;
  private cleanBlocks = 0;
  private cleanBlocksNeeded = FIRST_CLEAN_BLOCKS;
  /** Not yet shown clean: a voice stage waits for the proof. */
  private bleeding = true;
  private lastRelativeDb: number | null = null;

  constructor(sampleRate: number) {
    this.decimatedRate = sampleRate / DECIMATION;
    this.blockLength = Math.round(BLOCK_SECONDS * this.decimatedRate);
    this.lags = Math.round((MAX_LAG_MS / 1000) * this.decimatedRate) + 1;
    this.songHistory = new Float64Array(this.lags);
    this.crossSums = new Float64Array(this.lags);
  }

  /** True until the Mic is shown not to carry the song, and again once heard carrying it. */
  get bleedingSong() {
    return this.bleeding;
  }

  /**
   * One sample of voice and of the song as delivered, aligned as the mix sums
   * them, with the song's gain in the mix. Returns true when a block ended.
   */
  push(voice: number, song: number, songGain: number) {
    this.voiceAccumulator += voice;
    this.songAccumulator += song;
    this.phase += 1;
    if (this.phase < DECIMATION) return false;
    const v = this.voiceAccumulator / DECIMATION;
    const s = this.songAccumulator / DECIMATION;
    this.voiceAccumulator = 0;
    this.songAccumulator = 0;
    this.phase = 0;

    this.historyIndex = (this.historyIndex + 1) % this.lags;
    this.songHistory[this.historyIndex] = s;
    for (let lag = 0; lag < this.lags; lag += 1) {
      let index = this.historyIndex - lag;
      if (index < 0) index += this.lags;
      this.crossSums[lag] += v * this.songHistory[index];
    }
    this.voiceEnergy += v * v;
    this.songEnergy += s * s;
    this.songGainSum += songGain;
    this.blockFill += 1;
    if (this.blockFill < this.blockLength) return false;
    this.endBlock();
    return true;
  }

  private endBlock() {
    const n = this.blockFill;
    const songGain = this.songGainSum / n;
    const present = this.voiceEnergy / n > PRESENT_MEAN_SQUARE && this.songEnergy / n > PRESENT_MEAN_SQUARE && songGain > 0;
    if (present) {
      let peak = 0;
      let peakLag = 0;
      for (let lag = 0; lag < this.lags; lag += 1) {
        if (Math.abs(this.crossSums[lag]) > peak) {
          peak = Math.abs(this.crossSums[lag]);
          peakLag = lag;
        }
      }
      const previousLag = this.lastLag;
      this.lastLag = peakLag;
      const copyGain = peak / this.songEnergy;
      this.lastRelativeDb = 20 * Math.log10(Math.max(copyGain / songGain, 1e-6));
      const samePath = previousLag !== null
        && Math.abs(peakLag - previousLag) <= (SAME_PATH_LAG_MS / 1000) * this.decimatedRate;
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
      }
    }
    this.crossSums.fill(0);
    this.voiceEnergy = 0;
    this.songEnergy = 0;
    this.songGainSum = 0;
    this.blockFill = 0;
  }

  /** A new capture may be a new device: forget the verdict. */
  reset() {
    this.songHistory.fill(0);
    this.crossSums.fill(0);
    this.historyIndex = 0;
    this.voiceAccumulator = 0;
    this.songAccumulator = 0;
    this.phase = 0;
    this.blockFill = 0;
    this.voiceEnergy = 0;
    this.songEnergy = 0;
    this.songGainSum = 0;
    this.cleanBlocks = 0;
    this.cleanBlocksNeeded = FIRST_CLEAN_BLOCKS;
    this.bleeding = true;
    this.lastRelativeDb = null;
    this.lastLag = null;
  }

  status() {
    return {
      bleeding: this.bleeding,
      copyUnderSongDb: this.lastRelativeDb === null ? null : Math.round(this.lastRelativeDb * 10) / 10,
      copyLagMs: this.lastLag === null ? null : Math.round((this.lastLag / this.decimatedRate) * 10_000) / 10,
      cleanBlocks: this.cleanBlocks,
    };
  }
}
