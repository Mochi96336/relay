import { sameBootProbeContext, type BootProbeContext } from './boot-probe-runtime.js';

/** Longest difference between a calibration and sample/song that is a path, not a broken estimate. */
const MAX_OFFSET_MS = 400;
/** How long the difference must hold still before it is believed. */
const SETTLE_MS = 3000;
/**
 * How still. Sample/song alternates between two values 20-25 ms apart on a
 * steady song, so this is twice that; a Robot that kept reloading moved it by
 * 150 ms within five seconds.
 */
const STEADY_MS = 50;

export type FallbackPathEvidence = {
  context: BootProbeContext;
  videoId: string;
  /** Sample/song's own answer; null when it has none now. */
  candidateMs: number | null;
  /** The advance the applied calibration asks for; null while none is applied, or only provisionally. */
  calibratedAdvanceMs: number | null;
};

/**
 * What sample/song leaves out on this path: the phone's output latency, its
 * speaker to its Mic, and the capture buffering. It cannot measure them, but a
 * calibration does, so the difference between the two is learned whenever both
 * are known, and sample/song keeps it for when the calibration is withdrawn.
 *
 * That happens at every song change: the Robot's player offset has to settle
 * again before the pipeline measurement applies, about eight seconds. Over the
 * month to 2026-12-12 the voice spent them a median 125 ms from where the
 * calibration then put it; with the difference kept, 14 ms.
 *
 * It is learned once per song, as the calibration lands. Sample/song drifts
 * within a song and starts over with the next one, so a later reading carries
 * the drift along. Another capture is another path and starts from nothing.
 */
export class FallbackPathOffset {
  private context: BootProbeContext | null = null;
  private learnedVideoId: string | null = null;
  private readings: { videoId: string; ms: number; atMs: number }[] = [];
  private value: number | null = null;

  /** Null until a calibration on this path has been compared with sample/song. */
  get ms() {
    return this.value;
  }

  /** Returns whether a difference was learned just now. */
  observe(evidence: FallbackPathEvidence, nowMs: number): boolean {
    if (this.context === null || !sameBootProbeContext(this.context, evidence.context)) {
      this.reset();
      this.context = { ...evidence.context };
    }
    const { videoId, candidateMs, calibratedAdvanceMs } = evidence;
    if (candidateMs === null || calibratedAdvanceMs === null || videoId === this.learnedVideoId) {
      this.readings = [];
      return false;
    }
    if (this.readings.length > 0 && this.readings[0]!.videoId !== videoId) this.readings = [];
    this.readings.push({ videoId, ms: calibratedAdvanceMs - candidateMs, atMs: nowMs });
    if (nowMs - this.readings[0]!.atMs < SETTLE_MS) return false;
    const sorted = this.readings.map(reading => reading.ms).sort((a, b) => a - b);
    // Slide on rather than start over: the window that settles is the first
    // steady one, wherever it begins.
    while (this.readings.length > 0 && nowMs - this.readings[0]!.atMs >= SETTLE_MS) this.readings.shift();
    const median = sorted[Math.floor(sorted.length / 2)]!;
    if (sorted.at(-1)! - sorted[0]! > STEADY_MS || Math.abs(median) > MAX_OFFSET_MS) return false;
    this.value = median;
    this.learnedVideoId = videoId;
    this.readings = [];
    return true;
  }

  reset() {
    this.context = null;
    this.learnedVideoId = null;
    this.readings = [];
    this.value = null;
  }
}
