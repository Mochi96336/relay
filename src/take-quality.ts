import type { MixFrameEvidence } from './audio-session.js';

export const TAKE_QUALITY_POLICY_VERSION = 'take-quality-v6' as const;

export type TakeQualityVerdict = 'clean' | 'review' | 'degraded';
export type TakeQualitySeverity = 'warning' | 'critical';

export type TakeQualityEventKind =
  | 'mic-transport-disconnected'
  | 'mic-transport-connected'
  | 'mic-capture-restarted'
  | 'mic-input-gap'
  | 'backing-transport-disconnected'
  | 'backing-transport-connected'
  | 'backing-transport-replaced'
  | 'backing-capture-restarted'
  | 'robot-source-disconnected'
  | 'robot-source-connected'
  | 'robot-source-replaced'
  | 'mic-owner-changed'
  | 'server-shutdown';

export type TakeQualityEventCounts = Record<TakeQualityEventKind, number>;

export type TakeQualityFrameState = {
  /**
   * Whether someone holds the Mic. With no one holding it and the last
   * singer's audio played out, there is no voice to be missing or misplaced:
   * the Mic's absence and its timing are then not evidence, and the time goes
   * to `micUnheldMs`. A holder whose Mic dropped still counts. Left out, the
   * Mic counts as held.
   */
  micHeld?: boolean;
  timingMode: 'network-estimate' | 'acoustic-calibration';
  calibrationStale: boolean;
  alignmentClamped: boolean;
  robotRoute: boolean;
  robotDeltaFresh: boolean;
  /**
   * Applied mixer alignment subtracted from the alignment the current mapping
   * asks for, or null while there is no applicable answer to compare against.
   *
   * Measures the live target against the emitted read head, including a quiet
   * wait. Recording observes the same divergence as listeners; it does not
   * freeze or independently correct the mix.
   */
  timingDivergenceMs: number | null;
  /** Which measurement the mixer applied for this frame, when it applied one. */
  appliedCalibrationKind?: 'none' | 'content' | 'boot-probe';
  /** Which estimate placed the voice when no measurement applied. */
  estimateSource?: 'sample-song' | 'transport';
  /** Whether the room's song says it is playing. Left out, silence is no evidence. */
  songPlaying?: boolean;
};

/** Immutable admission snapshot; per-frame provenance follows the live mix. */
export type TakeTimingAtStart = {
  appliedCalibrationKind: 'none' | 'content' | 'boot-probe';
  estimateSource: 'sample-song' | 'transport' | null;
  /** The last measurement failure still standing, e.g. a probe that was never heard. */
  calibrationError: string | null;
};

/**
 * Take-level evidence keeps exact sample counts as the source of truth and ms
 * values as a derived convenience for diagnostics/UI. Nothing sub-millisecond
 * is rounded away before the versioned policy sees it.
 */
export type TakeQualityEvidence = {
  sampleRate: number;
  recordedSamples: number;
  recordedDurationMs: number;
  micGapSamples: number;
  micGapMs: number;
  backingGapSamples: number;
  backingGapMs: number;
  micStarvedFrames: number;
  backingStarvedFrames: number;
  micStarvedSamples: number;
  backingStarvedSamples: number;
  micStarvedMs: number;
  backingStarvedMs: number;
  clippedSamples: number;
  clippedMs: number;
  /** Mixed output samples derived from a proven pre-gain Mic flat-top. */
  micInputClippedSamples: number;
  micInputClippedMs: number;
  limitedSamples: number;
  limitedMs: number;
  /**
   * Mic samples held down by more than the limiter's heavy threshold: audible
   * compression, where `limitedSamples` also counts protective touches.
   * Optional keeps Takes stored before it was recorded readable.
   */
  heavyLimitedSamples?: number;
  heavyLimitedMs?: number;
  unheaderedSamples: number;
  unheadered: boolean;
  micUnavailableSamples: number;
  micUnavailableMs: number;
  backingUnavailableSamples: number;
  backingUnavailableMs: number;
  /**
   * How long the song was playing in the room while its audio arrived as
   * digital silence: the Robot's player had stopped and the capture had not.
   * Only stretches of `BACKING_SILENCE_MIN_MS` or more count. Absent on Takes
   * recorded before it was measured.
   */
  backingSilentSamples?: number;
  backingSilentMs?: number;
  networkEstimateSamples: number;
  networkEstimateMs: number;
  /**
   * The part of `networkEstimateSamples` placed by the sample/song estimate
   * rather than the transport (RTT) estimate. Both are approximate; this says
   * which approximation a recording leaned on.
   */
  sampleSongEstimateSamples?: number;
  sampleSongEstimateMs?: number;
  /** Samples aligned by an applied boot (chime) measurement. */
  bootProbeAlignedSamples?: number;
  bootProbeAlignedMs?: number;
  /** Samples aligned by an applied content measurement. */
  contentAlignedSamples?: number;
  contentAlignedMs?: number;
  timingAtStart?: TakeTimingAtStart | null;
  /**
   * The second singer (Choir), from v6: how much of the Take B was allowed
   * to sound in, and the gaps and starvation in B's part of it. Present only
   * when B sounded in the Take, so an N=1 Take's evidence is unchanged.
   */
  secondaryAudibleSamples?: number;
  secondaryAudibleMs?: number;
  secondaryGapSamples?: number;
  secondaryGapMs?: number;
  secondaryStarvedSamples?: number;
  secondaryStarvedMs?: number;
  /**
   * How much of the Take had a Mic up. Absent on Takes recorded before it was
   * counted. Zero, with no second singer, is a Take of the song alone: the
   * room can record while no one holds the Mic.
   */
  micExpectedSamples?: number;
  micExpectedMs?: number;
  /**
   * How much of the Take no one held the Mic for, and was not judged as if a
   * voice were missing. A v6 Take without it was judged before this rule. It
   * is a field and not a v7 because a Relay that does not know a policy
   * version discards the Take's whole metadata, title and singer included.
   */
  micUnheldSamples?: number;
  micUnheldMs?: number;
  calibrationStaleSamples: number;
  calibrationStaleMs: number;
  alignmentClampedSamples: number;
  alignmentClampedMs: number;
  robotDeltaMissingSamples: number;
  robotDeltaMissingMs: number;
  timingDivergedSamples: number;
  timingDivergedMs: number;
  /**
   * Worst divergence seen, so a brief large excursion is not averaged away.
   * Evidence, not a verdict: it counts below the tolerance too. A Take without
   * `timingHeldOffSamples` was recorded when it did not, and its zero only
   * means the tolerance was never reached.
   */
  peakTimingDivergenceMs: number;
  /**
   * How long the voice sat off its target by an amount the default mixer would
   * correct and this one's wider tolerance leaves alone. The peak cannot say
   * that: every jump waiting for a quiet moment raises it for an instant.
   */
  timingHeldOffSamples?: number;
  timingHeldOffMs?: number;
  /**
   * The tolerance this assessment actually applied.
   *
   * Deployments tune the mixer's re-apply threshold, so recording it is what
   * keeps a stored verdict self-describing: the policy version says which rule
   * ran, and this says the one number that rule was parameterised by.
   */
  timingDivergenceToleranceMs: number;
  /**
   * Lifecycle witness for a Take whose live mix disappeared before a normal
   * Stop boundary completed. Optional keeps previously stored v3 evidence
   * readable; new tracker assessments always emit an explicit boolean.
   */
  recordingInterrupted?: boolean;
  events: TakeQualityEventCounts;
};

export type TakeQualityIssueCode =
  | 'mic-unavailable'
  | 'backing-unavailable'
  | 'mic-pcm-gap'
  | 'backing-pcm-gap'
  | 'mic-starvation'
  | 'backing-starvation'
  | 'output-clipping'
  | 'mic-input-clipping'
  | 'mic-input-gap'
  | 'second-mic-pcm-gap'
  | 'second-mic-starvation'
  | 'unheadered-pcm'
  | 'timing-fallback'
  | 'calibration-stale'
  | 'alignment-clamped'
  | 'robot-delta-missing'
  | 'timing-diverged'
  | 'transport-instability'
  | 'recording-interrupted';

export type TakeQualityIssue = {
  code: TakeQualityIssueCode;
  severity: TakeQualitySeverity;
  value: number | boolean;
  unit: 'ms' | 'samples' | 'events' | 'boolean';
  message: string;
};

export type TakeQualityAssessment = {
  policyVersion: typeof TAKE_QUALITY_POLICY_VERSION;
  verdict: TakeQualityVerdict;
  evidence: TakeQualityEvidence;
  issues: TakeQualityIssue[];
};

const DEGRADED_DURATION_MS = 250;
const DEGRADED_CLIPPING_MS = 20;
/**
 * On 2026-12-24 the Robot's player died in three Takes, leaving 7 to 68 s of
 * exact zeros, and nothing in their quality said so. The other four had no
 * such stretch as long as half a second. A song may hold a real pause, so a
 * short stretch is not counted, and only a long one degrades the Take.
 */
export const BACKING_SILENCE_MIN_MS = 3_000;
const DEGRADED_BACKING_SILENCE_MS = 10_000;

/**
 * Fallback for how far the applied alignment may sit from the mapping before a
 * recorded frame counts as diverged. The mixer's own re-apply threshold is
 * passed in instead wherever one exists.
 *
 * It has to be that threshold and not a number of our own, because below it
 * the divergence is the mixer's *deliberate* hysteresis: it declines to chase
 * a delta that has not moved far enough to be worth splicing the voice for, so
 * an ordinary Take sits somewhere inside that band the whole time it records.
 * A tolerance tighter than the band would therefore fire on healthy Takes, and
 * a signal that fires on healthy Takes is one people learn to ignore - which
 * costs exactly the thing this evidence exists to catch.
 *
 * At or beyond it the meaning inverts: the mixer *would* have moved and the
 * Take is what stopped it, so the recording is now knowingly misaligned.
 */
const DEFAULT_TIMING_DIVERGENCE_TOLERANCE_MS = 40;

function emptyEvents(): TakeQualityEventCounts {
  return {
    'mic-transport-disconnected': 0,
    'mic-transport-connected': 0,
    'mic-capture-restarted': 0,
    'mic-input-gap': 0,
    'backing-transport-disconnected': 0,
    'backing-transport-connected': 0,
    'backing-transport-replaced': 0,
    'backing-capture-restarted': 0,
    'robot-source-disconnected': 0,
    'robot-source-connected': 0,
    'robot-source-replaced': 0,
    'mic-owner-changed': 0,
    'server-shutdown': 0,
  };
}

function durationSeverity(durationMs: number, criticalAtMs = DEGRADED_DURATION_MS): TakeQualitySeverity {
  return durationMs >= criticalAtMs ? 'critical' : 'warning';
}

function addDurationIssue(
  issues: TakeQualityIssue[],
  code: TakeQualityIssueCode,
  durationMs: number,
  message: string,
  criticalAtMs = DEGRADED_DURATION_MS,
) {
  if (durationMs <= 0) return;
  issues.push({
    code,
    severity: durationSeverity(durationMs, criticalAtMs),
    value: durationMs,
    unit: 'ms',
    message,
  });
}

/** Which approximation the estimated part leaned on, when the evidence says. */
function estimateBreakdown(evidence: TakeQualityEvidence) {
  if (evidence.sampleSongEstimateMs === undefined) return '';
  const sampleSongMs = Math.round(evidence.sampleSongEstimateMs);
  const otherMs = Math.round(Math.max(0, evidence.networkEstimateMs - evidence.sampleSongEstimateMs));
  return ` (${sampleSongMs} ms sample/song estimate, ${otherMs} ms without one)`;
}

export function assessTakeQuality(evidence: TakeQualityEvidence): TakeQualityAssessment {
  const issues: TakeQualityIssue[] = [];

  addDurationIssue(
    issues,
    'mic-unavailable',
    evidence.micUnavailableMs,
    'Microphone audio was unavailable in the mixed samples recorded by this Take.',
  );
  addDurationIssue(
    issues,
    'backing-unavailable',
    evidence.backingUnavailableMs,
    'Backing audio was unavailable in the mixed samples recorded by this Take.',
  );
  // The existing code, not a new one: a Relay that does not know an issue code
  // discards the Take's whole metadata, title and singer included.
  addDurationIssue(
    issues,
    'backing-unavailable',
    evidence.backingSilentMs ?? 0,
    'The song was playing in the room, but its audio arrived silent for part of this Take.',
    DEGRADED_BACKING_SILENCE_MS,
  );
  addDurationIssue(
    issues,
    'mic-pcm-gap',
    evidence.micGapMs,
    'The recorded microphone range contained positioned PCM gaps.',
  );
  addDurationIssue(
    issues,
    'backing-pcm-gap',
    evidence.backingGapMs,
    'The recorded backing range contained positioned PCM gaps.',
  );
  addDurationIssue(
    issues,
    'mic-starvation',
    evidence.micStarvedMs,
    'The mixer recorded microphone samples beyond the live source frontier.',
  );
  addDurationIssue(
    issues,
    'backing-starvation',
    evidence.backingStarvedMs,
    'The mixer recorded backing samples beyond the live source frontier.',
  );
  // The second singer is a voice in the Take like A, judged by the same rule.
  addDurationIssue(
    issues,
    'second-mic-pcm-gap',
    evidence.secondaryGapMs ?? 0,
    "The second singer's recorded range contained positioned PCM gaps.",
  );
  addDurationIssue(
    issues,
    'second-mic-starvation',
    evidence.secondaryStarvedMs ?? 0,
    "The mixer recorded the second singer's samples beyond its live source frontier.",
  );

  if (evidence.clippedSamples > 0) {
    issues.push({
      code: 'output-clipping',
      severity: evidence.clippedMs >= DEGRADED_CLIPPING_MS ? 'critical' : 'warning',
      value: evidence.clippedSamples,
      unit: 'samples',
      message: 'The final summing stage had to clamp mixed samples.',
    });
  }

  if (evidence.micInputClippedSamples > 0) {
    issues.push({
      code: 'mic-input-clipping',
      severity: 'warning',
      value: evidence.micInputClippedSamples,
      unit: 'samples',
      message: 'Recorded microphone samples came from a raw input waveform already flattened before Relay gain.',
    });
  }

  if (evidence.events['mic-input-gap'] > 0) {
    issues.push({
      code: 'mic-input-gap',
      severity: 'warning',
      value: evidence.events['mic-input-gap'],
      unit: 'events',
      message: 'The microphone input disappeared and the capture worklet padded missing input with silence during this Take.',
    });
  }

  if (evidence.unheaderedSamples > 0) {
    issues.push({
      code: 'unheadered-pcm',
      severity: 'warning',
      value: evidence.unheaderedSamples,
      unit: 'samples',
      message: 'Recorded source samples came from legacy PCM without timeline positioning metadata.',
    });
  }

  if (evidence.networkEstimateMs > 0) {
    issues.push({
      code: 'timing-fallback',
      severity: 'warning',
      value: evidence.networkEstimateMs,
      unit: 'ms',
      message: 'Part of the Take used network-estimate timing instead of an applicable acoustic calibration'
        + estimateBreakdown(evidence) + '.',
    });
  }

  if (evidence.calibrationStaleMs > 0) {
    issues.push({
      code: 'calibration-stale',
      severity: 'warning',
      value: evidence.calibrationStaleMs,
      unit: 'ms',
      message: 'A stored calibration no longer described the active capture arrangement during part of the Take.',
    });
  }

  addDurationIssue(
    issues,
    'alignment-clamped',
    evidence.alignmentClampedMs,
    'The requested microphone timing correction exceeded the mix buffers and had to be clamped.',
  );

  if (evidence.robotDeltaMissingMs > 0) {
    issues.push({
      code: 'robot-delta-missing',
      severity: 'warning',
      value: evidence.robotDeltaMissingMs,
      unit: 'ms',
      message: 'Robot playback was active without a fresh player delta for part of the Take.',
    });
  }

  // Preserve live timing error even while the normal correction is still pending.
  addDurationIssue(
    issues,
    'timing-diverged',
    evidence.timingDivergedMs,
    `The recorded alignment drifted up to ${Math.round(evidence.peakTimingDivergenceMs)} ms `
    + `from the timing the Robot content mapping asked for - past the ${Math.round(evidence.timingDivergenceToleranceMs)} ms `
    + 'normal live correction tolerance.',
  );

  const instabilityEvents =
    evidence.events['mic-transport-disconnected']
    + evidence.events['mic-capture-restarted']
    + evidence.events['backing-transport-disconnected']
    + evidence.events['backing-transport-replaced']
    + evidence.events['backing-capture-restarted']
    + evidence.events['robot-source-disconnected']
    + evidence.events['robot-source-replaced'];
  if (instabilityEvents > 0) {
    issues.push({
      code: 'transport-instability',
      severity: 'warning',
      value: instabilityEvents,
      unit: 'events',
      message: 'One or more source transports changed or restarted while the Take was recording.',
    });
  }

  if (evidence.recordingInterrupted) {
    issues.push({
      code: 'recording-interrupted',
      severity: 'warning',
      value: true,
      unit: 'boolean',
      message: 'The live mix ended while this Take was still recording; the WAV was finalized at the last committed mix boundary.',
    });
  } else if (evidence.events['server-shutdown'] > 0) {
    issues.push({
      code: 'recording-interrupted',
      severity: 'warning',
      value: evidence.events['server-shutdown'],
      unit: 'events',
      message: 'Relay stopped while this Take was recording; the WAV was finalized at the shutdown boundary.',
    });
  }

  const verdict: TakeQualityVerdict = issues.some((issue) => issue.severity === 'critical')
    ? 'degraded'
    : issues.length > 0
      ? 'review'
      : 'clean';

  return {
    policyVersion: TAKE_QUALITY_POLICY_VERSION,
    verdict,
    evidence,
    issues,
  };
}

/** Adds lifecycle evidence and re-runs the same versioned policy. */
export function markTakeQualityInterrupted(assessment: TakeQualityAssessment) {
  if (assessment.evidence.recordingInterrupted) return assessment;
  return assessTakeQuality({
    ...assessment.evidence,
    recordingInterrupted: true,
  });
}

/**
 * Binds exact mixer-frame facts and higher-layer timing/transport context to one
 * Take. AudioSession emits the evidence beside the PCM frame it describes, so
 * the tracker never has to infer WAV damage from epoch counters or transport
 * liveness.
 */
export class TakeQualityTracker {
  private recordedSamples = 0;
  private micGapSamples = 0;
  private backingGapSamples = 0;
  private micStarvedSamples = 0;
  private backingStarvedSamples = 0;
  private micStarvedFrames = 0;
  private backingStarvedFrames = 0;
  private clippedSamples = 0;
  private micInputClippedSamples = 0;
  private limitedSamples = 0;
  private heavyLimitedSamples = 0;
  private unheaderedSamples = 0;
  private secondaryAudibleSamples = 0;
  private micExpectedSamples = 0;
  private micUnheldSamples = 0;
  private secondaryGapSamples = 0;
  private secondaryStarvedSamples = 0;
  private micUnavailableSamples = 0;
  private backingUnavailableSamples = 0;
  private backingSilentSamples = 0;
  /** The stretch of silence in progress, counted once it is long enough. */
  private backingSilentRunSamples = 0;
  private networkEstimateSamples = 0;
  private sampleSongEstimateSamples = 0;
  private bootProbeAlignedSamples = 0;
  private contentAlignedSamples = 0;
  private timingAtStart: TakeTimingAtStart | null = null;
  private calibrationStaleSamples = 0;
  private alignmentClampedSamples = 0;
  private robotDeltaMissingSamples = 0;
  private timingDivergedSamples = 0;
  private timingHeldOffSamples = 0;
  private peakTimingDivergenceMs = 0;
  private readonly events = emptyEvents();

  constructor(private readonly options: {
    sampleRate: number;
    /** False for an intentional voice-only Take. */
    backingExpected?: boolean;
    /** False when there is no Song for Voice to align against. */
    timingExpected?: boolean;
    /** The mixer's own re-apply threshold; see the constant below its default. */
    timingDivergenceToleranceMs?: number;
  }) {}

  private get divergenceToleranceMs() {
    const configured = this.options.timingDivergenceToleranceMs;
    return Number.isFinite(configured) && (configured as number) > 0
      ? configured as number
      : DEFAULT_TIMING_DIVERGENCE_TOLERANCE_MS;
  }

  observeFrame(sampleCount: number, state: TakeQualityFrameState, audio: MixFrameEvidence) {
    if (!Number.isSafeInteger(sampleCount) || sampleCount <= 0) return;

    this.recordedSamples += sampleCount;
    this.micGapSamples += audio.micGapSamples;
    this.micStarvedSamples += audio.micStarvedSamples;
    if (audio.micStarvedSamples > 0) this.micStarvedFrames += 1;
    const voiceAbsent = state.micHeld === false && (audio.micExpectedSamples ?? 0) === 0;
    if (voiceAbsent) this.micUnheldSamples += sampleCount;
    else this.micUnavailableSamples += audio.micUnavailableSamples;

    if (this.options.backingExpected !== false) {
      this.backingGapSamples += audio.backingGapSamples;
      this.backingStarvedSamples += audio.backingStarvedSamples;
      if (audio.backingStarvedSamples > 0) this.backingStarvedFrames += 1;
      this.backingUnavailableSamples += audio.backingUnavailableSamples;
      this.observeBackingSilence(sampleCount, state.songPlaying === true && audio.backingDigitalSilence === true);
    }

    this.clippedSamples += audio.clippedSamples;
    this.micInputClippedSamples += audio.micInputClippedSamples;
    this.limitedSamples += audio.limitedSamples;
    this.heavyLimitedSamples += audio.heavyLimitedSamples ?? 0;
    this.unheaderedSamples += audio.unheaderedSamples;
    this.secondaryAudibleSamples += audio.secondaryAudibleSamples ?? 0;
    this.micExpectedSamples += audio.micExpectedSamples ?? 0;
    this.secondaryGapSamples += audio.secondaryGapSamples ?? 0;
    this.secondaryStarvedSamples += audio.secondaryStarvedSamples ?? 0;

    if (this.options.timingExpected !== false && !voiceAbsent) {
      if (state.timingMode === 'network-estimate') {
        this.networkEstimateSamples += sampleCount;
        if (state.estimateSource === 'sample-song') this.sampleSongEstimateSamples += sampleCount;
      } else if (state.appliedCalibrationKind === 'boot-probe') {
        this.bootProbeAlignedSamples += sampleCount;
      } else if (state.appliedCalibrationKind === 'content') {
        this.contentAlignedSamples += sampleCount;
      }
      if (state.calibrationStale) this.calibrationStaleSamples += sampleCount;
      if (state.alignmentClamped) this.alignmentClampedSamples += sampleCount;
      if (state.robotRoute && !state.robotDeltaFresh) this.robotDeltaMissingSamples += sampleCount;

      if (state.timingDivergenceMs !== null) {
        const divergenceMs = Math.abs(state.timingDivergenceMs);
        this.peakTimingDivergenceMs = Math.max(this.peakTimingDivergenceMs, divergenceMs);
        if (divergenceMs >= this.divergenceToleranceMs) {
          this.timingDivergedSamples += sampleCount;
        } else if (divergenceMs >= DEFAULT_TIMING_DIVERGENCE_TOLERANCE_MS) {
          this.timingHeldOffSamples += sampleCount;
        }
      }
    }
  }

  private observeBackingSilence(sampleCount: number, silent: boolean) {
    if (!silent) {
      this.backingSilentRunSamples = 0;
      return;
    }
    const minimum = (this.options.sampleRate * BACKING_SILENCE_MIN_MS) / 1000;
    const before = this.backingSilentRunSamples;
    this.backingSilentRunSamples += sampleCount;
    if (this.backingSilentRunSamples < minimum) return;
    this.backingSilentSamples += before < minimum ? this.backingSilentRunSamples : sampleCount;
  }

  /** Records the timing the Take started with; only the first call counts. */
  noteTimingAtStart(timing: TakeTimingAtStart) {
    if (this.timingAtStart === null) this.timingAtStart = { ...timing };
  }

  noteEvent(kind: TakeQualityEventKind) {
    if (
      this.options.backingExpected === false
      && (kind.startsWith('backing-') || kind.startsWith('robot-'))
    ) return;
    this.events[kind] += 1;
  }

  assessment() {
    const sampleRate = this.options.sampleRate;
    const toMs = (samples: number) => (samples / sampleRate) * 1000;

    return assessTakeQuality({
      sampleRate,
      recordedSamples: this.recordedSamples,
      recordedDurationMs: toMs(this.recordedSamples),
      micGapSamples: this.micGapSamples,
      micGapMs: toMs(this.micGapSamples),
      backingGapSamples: this.backingGapSamples,
      backingGapMs: toMs(this.backingGapSamples),
      micStarvedFrames: this.micStarvedFrames,
      backingStarvedFrames: this.backingStarvedFrames,
      micStarvedSamples: this.micStarvedSamples,
      backingStarvedSamples: this.backingStarvedSamples,
      micStarvedMs: toMs(this.micStarvedSamples),
      backingStarvedMs: toMs(this.backingStarvedSamples),
      clippedSamples: this.clippedSamples,
      clippedMs: toMs(this.clippedSamples),
      micInputClippedSamples: this.micInputClippedSamples,
      micInputClippedMs: toMs(this.micInputClippedSamples),
      limitedSamples: this.limitedSamples,
      limitedMs: toMs(this.limitedSamples),
      heavyLimitedSamples: this.heavyLimitedSamples,
      heavyLimitedMs: toMs(this.heavyLimitedSamples),
      unheaderedSamples: this.unheaderedSamples,
      unheadered: this.unheaderedSamples > 0,
      micUnavailableSamples: this.micUnavailableSamples,
      micUnavailableMs: toMs(this.micUnavailableSamples),
      backingUnavailableSamples: this.backingUnavailableSamples,
      backingUnavailableMs: toMs(this.backingUnavailableSamples),
      backingSilentSamples: this.backingSilentSamples,
      backingSilentMs: toMs(this.backingSilentSamples),
      networkEstimateSamples: this.networkEstimateSamples,
      networkEstimateMs: toMs(this.networkEstimateSamples),
      sampleSongEstimateSamples: this.sampleSongEstimateSamples,
      sampleSongEstimateMs: toMs(this.sampleSongEstimateSamples),
      bootProbeAlignedSamples: this.bootProbeAlignedSamples,
      bootProbeAlignedMs: toMs(this.bootProbeAlignedSamples),
      contentAlignedSamples: this.contentAlignedSamples,
      contentAlignedMs: toMs(this.contentAlignedSamples),
      timingAtStart: this.timingAtStart,
      ...(this.secondaryAudibleSamples > 0 ? {
        secondaryAudibleSamples: this.secondaryAudibleSamples,
        secondaryAudibleMs: toMs(this.secondaryAudibleSamples),
        secondaryGapSamples: this.secondaryGapSamples,
        secondaryGapMs: toMs(this.secondaryGapSamples),
        secondaryStarvedSamples: this.secondaryStarvedSamples,
        secondaryStarvedMs: toMs(this.secondaryStarvedSamples),
      } : {}),
      micExpectedSamples: this.micExpectedSamples,
      micExpectedMs: toMs(this.micExpectedSamples),
      micUnheldSamples: this.micUnheldSamples,
      micUnheldMs: toMs(this.micUnheldSamples),
      calibrationStaleSamples: this.calibrationStaleSamples,
      calibrationStaleMs: toMs(this.calibrationStaleSamples),
      alignmentClampedSamples: this.alignmentClampedSamples,
      alignmentClampedMs: toMs(this.alignmentClampedSamples),
      robotDeltaMissingSamples: this.robotDeltaMissingSamples,
      robotDeltaMissingMs: toMs(this.robotDeltaMissingSamples),
      timingDivergedSamples: this.timingDivergedSamples,
      timingDivergedMs: toMs(this.timingDivergedSamples),
      peakTimingDivergenceMs: this.peakTimingDivergenceMs,
      timingHeldOffSamples: this.timingHeldOffSamples,
      timingHeldOffMs: toMs(this.timingHeldOffSamples),
      timingDivergenceToleranceMs: this.divergenceToleranceMs,
      recordingInterrupted: false,
      events: { ...this.events },
    });
  }
}
