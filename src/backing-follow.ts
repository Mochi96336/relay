/**
 * The song's gain follows the singer's voice.
 *
 * A fixed song gain leaves the balance to whoever holds the Mic, and they
 * cannot hear it: their room monitor is muted. Measured on 2026-11-28/29, one
 * singer sat 20 dB under the song, another 12 dB over it into the limiter,
 * and songs themselves arrive up to 6 dB apart after YouTube's normalization.
 * This holds the voice a target above the song instead, whoever sings
 * whatever song.
 *
 * - At a song change the gain starts from a prediction: the song's loudness
 *   (YouTube's own measurement, see youtube-loudness.ts) against the voice
 *   this Mic was last heard singing at. Either missing, it starts from the
 *   song alone, or holds.
 * - While the voice sings over the song, the gain moves at most
 *   `rateDbPerSecond` toward the voice `targetDb` above the song.
 * - While the voice is not singing (a breath, an instrumental, a silent Mic)
 *   the gain holds, so the song does not swell in every gap.
 *
 * Singing is judged against the voice's own floor rather than a fixed level:
 * a quiet Mic's soft singing sat a few dB over its floor and 5 dB under any
 * fixed threshold that a loud Mic's floor would clear.
 *
 * Inputs are BS.1770 loudness of the voice after gain and limiter and of the
 * song as delivered, both before the Relay's song gain and summing headroom,
 * so the gain this sets never feeds back into what it measures.
 */

export type BackingFollowOptions = {
  /** Voice minus song, dB, the gain steers to while the voice sings. */
  targetDb: number;
  maxCutDb: number;
  maxBoostDb: number;
  rateDbPerSecond: number;
  /** The Relay's fixed song gain under a voice, dB (20·log10 of LIVE_BACKING_GAIN). */
  baseSongGainDb: number;
};

/** Where a song with no voice to measure against starts: where today's room put a song YouTube had normalized. */
export const REFERENCE_SONG_LUFS = -18;
/** Short-term loudness covers 3 s: a song change leaves the old song in it that long. */
const SETTLE_MS = 3_000;
/** A voice this far over its own floor is singing. */
const SINGING_OVER_FLOOR_DB = 10;
/** Nothing this quiet is singing, whatever the floor. */
const SINGING_MIN_LUFS = -60;
/** The floor follows quiet moments down at once and creeps up this fast through continuous sound. */
const FLOOR_RISE_DB_PER_SECOND = 0.5;
/** Below this the song is a gap or a fade, not something to balance against. */
const SONG_PRESENT_LUFS = -60;

export type BackingFollowObservation = {
  elapsedMs: number;
  voiceMomentaryLufs: number | null;
  voiceShortTermLufs: number | null;
  songShortTermLufs: number | null;
  /** A live Mic over a playing song from the room: the only time a balance means anything. */
  active: boolean;
};

export type BackingFollowStatus = {
  gainDb: number;
  singing: boolean;
  floorLufs: number | null;
  settling: boolean;
  /** Voice minus song as the room hears it now, dB; null while either is missing. */
  balanceDb: number | null;
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const finite = (value: number | null): value is number => value !== null && Number.isFinite(value);

/**
 * Whether a voice is singing, from its momentary loudness against its own
 * floor. The floor follows quiet moments down at once and creeps up through
 * continuous sound.
 */
export class SingingGate {
  private floorLufs: number | null = null;
  private singingNow = false;

  get singing() {
    return this.singingNow;
  }

  get floor() {
    return this.floorLufs;
  }

  update(momentaryLufs: number | null, elapsedMs: number) {
    if (!finite(momentaryLufs)) {
      this.singingNow = false;
      return false;
    }
    if (this.floorLufs === null || momentaryLufs < this.floorLufs) this.floorLufs = momentaryLufs;
    else this.floorLufs += (FLOOR_RISE_DB_PER_SECOND * elapsedMs) / 1000;
    this.singingNow = momentaryLufs > Math.max(this.floorLufs + SINGING_OVER_FLOOR_DB, SINGING_MIN_LUFS);
    return this.singingNow;
  }

  reset() {
    this.floorLufs = null;
    this.singingNow = false;
  }
}

export class BackingFollow {
  private gain = 0;
  private readonly gate = new SingingGate();
  private settleMs = 0;
  private balance: number | null = null;
  /** Singing voice loudness accumulated for the current owner, as mean square, for its memory. */
  private singingEnergy = 0;
  private singingMs = 0;

  constructor(private readonly options: BackingFollowOptions) {}

  get gainDb() {
    return this.gain;
  }

  status(): BackingFollowStatus {
    return {
      gainDb: Math.round(this.gain * 10) / 10,
      singing: this.gate.singing,
      floorLufs: this.gate.floor === null ? null : Math.round(this.gate.floor * 10) / 10,
      settling: this.settleMs > 0,
      balanceDb: this.balance === null ? null : Math.round(this.balance * 10) / 10,
    };
  }

  /**
   * Where a new song starts. `songLufs` is its predicted loudness as
   * delivered; `voiceLufs` the singing loudness this Mic is expected at.
   * Returns the start gain, or null when there was nothing to predict from.
   */
  songChanged(songLufs: number | null, voiceLufs: number | null) {
    this.settleMs = SETTLE_MS;
    return this.predict(songLufs, voiceLufs);
  }

  /** A prediction that arrived after the song started; taken only while the gain has not yet heard the voice. */
  predictionArrived(songLufs: number | null, voiceLufs: number | null) {
    if (this.settleMs <= 0 && this.singingMs > 0) return null;
    return this.predict(songLufs, voiceLufs);
  }

  /** A new singer: forget the last one's floor and singing, keep the song. */
  ownerChanged(songLufs: number | null, voiceLufs: number | null) {
    this.gate.reset();
    this.singingEnergy = 0;
    this.singingMs = 0;
    return this.predict(songLufs, voiceLufs);
  }

  /** The voice this owner has sung at so far, LUFS, for a memory that outlives the Mic. */
  singingVoiceLufs() {
    if (this.singingMs <= 0) return null;
    return -0.691 + 10 * Math.log10(this.singingEnergy / this.singingMs);
  }

  observe(sample: BackingFollowObservation) {
    const { elapsedMs } = sample;
    if (this.settleMs > 0) this.settleMs = Math.max(0, this.settleMs - elapsedMs);
    this.gate.update(sample.voiceMomentaryLufs, elapsedMs);

    const voice = sample.voiceShortTermLufs;
    const song = sample.songShortTermLufs;
    const songPresent = finite(song) && song > SONG_PRESENT_LUFS;
    this.balance = sample.active && finite(voice) && songPresent
      ? voice - (song + this.options.baseSongGainDb + this.gain)
      : null;
    if (!sample.active || !this.gate.singing || !songPresent || !finite(voice) || this.settleMs > 0) return this.gain;

    if (finite(sample.voiceMomentaryLufs)) {
      this.singingEnergy += 10 ** ((sample.voiceMomentaryLufs + 0.691) / 10) * elapsedMs;
      this.singingMs += elapsedMs;
    }
    const wanted = this.bounded(voice - this.options.targetDb - song - this.options.baseSongGainDb);
    const step = (this.options.rateDbPerSecond * elapsedMs) / 1000;
    this.gain += clamp(wanted - this.gain, -step, step);
    return this.gain;
  }

  private predict(songLufs: number | null, voiceLufs: number | null) {
    if (!finite(songLufs)) return null;
    const songInMix = songLufs + this.options.baseSongGainDb;
    this.gain = this.bounded(finite(voiceLufs)
      ? voiceLufs - this.options.targetDb - songInMix
      : REFERENCE_SONG_LUFS - songLufs);
    return this.gain;
  }

  private bounded(gainDb: number) {
    return clamp(gainDb, -this.options.maxCutDb, this.options.maxBoostDb);
  }
}
