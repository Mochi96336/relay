import { performance } from 'node:perf_hooks';

import type { AudioSession } from './audio-session.js';
import type { BootProbeCoordinator } from './boot-probe-coordinator.js';
import { sameBootProbeContext, type BootProbeContext } from './boot-probe-runtime.js';
import { decideBootProbeMixerApplication } from './boot-probe-mixer-application.js';
import { decideBootProbeReapplication, type BootProbeReapplicationReason } from './boot-probe-reapplication.js';
import { decideCalibrationApplicability, type CalibrationApplicabilityInput } from './calibration-applicability.js';
import { decideCalibrationMixerApplication } from './calibration-mixer-application.js';
import type { CalibrationContext, CalibrationSession } from './calibration-session.js';
import { mediaToWallMs } from './boot-calibration.js';
import type { TimingCalibrationKind, TimingRuntime } from './timing-runtime.js';

/**
 * Farthest a content result may sit from the probe on the same path and still
 * refine it. A song repeats at its beat, and a content result half a beat off
 * is 150 ms out at 200 BPM and more at any slower tempo; that would be one
 * song's mistake, and must not follow the singer into the next.
 */
const MAX_CONTENT_REFINEMENT_MS = 100;

export type AppliedCalibrationAuthority = Readonly<{ revision: number; kind: TimingCalibrationKind }>;

export type CalibrationAlignmentHost = {
  measurement: Pick<CalibrationSession,
    'status' | 'result' | 'confirmedResult' | 'confirmedRevision' | 'transactionActive' | 'collecting' | 'isStaleFor'>;
  audio: Pick<AudioSession, 'active' | 'alignment' | 'calibratedMicLagTarget' | 'setAlignment' | 'slewCalibratedMicLagTo' | 'acceptMicCalibration'>;
  timing: Pick<TimingRuntime,
    'appliedCalibrationKind' | 'contentValidationSlewRevision' | 'contentValidationSlewMatches' | 'clearContentValidationSlew'>;
  probe: Pick<BootProbeCoordinator, 'pathDifferenceMs' | 'calibrationResult' | 'completedContextMatches' | 'reapply'>;
  context(): CalibrationContext;
  probeContext(): BootProbeContext;
  route: {
    robotActive(): boolean;
    probeTimingActive(): boolean;
    bootSettled(nowMs: number): boolean;
    sourceConnected(): boolean;
  };
  mapping: {
    roomHasSong(nowMs: number): boolean;
    deltaFresh(nowMs: number): boolean;
    deltaEverEstablished(): boolean;
    contentReady(nowMs: number): boolean;
    deltaMs(nowMs: number): number;
    playbackRate(nowMs: number): number;
    contentLiveLag(referenceLagMs: number, nowMs: number): number | null;
  };
  bootReapplied?(reason: BootProbeReapplicationReason, previousMs: number | null, nextMs: number): void;
};

/**
 * Owns which calibration revision has reached the mixer. Measurement authority
 * remains with CalibrationSession/TimingRuntime; AudioSession owns the read head
 * and slew. This owner keeps their application, hold and revocation semantics
 * together, including the desired alignment observed independently of recording.
 */
export class CalibrationAlignment {
  private appliedAuthority: AppliedCalibrationAuthority | null = null;
  /** What the last content result says the path is, and the probe it refines. */
  private contentPath: { ms: number; probeMs: number; context: BootProbeContext } | null = null;
  private contentPathRevision: number | null = null;

  constructor(
    private readonly jitterThresholdMs: number,
    private readonly host: CalibrationAlignmentHost,
    private readonly now = () => performance.now(),
  ) {}

  get authority(): AppliedCalibrationAuthority | null {
    return this.appliedAuthority === null ? null : { ...this.appliedAuthority };
  }

  /** AudioSession has cleared its read head, including during Take finalization. */
  sessionStopped() {
    this.appliedAuthority = null;
    this.contentPath = null;
  }

  get stale() {
    return this.host.measurement.isStaleFor(this.host.context());
  }

  /** Pure provenance query: a replacement candidate cannot relabel old authority. */
  get kind() {
    const { measurement, timing } = this.host;
    return timing.appliedCalibrationKind({
      hasConfirmedResult: measurement.confirmedResult !== null,
      provisional: measurement.status().provisional,
    });
  }

  /** A quiet live coordinate may hold valid evidence; a changed path revokes it. */
  applicability(kind = this.kind) {
    return decideCalibrationApplicability(this.applicabilityEvidence(kind));
  }

  /** The decision together with what it was made from, for the journal. */
  applicabilityDecision(kind = this.kind) {
    const evidence = this.applicabilityEvidence(kind);
    return { applicability: decideCalibrationApplicability(evidence), evidence };
  }

  private applicabilityEvidence(kind: CalibrationApplicabilityInput['kind']): CalibrationApplicabilityInput {
    const { measurement, route, mapping } = this.host;
    const nowMs = this.now();
    const result = measurement.result;
    return {
      kind,
      hasResult: result !== null,
      stale: result !== null && this.stale,
      calibrationTransactionActive: measurement.transactionActive,
      calibrationProvisional: measurement.status().provisional,
      hasConfirmedResult: measurement.confirmedResult !== null,
      robotProbeTimingActive: route.probeTimingActive(),
      bootProbeSettled: route.bootSettled(nowMs),
      robotRouteActive: route.robotActive(),
      robotSourceConnected: route.sourceConnected(),
      roomHasSong: mapping.roomHasSong(nowMs),
      robotDeltaFresh: mapping.deltaFresh(nowMs),
      robotDeltaEverEstablished: mapping.deltaEverEstablished(),
      robotContentMappingReady: mapping.contentReady(nowMs),
    };
  }

  /**
   * The path the next song starts on: the probe's, as refined by content.
   *
   * Every song change withdraws content authority, and the probe, measured once
   * when the Mic was taken, used to be put back in its place until content had
   * measured the new song, 30 to 120 seconds in. Over the month to 2026-12-12
   * the probe was a median 35 ms from what content then found; the previous
   * song's content result was 9 ms from it.
   */
  get pathDifferenceMs(): number | null {
    const probeMs = this.host.probe.pathDifferenceMs;
    if (this.contentPath !== null && (this.contentPath.probeMs !== probeMs
      || !sameBootProbeContext(this.contentPath.context, this.host.probeContext()))) {
      // Another probe, or another capture: what content refined is gone.
      this.contentPath = null;
    }
    return this.contentPath?.ms ?? probeMs;
  }

  /** Keeps a newly confirmed content result as a path, free of this song's player delta. */
  private notePathFromContent(liveLagMs: number, nowMs: number) {
    const { measurement, probe, mapping } = this.host;
    if (this.contentPathRevision === measurement.confirmedRevision) return;
    const probeMs = probe.pathDifferenceMs;
    const context = this.host.probeContext();
    if (probeMs === null || !probe.completedContextMatches(context)) return;
    if (measurement.confirmedResult === null || measurement.status().provisional) return;
    // A held mapping still answers with the last lag; its delta is not this one.
    if (!mapping.deltaFresh(nowMs)) return;
    this.contentPathRevision = measurement.confirmedRevision;
    const ms = liveLagMs - mediaToWallMs(mapping.deltaMs(nowMs), mapping.playbackRate(nowMs));
    if (Math.abs(ms - probeMs) > MAX_CONTENT_REFINEMENT_MS) return;
    this.contentPath = { ms, probeMs, context: { ...context } };
  }

  /** Pipeline latency is wall time; only the player's media delta follows rate. */
  private bootAdvanceMs(nowMs: number) {
    const pathDifferenceMs = this.pathDifferenceMs;
    if (pathDifferenceMs === null) return null;
    return pathDifferenceMs + mediaToWallMs(this.host.mapping.deltaMs(nowMs), this.host.mapping.playbackRate(nowMs));
  }

  /** Observes the mapping without mutating the read head. */
  desiredLagMs(nowMs: number): number | null {
    const { measurement, probe, route, mapping } = this.host;
    const kind = this.kind;
    if (route.robotActive() && kind === 'boot-probe') {
      if (measurement.result === null || this.stale) return null;
      if (!probe.completedContextMatches(this.host.probeContext())) return null;
      if (!mapping.roomHasSong(nowMs)) return this.pathDifferenceMs;
      if (this.applicability(kind) !== 'apply') return null;
      return this.bootAdvanceMs(nowMs);
    }
    if (this.applicability(kind) !== 'apply') return null;
    const result = measurement.result;
    if (result === null) return null;
    if (!route.robotActive() || kind !== 'content') return result.micLagMs;
    return mapping.contentLiveLag(result.micLagMs, nowMs);
  }

  /** Returns whether the mixer's active target changed. Holds keep revisions pending. */
  sync() {
    const { measurement, audio, probe, timing, route, mapping } = this.host;
    if (!audio.active) return false;
    const active = audio.alignment.calibratedMicLagMs;
    const calibrationKind = this.kind;
    const authority = { revision: measurement.confirmedRevision, kind: calibrationKind };
    const newCalibrationAuthority = this.appliedAuthority?.revision !== authority.revision
      || this.appliedAuthority?.kind !== authority.kind;

    if (route.robotActive() && calibrationKind === 'boot-probe') {
      const nowMs = this.now();
      const decision = decideBootProbeMixerApplication({
        activeMicLagMs: active,
        calibratedMicLagTarget: audio.calibratedMicLagTarget,
        roomHasSong: mapping.roomHasSong(nowMs),
        resultMicLagMs: measurement.result?.micLagMs ?? null,
        pathDifferenceMs: this.pathDifferenceMs,
        calibrationStale: this.stale,
        completedContextMatches: probe.completedContextMatches(this.host.probeContext()),
        applicability: this.applicability(calibrationKind),
        storedDeltaMs: probe.calibrationResult?.deltaMs ?? null,
        currentDeltaMs: mapping.deltaMs(nowMs),
      });
      if (decision.kind === 'hold') return false;
      if (decision.kind === 'retain') {
        this.appliedAuthority = authority;
        audio.acceptMicCalibration(authority);
        return false;
      }
      audio.setAlignment({ calibratedMicLagMs: decision.micLagMs });
      this.appliedAuthority = decision.micLagMs === null ? null : authority;
      audio.acceptMicCalibration(this.appliedAuthority);
      return true;
    }
    const applicability = this.applicability(calibrationKind);
    let nextMicLagMs = applicability === 'apply' ? measurement.result!.micLagMs : null;
    const robotContentAuthority = route.robotActive() && calibrationKind === 'content';
    if (nextMicLagMs !== null && robotContentAuthority) {
      const nowMs = this.now();
      nextMicLagMs = mapping.contentLiveLag(nextMicLagMs, nowMs);
      if (nextMicLagMs !== null) this.notePathFromContent(nextMicLagMs, nowMs);
    }
    const decision = decideCalibrationMixerApplication({
      applicability,
      calibrationKind,
      activeMicLagMs: active,
      nextMicLagMs,
      robotContentAuthority,
      hasContentValidationSlew: timing.contentValidationSlewRevision !== null,
      contentValidationSlewMatchesRevision: timing.contentValidationSlewMatches(measurement.confirmedRevision),
      calibratedMicLagTarget: audio.calibratedMicLagTarget,
      jitterThresholdMs: this.jitterThresholdMs,
      newCalibrationAuthority,
    });
    if (decision.clearContentValidationSlew) timing.clearContentValidationSlew();
    if (applicability === 'apply' && nextMicLagMs !== null) this.appliedAuthority = authority;
    else if (applicability === 'revoke') this.appliedAuthority = null;
    audio.acceptMicCalibration(this.appliedAuthority);
    if (decision.kind === 'none') return false;
    if (decision.kind === 'slew') return audio.slewCalibratedMicLagTo(decision.micLagMs);
    audio.setAlignment({ calibratedMicLagMs: decision.micLagMs });
    return true;
  }

  /**
   * Whether `reapplyBoot()` has a measured path to put back and only waits for
   * the Robot player's offset to settle.
   *
   * A new song makes the applied result stale while the measured path stays
   * valid. The offset needs a few seconds to settle, and a content collection
   * started meanwhile would hold the path back until it ended: 7 s, or 19 s for
   * a full run, with the voice on its estimate all that time.
   */
  bootReclaimPending(nowMs: number) {
    const { measurement, audio, probe, route, mapping } = this.host;
    return audio.active && route.robotActive()
      && (measurement.confirmedResult === null || this.stale)
      && probe.pathDifferenceMs !== null
      && probe.completedContextMatches(this.host.probeContext())
      && mapping.roomHasSong(nowMs)
      && !mapping.deltaFresh(nowMs);
  }

  /** Reclaims valid pipeline evidence after content revocation, or follows fresh delta. */
  reapplyBoot(nowMs: number) {
    const { measurement, audio, probe, route, mapping } = this.host;
    if (!audio.active || !route.robotActive()) return;
    const appliedKind = this.kind;
    const applied = audio.alignment.calibratedMicLagMs;
    const decision = decideBootProbeReapplication({
      appliedKind,
      replacementApplicability: appliedKind === 'boot-probe' ? null : this.applicability(appliedKind),
      roomHasSong: mapping.roomHasSong(nowMs),
      pathDifferenceReady: this.pathDifferenceMs !== null,
      calibrationCollecting: measurement.collecting,
      calibrationTransactionActive: measurement.transactionActive,
      robotDeltaFresh: mapping.deltaFresh(nowMs),
      completedContextMatches: probe.completedContextMatches(this.host.probeContext()),
      advanceMs: this.bootAdvanceMs(nowMs),
      appliedMicLagMs: applied,
      resultPending: appliedKind === 'boot-probe' && (this.appliedAuthority?.kind !== appliedKind
        || this.appliedAuthority.revision !== measurement.confirmedRevision),
      reapplyThresholdMs: this.jitterThresholdMs,
    });
    if (decision.kind === 'none') return;
    this.host.bootReapplied?.(decision.reason, applied, decision.advanceMs);
    probe.reapply(decision.advanceMs, mapping.deltaMs(nowMs));
  }
}
