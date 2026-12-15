export type SongSampleAnchor = {
  videoId: string; generation: number; sampleRate: number; sampleIndex: number;
  mediaSeconds: number; playbackRate: number; state: number; uncertaintyMs: number;
};
type Observation = SongSampleAnchor & { receivedAt: number; agreements: number };

export type FallbackRejection = 'no-mic-anchor' | 'no-backing-anchor' | 'mic-unsettled' | 'backing-unsettled'
  | 'other-song' | 'rate-mismatch' | 'mic-stale' | 'backing-stale' | 'awaiting-audio' | 'unmapped' | 'out-of-range';

/**
 * Session position of an anchor's capture sample; `'ahead'` while its PCM has
 * not arrived, null when it cannot be placed at all.
 */
export type SongSampleMap = (side: 'mic' | 'backing', anchor: SongSampleAnchor) => number | 'ahead' | null;

/** Approximate player-to-capture evidence, never acoustic calibration authority. */
export class SampleSongFallback {
  private mic: Observation | null = null;
  private backing: Observation | null = null;
  private calculation: Record<string, unknown> | null = null;
  diagnostics(now: number) {
    return {
      mic: this.mic ? { ...this.mic, ageMs: now - this.mic.receivedAt } : null,
      backing: this.backing ? { ...this.backing, ageMs: now - this.backing.receivedAt } : null,
      calculation: this.calculation,
    };
  }
  observe(side: 'mic' | 'backing', value: SongSampleAnchor, now: number) {
    const previous = this[side];
    if (!/^[\w-]{11}$/.test(value.videoId) || value.state !== 1
      || !Number.isSafeInteger(value.generation) || value.generation < 0
      || !Number.isFinite(value.sampleRate) || value.sampleRate < 8000
      || !Number.isFinite(value.sampleIndex) || value.sampleIndex < 0
      || !Number.isFinite(value.mediaSeconds) || value.mediaSeconds < 0
      || !Number.isFinite(value.playbackRate) || value.playbackRate < .25 || value.playbackRate > 4
      || !Number.isFinite(value.uncertaintyMs) || value.uncertaintyMs < 0 || value.uncertaintyMs > 100) {
      this[side] = null; return false;
    }
    const same = previous && previous.videoId === value.videoId
      && previous.generation === value.generation && previous.sampleRate === value.sampleRate
      && previous.playbackRate === value.playbackRate && now - previous.receivedAt < 1500;
    const span = same ? (value.sampleIndex - previous.sampleIndex) / value.sampleRate : 0;
    const consistent = same && span > 0 && span <= 1.5
      && Math.abs((value.mediaSeconds - previous.mediaSeconds) / value.playbackRate - span) <= .075;
    this[side] = { ...value, receivedAt: now, agreements: consistent ? previous.agreements + 1 : 1 };
    return true;
  }
  /**
   * Why the last estimate gave no candidate; null when it gave one.
   * `awaiting-audio` is not a lapse: an anchor is fresh but its audio has not
   * landed. The caller keeps what it had, and the anchor still goes stale.
   */
  rejection: FallbackRejection | null = null;
  estimate(now: number, videoId: string, map: SongSampleMap, rate: number) {
    const previousCalculation = this.calculation;
    this.calculation = null;
    const mic = this.mic, backing = this.backing;
    this.rejection = !mic ? 'no-mic-anchor' : !backing ? 'no-backing-anchor'
      : mic.agreements < 3 ? 'mic-unsettled' : backing.agreements < 3 ? 'backing-unsettled'
      : mic.videoId !== videoId || backing.videoId !== videoId ? 'other-song'
      : mic.playbackRate !== backing.playbackRate ? 'rate-mismatch'
      : now - mic.receivedAt > 1000 ? 'mic-stale' : now - backing.receivedAt > 1000 ? 'backing-stale' : null;
    if (this.rejection || !mic || !backing) return null;
    const m = map('mic', mic), b = map('backing', backing);
    if (m === null || b === null) { this.rejection = 'unmapped'; return null; }
    if (m === 'ahead' || b === 'ahead') {
      this.rejection = 'awaiting-audio';
      this.calculation = previousCalculation;
      return null;
    }
    const advanceMs = (m - b) * 1000 / rate
      + (backing.mediaSeconds - mic.mediaSeconds) * 1000 / mic.playbackRate;
    this.calculation = { observedAtMs: now, mic: { ...mic }, backing: { ...backing },
      sessionSampleRate: rate, micSessionSample: m, backingSessionSample: b,
      sampleDifferenceMs: (m - b) * 1000 / rate,
      songDifferenceMs: (backing.mediaSeconds - mic.mediaSeconds) * 1000 / mic.playbackRate,
      advanceMs, accepted: Number.isFinite(advanceMs) && Math.abs(advanceMs) <= 2000 };
    if (Number.isFinite(advanceMs) && Math.abs(advanceMs) <= 2000) return advanceMs;
    this.rejection = 'out-of-range'; return null;
  }
  clear(side?: 'mic' | 'backing') {
    this.calculation = null;
    this.rejection = null;
    if (side) this[side] = null;
    else { this.mic = null; this.backing = null; }
  }
}

export type FallbackTargetEntry = {
  /** `held` keeps the last sample/song placement; `unplaced` has had none for this song yet. */
  source: 'sample-song' | 'held' | 'unplaced';
  /** Why sample/song gave no candidate. */
  reason: string | null;
  targetMs: number;
};

/**
 * When an uncalibrated singer's fallback target is worth a journal line: its
 * source or the reason for it changed, or it moved this far since the last line.
 * The target is refreshed on every backing packet, so lines for movement alone
 * are at most one per interval.
 *
 * Within a steady song the target alternates between two values 20-25 ms
 * apart. At a 20 ms step that wrote a line every second or two for whole
 * songs: 375 of the 553 lines on 2026-11-14. The applied compensation does
 * not follow the alternation, and the drifts worth seeing that evening were
 * 50-110 ms, so the step is 30 ms: 46 move lines, every drift still shown.
 */
export class FallbackTargetJournal {
  private last: (FallbackTargetEntry & { atMs: number }) | null = null;
  constructor(private readonly moveMs = 30, private readonly intervalMs = 1000) {}
  note(entry: FallbackTargetEntry, nowMs: number): 'start' | 'source' | 'move' | null {
    const last = this.last;
    const change = !last ? 'start'
      : last.source !== entry.source || last.reason !== entry.reason ? 'source'
      : Math.abs(entry.targetMs - last.targetMs) >= this.moveMs && nowMs - last.atMs >= this.intervalMs ? 'move'
      : null;
    if (change) this.last = { ...entry, atMs: nowMs };
    return change;
  }
  reset() { this.last = null; }
}

/** What one sample/song refresh does to an uncalibrated singer's voice. */
export type FallbackPlacementDecision =
  | { kind: 'place'; ms: number }
  | { kind: 'walk'; ms: number }
  /** A placement not heard yet still stands: let it land. */
  | { kind: 'keep' }
  | { kind: 'hold' };

/**
 * Turns sample/song candidates into placements. The first candidate for a
 * song is placed at once (the mixer jumps at a quiet moment). Later ones within
 * the walk limit are walked to. One further away is placed only once every
 * candidate for `confirmMs`, without a lapse, has agreed with it to within the
 * walk limit; until then the voice holds. No candidate holds where it is.
 *
 * A placement can wait three seconds for a quiet moment, and holding withdraws
 * it. While it waits, a candidate at least twice as close to it as to where the
 * voice is still heard asks for the same move, give or take, so the placement
 * is kept; what is left is corrected once it has landed. In the month to
 * 2026-12-12, 20 of 98 placements at the start of a song were withdrawn and
 * asked for again, over differences as small as 24 ms in a 270 ms move, and
 * took a median 6.6 s to be heard; the others took 1.2 s.
 */
export class FallbackPlacement {
  private placedVideoId: string | null = null;
  private far: { ms: number; sinceMs: number } | null = null;
  constructor(private readonly walkLimitMs: number, private readonly confirmMs = 1000) {}

  /** Whether sample/song has placed this singer's voice since the last reset. */
  get placed() {
    return this.placedVideoId !== null;
  }

  /** `currentMs` is what is asked of the mixer, `heardMs` what it last played. */
  decide(candidateMs: number | null, currentMs: number, videoId: string, nowMs: number,
    heardMs = currentMs): FallbackPlacementDecision {
    if (candidateMs === null) {
      this.far = null;
      return { kind: 'hold' };
    }
    if (this.placedVideoId !== videoId) {
      this.placedVideoId = videoId;
      this.far = null;
      return { kind: 'place', ms: candidateMs };
    }
    if (Math.abs(candidateMs - currentMs) <= this.walkLimitMs) {
      this.far = null;
      return { kind: 'walk', ms: candidateMs };
    }
    if (Math.abs(candidateMs - currentMs) * 2 <= Math.abs(candidateMs - heardMs)) {
      this.far = null;
      return { kind: 'keep' };
    }
    if (!this.far || Math.abs(candidateMs - this.far.ms) > this.walkLimitMs) {
      this.far = { ms: candidateMs, sinceMs: nowMs };
      return { kind: 'hold' };
    }
    if (nowMs - this.far.sinceMs < this.confirmMs) return { kind: 'hold' };
    this.far = null;
    return { kind: 'place', ms: candidateMs };
  }

  reset() {
    this.placedVideoId = null;
    this.far = null;
  }
}
