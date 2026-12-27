export const DEFAULT_PCM_STALL_MS = 1_500;
// Longer than a stall: ending the session costs the singer a press, and a phone
// can stay quiet for a second or two while it changes its audio route.
export const DEFAULT_GIVE_UP_MS = 5_000;
// A repaired capture that falls silent again sooner than this was not repaired.
export const DEFAULT_HOLD_MS = 5_000;
export const DEFAULT_HIDDEN_DISCONTINUITY_MS = 250;
// What one look at a flat clock counts for at most, as a page that slept did not
// look, and how long the clock may have moved into a silence it is blamed for.
const MAX_CLOCK_STEP_MS = 500;

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function normalizeSnapshot(snapshot = {}) {
  return {
    nowMs: finite(snapshot.nowMs),
    visible: snapshot.visible !== false,
    contextState: String(snapshot.contextState ?? 'closed'),
    contextTime: finite(snapshot.contextTime),
    sampleCursor: Math.max(0, finite(snapshot.sampleCursor)),
    inputMuted: snapshot.inputMuted === true,
  };
}

/** Whether the phone lets this page capture at all right now. */
function canDeliver(snapshot) {
  return snapshot.visible && snapshot.contextState === 'running' && !snapshot.inputMuted;
}

export class MicCaptureRecoveryWatchdog {
  /**
   * `busy` tells that another repair of the same capture is still running. Only
   * one runs at a time, so a repair claimed meanwhile would never be made.
   */
  constructor({
    stallAfterMs = DEFAULT_PCM_STALL_MS,
    giveUpAfterMs = DEFAULT_GIVE_UP_MS,
    holdAfterMs = DEFAULT_HOLD_MS,
    hiddenDiscontinuityMs = DEFAULT_HIDDEN_DISCONTINUITY_MS,
    busy = () => false,
  } = {}) {
    this.busy = busy;
    this.stallAfterMs = Math.max(1, finite(stallAfterMs, DEFAULT_PCM_STALL_MS));
    this.giveUpAfterMs = Math.max(1, finite(giveUpAfterMs, DEFAULT_GIVE_UP_MS));
    this.holdAfterMs = Math.max(1, finite(holdAfterMs, DEFAULT_HOLD_MS));
    this.hiddenDiscontinuityMs = Math.max(
      0,
      finite(hiddenDiscontinuityMs, DEFAULT_HIDDEN_DISCONTINUITY_MS),
    );
    this.reset();
  }

  reset() {
    this.active = false;
    this.recovering = false;
    this.recoveryReason = null;
    this.recoveryContextTime = 0;
    this.recoverySampleCursor = 0;
    this.lastContextTime = 0;
    this.lastSampleCursor = 0;
    this.lastSampleProgressAtMs = 0;
    this.hiddenSnapshot = null;
    this.rebuildRequested = false;
    this.rebuildBudgetSpent = false;
    // What a silent capture tries next: 0 a new graph, 1 a new AudioContext,
    // 2 nothing more.
    this.repairStep = 0;
    this.recoveredAtMs = 0;
    this.silentSinceMs = 0;
    this.lastObservedAtMs = 0;
    this.stoppedClockMs = 0;
    // A replacement for a stopped clock was dropped: next time, a new graph first.
    this.clockCameBack = false;
    this.replacingStoppedClock = false;
    this.inputGapActive = false;
  }

  start(snapshot, reason = 'startup') {
    const current = normalizeSnapshot(snapshot);
    this.active = true;
    this.lastContextTime = current.contextTime;
    this.lastSampleCursor = current.sampleCursor;
    this.lastSampleProgressAtMs = current.nowMs;
    this.hiddenSnapshot = null;
    this.rebuildRequested = false;
    this.rebuildBudgetSpent = false;
    this.repairStep = 0;
    this.beginRecovery(current, reason);
  }

  stop() {
    this.reset();
  }

  beginRecovery(snapshot, reason = 'recovery') {
    if (!this.active) return;
    const current = normalizeSnapshot(snapshot);
    this.recovering = true;
    this.recoveryReason = reason;
    this.recoveryContextTime = current.contextTime;
    this.recoverySampleCursor = current.sampleCursor;
    this.lastContextTime = current.contextTime;
    this.lastSampleCursor = current.sampleCursor;
    this.lastSampleProgressAtMs = current.nowMs;
    this.silentSinceMs = current.nowMs;
    this.lastObservedAtMs = current.nowMs;
  }

  claimRebuild() {
    if (this.busy() || this.rebuildRequested || this.rebuildBudgetSpent) return false;
    this.rebuildRequested = true;
    this.rebuildBudgetSpent = true;
    return true;
  }

  /**
   * Asked right before a silent context is closed, which nothing undoes. The
   * voice or a stopped clock may have come back since the decision, or the phone
   * taken the audio away: then it is dropped, and a later silence comes to it
   * again.
   */
  confirmContextReplacement(snapshot) {
    const current = normalizeSnapshot(snapshot);
    const clockBack = this.replacingStoppedClock
      && (this.stoppedClockMs < this.stallAfterMs || current.contextTime > this.lastContextTime);
    if (!clockBack && canDeliver(current)
      && current.nowMs - this.silentSinceMs >= this.stallAfterMs) return true;
    this.rebuildRequested = false;
    this.clockCameBack = this.replacingStoppedClock;
    this.repairStep = this.replacingStoppedClock ? 0 : 1;
    return false;
  }

  noteHidden(snapshot) {
    if (!this.active) return;
    const current = normalizeSnapshot(snapshot);
    this.hiddenSnapshot = current;
    this.beginRecovery(current, 'background');
  }

  noteForeground(snapshot) {
    if (!this.active) return { discontinuity: false, rebuild: false };
    const current = normalizeSnapshot(snapshot);
    const hidden = this.hiddenSnapshot;
    this.hiddenSnapshot = null;

    // A sustained worklet input gap is already positive capture-failure
    // evidence. Hidden pages defer rebuilding, but foregrounding must consume
    // that existing authority immediately rather than wait for the next
    // sustained-gap report.
    let discontinuity = this.inputGapActive;
    if (hidden) {
      const hiddenForMs = Math.max(0, current.nowMs - hidden.nowMs);
      // Hidden capture can advance briefly and then stall for seconds. Comparing
      // only the hide/foreground cursors would treat that as continuous and
      // splice later PCM onto the old sample generation. `observe()` records
      // every real sample advance (including while hidden), so freshness of the
      // last progress is the continuity evidence we actually need here.
      const stalledForMs = Math.max(0, current.nowMs - this.lastSampleProgressAtMs);
      discontinuity = discontinuity || (
        hiddenForMs >= this.hiddenDiscontinuityMs
        && stalledForMs >= this.hiddenDiscontinuityMs
      );
    }

    this.beginRecovery(current, 'foreground');
    return {
      discontinuity,
      rebuild: discontinuity && !current.inputMuted && this.claimRebuild(),
    };
  }

  noteProcessorError(snapshot) {
    if (!this.active) {
      return { rebuild: false, inFlight: false, exhausted: false, reason: null };
    }
    if (this.rebuildRequested) {
      return { rebuild: false, inFlight: true, exhausted: false, reason: null };
    }

    const current = normalizeSnapshot(snapshot);
    this.beginRecovery(current, 'processor-error');
    const rebuild = this.claimRebuild();
    return {
      rebuild,
      inFlight: false,
      exhausted: !rebuild && this.rebuildBudgetSpent,
      reason: rebuild ? 'processor-error' : null,
    };
  }

  noteGraphRebuilt(snapshot) {
    if (!this.active) return;
    // The physical graph replacement completed, so the in-flight request is
    // clear. Its action budget stays spent until fresh real PCM from this
    // replacement graph proves recovery; otherwise old-graph PCM racing the
    // replacement could accidentally rearm another generation advance.
    this.rebuildRequested = false;
    this.rebuildBudgetSpent = true;
    this.repairStep = Math.max(this.repairStep, 1);
    // input-gap evidence is graph-scoped. A replacement worklet starts a new
    // observation generation and must earn recovery from its own fresh PCM.
    this.inputGapActive = false;
    this.beginRecovery(snapshot, 'graph-rebuild');
  }

  noteInputGap(snapshot, { recovered = false } = {}) {
    if (!this.active) return { rebuild: false, recovered: false, reason: null };
    const current = normalizeSnapshot(snapshot);

    if (recovered) {
      const wasActive = this.inputGapActive;
      this.inputGapActive = false;
      return { rebuild: false, recovered: wasActive, reason: null };
    }

    if (!this.inputGapActive) {
      this.inputGapActive = true;
      this.beginRecovery(current, 'input-gap');
    }

    const rebuild = canDeliver(current) && this.claimRebuild();

    return {
      rebuild,
      recovered: false,
      reason: rebuild ? 'input-gap' : null,
    };
  }

  status() {
    return {
      active: this.active,
      recovering: this.recovering,
      recoveryReason: this.recoveryReason,
      rebuildRequested: this.rebuildRequested,
      rebuildBudgetSpent: this.rebuildBudgetSpent,
      inputGapActive: this.inputGapActive,
    };
  }

  /**
   * `mayRebuild: false` is for a caller that acts on `recovered` only. Claiming
   * a rebuild spends it, so one that nobody carries out leaves the session with
   * no repair at all.
   */
  observe(snapshot, { freshPcm = false, mayRebuild = true } = {}) {
    const current = normalizeSnapshot(snapshot);
    if (!this.active) {
      return { resume: false, rebuild: false, recovered: false };
    }

    const contextAdvanced = current.contextTime > this.lastContextTime;
    const sampleAdvanced = current.sampleCursor > this.lastSampleCursor;
    // Once the worklet has positively reported a sustained source gap, its
    // silence padding is timeline continuity, not microphone liveness.
    const sourceProgress = !this.inputGapActive && (sampleAdvanced || freshPcm);
    if (sourceProgress) this.lastSampleProgressAtMs = current.nowMs;
    // Padding is no voice, but it does show that the context runs. Time the
    // phone took the audio away for is not the capture's silence either.
    const deliverable = canDeliver(current);
    if (sampleAdvanced || freshPcm || !deliverable) this.silentSinceMs = current.nowMs;
    this.stoppedClockMs = contextAdvanced
      ? 0
      : this.stoppedClockMs + Math.min(MAX_CLOCK_STEP_MS, Math.max(0, current.nowMs - this.lastObservedAtMs));
    this.lastObservedAtMs = current.nowMs;

    let recovered = false;
    if (
      this.recovering
      && !this.inputGapActive
      // A rebuild decision schedules graph replacement asynchronously. PCM
      // from the graph being retired is not evidence about its replacement.
      && !this.rebuildRequested
      && freshPcm
      && current.contextTime > this.recoveryContextTime
      && current.sampleCursor > this.recoverySampleCursor
    ) {
      this.recovering = false;
      this.recoveryReason = null;
      this.rebuildRequested = false;
      this.rebuildBudgetSpent = false;
      this.recoveredAtMs = current.nowMs;
      recovered = true;
    }
    // One chunk shows that the capture is back, not that it stays.
    if (!this.recovering && sourceProgress && current.nowMs - this.recoveredAtMs >= this.holdAfterMs) {
      this.repairStep = 0;
      this.clockCameBack = false;
    }

    const resume = current.visible
      && (current.contextState === 'suspended' || current.contextState === 'interrupted');

    const silentForMs = current.nowMs - this.silentSinceMs;
    // The clock has stood still since the silence began, for as long as it lasts.
    const clockStopped = this.repairStep === 0 && !this.clockCameBack
      && this.stoppedClockMs > 0 && silentForMs - this.stoppedClockMs <= MAX_CLOCK_STEP_MS;

    const stalledForMs = Math.max(0, current.nowMs - this.lastSampleProgressAtMs);
    // Suspended/interrupted is a resume problem, not proof that rebuilding the
    // worklet will help. Rebuild automatically only after the browser reports
    // a running context while the PCM/sample cursor still fails to move,
    // and not while its clock seems to have stopped with it: a new graph cannot
    // start an output that stopped.
    const rebuild = deliverable
      && (
        this.inputGapActive
        || (!sampleAdvanced && !clockStopped && stalledForMs >= this.stallAfterMs && this.repairStep === 0)
      )
      && mayRebuild
      && this.claimRebuild();

    // A new graph runs on the same AudioContext. If the capture is silent again
    // before the last repair has held, the context is replaced, or at once if its
    // clock has stood still all along. If that does not help either, the page has
    // nothing left to try without a press from the singer.
    const mayRepair = deliverable && !this.rebuildRequested && !this.busy();
    const exhausted = mayRepair
      && this.repairStep === 2
      && silentForMs >= this.giveUpAfterMs;
    const replaceContext = mayRepair
      && (this.repairStep === 1 || (clockStopped && this.stoppedClockMs >= this.stallAfterMs))
      && silentForMs >= this.stallAfterMs;
    if (replaceContext) {
      this.replacingStoppedClock = clockStopped;
      // In flight until noteGraphRebuilt() reports the new context's graph.
      this.rebuildRequested = true;
      this.repairStep = 2;
    }
    this.lastContextTime = current.contextTime;
    this.lastSampleCursor = current.sampleCursor;

    return {
      resume,
      rebuild,
      recovered,
      contextAdvanced,
      sampleAdvanced,
      stalledForMs,
      // For Relay's journal, where a stopped clock tells a stuck AudioContext
      // from a microphone that gives a running one nothing.
      reason: rebuild ? (this.inputGapActive ? 'input-gap' : 'pcm-stall')
        : replaceContext ? (clockStopped ? 'context-clock-stopped' : 'context-silent')
          : null,
      replaceContext,
      exhausted,
    };
  }
}
