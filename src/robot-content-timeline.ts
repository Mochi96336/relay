import { mediaToWallMs } from './boot-calibration.js';
import type { CalibrationContext } from './calibration-session.js';

function sameContext(left: CalibrationContext, right: CalibrationContext) {
  return left.sessionGeneration === right.sessionGeneration
    && left.micGeneration === right.micGeneration
    && left.backingGeneration === right.backingGeneration
    && (left.micSourceRate ?? null) === (right.micSourceRate ?? null)
    && (left.backingSourceRate ?? null) === (right.backingSourceRate ?? null)
    && left.sourceGeneration === right.sourceGeneration;
}

/**
 * Keeps Robot content-correlation evidence in one stable media-time frame.
 *
 * Relay capture sample positions keep advancing across `player.seekTo()`,
 * while the YouTube content position does not. The Robot's player delta is
 * therefore part of the mapping from backing capture samples to song time,
 * not a permanent acoustic path property.
 *
 * Player deltas are *media* time - the Robot subtracts two `currentTime`
 * readings - while capture sample positions advance in wall time. The room's
 * playback rate is the conversion between them, so a mapping is only meaningful
 * alongside the rate it was built at. The rate is bound with the context for
 * that reason: a rate change is a mapping discontinuity, and the server revokes
 * on one rather than silently reinterpreting old deltas at a new rate.
 *
 * The first authoritative player delta in a CalibrationContext becomes the
 * reference frame, and later ones move the mapping within it. A seek is no such
 * move: music from before it may still be on its way through Browser ->
 * PipeWire -> parec, so the server revokes the whole mapping.
 */
export class RobotContentTimelineMapper {
  private readonly sampleRate: number;
  private readonly freshForMs: number;
  private contextValue: CalibrationContext | null = null;
  private referenceDeltaMsValue: number | null = null;
  private deltaMsValue: number | null = null;
  private lastMappedAtMs = Number.NEGATIVE_INFINITY;
  /** The rate the bound mapping's media/wall conversion assumes. */
  private playbackRateValue = 1;

  constructor(options: { sampleRate: number; freshForMs: number }) {
    if (!Number.isFinite(options.sampleRate) || options.sampleRate <= 0) {
      throw new Error('sampleRate must be positive.');
    }
    if (!Number.isFinite(options.freshForMs) || options.freshForMs <= 0) {
      throw new Error('freshForMs must be positive.');
    }
    this.sampleRate = options.sampleRate;
    this.freshForMs = options.freshForMs;
  }

  reset() {
    this.contextValue = null;
    this.referenceDeltaMsValue = null;
    this.deltaMsValue = null;
    this.lastMappedAtMs = Number.NEGATIVE_INFINITY;
    this.playbackRateValue = 1;
  }

  /** Records the smoothed live Robot error: player media time - room target. */
  notePlayerOffset(
    deltaMs: number,
    context: CalibrationContext,
    nowMs: number,
    playbackRate = 1,
  ) {
    if (!Number.isFinite(deltaMs) || !Number.isFinite(nowMs)) return false;
    this.bindContext(context);
    if (this.referenceDeltaMsValue === null) {
      // The reference frame and the rate that reads it are one fact.
      this.bindPlaybackRate(playbackRate);
      this.referenceDeltaMsValue = deltaMs;
    }
    this.deltaMsValue = deltaMs;
    this.lastMappedAtMs = nowMs;
    return true;
  }

  isReady(context: CalibrationContext, nowMs: number) {
    return this.contextValue !== null
      && this.referenceDeltaMsValue !== null
      && this.deltaMsValue !== null
      && sameContext(this.contextValue, context)
      && Number.isFinite(nowMs)
      && nowMs - this.lastMappedAtMs <= this.freshForMs;
  }

  /** Maps Robot backing capture onto the stable reference frame. */
  mapBackingStart(startSample: number, context: CalibrationContext, nowMs: number) {
    if (!Number.isSafeInteger(startSample) || !this.isReady(context, nowMs)) return null;
    const shiftSamples = Math.round(
      (this.mappingShiftWallMs() * this.sampleRate) / 1_000,
    );
    const mapped = startSample + shiftSamples;
    return Number.isSafeInteger(mapped) ? mapped : null;
  }

  /** Converts reference-frame authority to where the Robot's player is now. */
  liveLagMs(referenceLagMs: number, context: CalibrationContext, nowMs: number) {
    if (!Number.isFinite(referenceLagMs) || !this.isReady(context, nowMs)) return null;
    return referenceLagMs + this.mappingShiftWallMs();
  }

  /**
   * How far the Robot's player has moved from the reference frame, in wall time.
   *
   * The deltas are media milliseconds; capture samples and the mixer read head
   * are wall time. Converting here is what keeps a 2x room from being aligned
   * as if its player error were twice the real audio offset.
   */
  private mappingShiftWallMs() {
    return mediaToWallMs(
      this.deltaMsValue! - this.referenceDeltaMsValue!,
      this.playbackRateValue,
    );
  }

  /** The rate this mapping converts media deltas at. */
  get playbackRate() {
    return this.playbackRateValue;
  }

  /**
   * Whether an existing mapping still describes the room's current rate.
   *
   * False is a mapping discontinuity, not a recoverable disagreement: every
   * delta already folded into the reference frame was converted at the old
   * rate, so nothing here can be reinterpreted in place.
   */
  matchesPlaybackRate(playbackRate: number) {
    if (this.contextValue === null || this.referenceDeltaMsValue === null) return true;
    if (!Number.isFinite(playbackRate) || playbackRate <= 0) return true;
    return Math.abs(this.playbackRateValue - playbackRate) <= 0.0001;
  }

  private bindPlaybackRate(playbackRate: number) {
    this.playbackRateValue = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  }

  private bindContext(context: CalibrationContext) {
    if (this.contextValue !== null && sameContext(this.contextValue, context)) return;
    this.reset();
    this.contextValue = { ...context };
  }
}
