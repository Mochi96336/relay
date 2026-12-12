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
/**
 * A voice heard for the first time has no floor yet. Taking its first block
 * as the floor missed a singer who started at once: 2 s of steady -25 LUFS
 * read as not singing. So the floor starts this far under the first block
 * (or at the floor this Mic was last heard with) and, until something reads
 * as not singing, rises faster: steady room noise reads as singing for about
 * 2 s, and a singer who starts at once is heard for the same 2 s, by which
 * time a breath has usually set the real floor.
 */
const PROVISIONAL_FLOOR_UNDER_FIRST_DB = 12;
const PROVISIONAL_FLOOR_RISE_DB_PER_SECOND = 1;
/**
 * The floor alone loses a singer who leaves no quiet moment. On 2026-12-12 one
 * sang over their own tablet's speaker, about 6 dB between the two: the floor
 * crept to within 10 dB of the voice, 66-86% of loud singing read as not
 * singing, and the song's gain and the room's level held still for up to
 * 2 min 40 s. So a level this voice has proven as singing (over a confirmed
 * floor) is remembered, and staying within this of it is still singing.
 */
const SUSTAINED_UNDER_PROVEN_DB = 6;
/** Under this a steady sound is more likely the room than a voice, and only the floor decides. */
const SUSTAINED_MIN_LUFS = -35;
/**
 * The proven level follows a louder voice up, and a quieter one down, this
 * fast, and only while the voice sings: it must not sink through an
 * instrumental until the speaker's own sound counts as the voice.
 */
const PROVEN_RISE_DB_PER_SECOND = 3;
const PROVEN_FALL_DB_PER_SECOND = 0.1;
/** Below this the song is a gap or a fade, not something to balance against. */
const SONG_PRESENT_LUFS = -60;

export type BackingFollowObservation = {
  elapsedMs: number;
  voiceMomentaryLufs: number | null;
  voiceShortTermLufs: number | null;
  /**
   * The owner's own Mic, before a second singer joins it: what this owner's
   * memory learns from. Omitted, the voice above. The room's balance follows
   * both singers; a memory of one must not learn the other.
   */
  ownVoiceMomentaryLufs?: number | null;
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
 * continuous sound. Once a level has proven to be singing, a voice that stays
 * near it is singing however long it goes without a quiet moment.
 */
export class SingingGate {
  private floorLufs: number | null = null;
  private hintLufs: number | null = null;
  /** No quiet moment has confirmed the floor yet. */
  private provisional = false;
  private singingNow = false;
  /** About how loud this voice sings, from moments that stood over a confirmed floor. */
  private provenLufs: number | null = null;

  get singing() {
    return this.singingNow;
  }

  get floor() {
    return this.floorLufs;
  }

  /** A quiet or not-singing moment has set the floor: no longer a guess from the first block. */
  get floorConfirmed() {
    return this.floorLufs !== null && !this.provisional;
  }

  update(momentaryLufs: number | null, elapsedMs: number) {
    if (!finite(momentaryLufs)) {
      this.singingNow = false;
      return false;
    }
    if (this.floorLufs === null) {
      this.floorLufs = finite(this.hintLufs) ? this.hintLufs : momentaryLufs - PROVISIONAL_FLOOR_UNDER_FIRST_DB;
      this.provisional = true;
    }
    if (momentaryLufs < this.floorLufs) {
      this.floorLufs = momentaryLufs;
      this.provisional = false;
    } else {
      const rise = this.provisional ? PROVISIONAL_FLOOR_RISE_DB_PER_SECOND : FLOOR_RISE_DB_PER_SECOND;
      this.floorLufs += (rise * elapsedMs) / 1000;
    }
    const overFloor = momentaryLufs > Math.max(this.floorLufs + SINGING_OVER_FLOOR_DB, SINGING_MIN_LUFS);
    // Something heard as not singing means the floor has caught up with what
    // this Mic sounds like quiet: the guess is over.
    if (!overFloor) this.provisional = false;
    this.singingNow = overFloor || this.sustained(momentaryLufs);
    this.learnProven(momentaryLufs, elapsedMs);
    return this.singingNow;
  }

  private sustained(momentaryLufs: number) {
    return this.provenLufs !== null
      && momentaryLufs > Math.max(this.provenLufs - SUSTAINED_UNDER_PROVEN_DB, SUSTAINED_MIN_LUFS);
  }

  private learnProven(momentaryLufs: number, elapsedMs: number) {
    if (!this.singingNow || this.provisional) return;
    this.provenLufs = this.provenLufs === null
      ? momentaryLufs
      : this.provenLufs + clamp(
        momentaryLufs - this.provenLufs,
        (-PROVEN_FALL_DB_PER_SECOND * elapsedMs) / 1000,
        (PROVEN_RISE_DB_PER_SECOND * elapsedMs) / 1000,
      );
  }

  /** A new voice. `floorHintLufs` is the floor this Mic was last heard with, if any. */
  reset(floorHintLufs: number | null = null) {
    this.floorLufs = null;
    this.hintLufs = floorHintLufs;
    this.provisional = false;
    this.singingNow = false;
    this.provenLufs = null;
  }

  /** The Mic's gain moved by `db`: its floor and singing level move with it. */
  shift(db: number) {
    if (this.floorLufs !== null) this.floorLufs += db;
    if (this.hintLufs !== null) this.hintLufs += db;
    if (this.provenLufs !== null) this.provenLufs += db;
  }
}

export class BackingFollow {
  private gain = 0;
  private readonly gate = new SingingGate();
  /** The owner's own Mic, for its memory. */
  private readonly ownGate = new SingingGate();
  private settleMs = 0;
  private balance: number | null = null;
  /** The owner's own singing loudness since the owner (or its gain) changed, as mean square, for its memory. */
  private singingEnergy = 0;
  private singingMs = 0;
  /** How long the gain has followed a voice during this song: a late prediction must not undo that. */
  private songFollowedMs = 0;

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
    this.songFollowedMs = 0;
    return this.predict(songLufs, voiceLufs);
  }

  /**
   * A prediction that arrived after the song started; taken only while the
   * gain has not yet followed a voice in this song. Whether this owner sang
   * an earlier song does not count: that left the gain where that song needed it.
   */
  predictionArrived(songLufs: number | null, voiceLufs: number | null) {
    if (this.songFollowedMs > 0) return null;
    return this.predict(songLufs, voiceLufs);
  }

  /**
   * A new singer: forget the last one's floor and singing, keep the song.
   * `floorHintLufs` is the floor this Mic was last heard with.
   */
  ownerChanged(songLufs: number | null, voiceLufs: number | null, floorHintLufs: number | null = null) {
    this.gate.reset(floorHintLufs);
    this.ownGate.reset(floorHintLufs);
    this.singingEnergy = 0;
    this.singingMs = 0;
    this.songFollowedMs = 0;
    return this.predict(songLufs, voiceLufs);
  }

  /**
   * The owner's Mic gain moved by `db`. What was learned so far belongs to the
   * old gain (the caller keeps it first); learning starts over at the new one.
   */
  micGainChanged(db: number) {
    this.singingEnergy = 0;
    this.singingMs = 0;
    this.gate.shift(db);
    this.ownGate.shift(db);
  }

  /** The owner's own floor, LUFS, for its memory; null before it was heard. */
  ownFloorLufs() {
    return this.ownGate.floor;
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
    const own = sample.ownVoiceMomentaryLufs === undefined ? sample.voiceMomentaryLufs : sample.ownVoiceMomentaryLufs;
    this.ownGate.update(own, elapsedMs);

    const voice = sample.voiceShortTermLufs;
    const song = sample.songShortTermLufs;
    const songPresent = finite(song) && song > SONG_PRESENT_LUFS;
    this.balance = sample.active && finite(voice) && songPresent
      ? voice - (song + this.options.baseSongGainDb + this.gain)
      : null;
    // Only once a quiet moment has confirmed the floor: steady noise in the
    // first seconds reads as singing, and must not become this voice's memory.
    if (sample.active && songPresent && this.ownGate.singing && this.ownGate.floorConfirmed && finite(own)) {
      this.singingEnergy += 10 ** ((own + 0.691) / 10) * elapsedMs;
      this.singingMs += elapsedMs;
    }
    if (!sample.active || !this.gate.singing || !songPresent || !finite(voice) || this.settleMs > 0) return this.gain;

    this.songFollowedMs += elapsedMs;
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
