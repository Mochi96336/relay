import type { MicLevelWarning } from './mic-level-monitor.js';
import type { RoomMicState } from './room-domain.js';
import type { TakeLifecycle } from './take-session.js';

export type ProductIssueCode =
  | 'audio-unavailable'
  | 'robot-audio-unavailable'
  | 'robot-route-invalid'
  | 'robot-player-unavailable'
  | 'song-clock-unavailable'
  | 'mic-reconnecting'
  | 'mic-audio-stalled'
  | 'mic-input-clipping'
  | 'mic-too-loud'
  | 'mic-too-quiet'
  | 'mic-narrowband'
  /** The two singers of a duet far apart in the mix. */
  | 'duet-unbalanced'
  | 'timing-recovering'
  | 'timing-clamped'
  | 'take-failed';

/** Compatibility name for consumers that still render only the highest-priority issue. */
export type ProductAttentionCode = ProductIssueCode;

export type ProductIssueCause =
  | 'backing-not-ready'
  | 'backing-unavailable'
  | 'backing-stalled'
  | 'backing-route-mismatch'
  | 'robot-source-unavailable'
  | 'robot-video-unplayable'
  | 'song-clock-unavailable'
  | 'mic-transport-disconnected'
  | 'mic-audio-stalled'
  | 'mic-audio-intermittent'
  | 'mic-timeline-behind'
  | 'mic-uplink-delayed'
  | 'mic-input-clipping'
  | 'mic-too-loud'
  | 'mic-too-quiet'
  /** The Mic carries nothing above 8 kHz (or 4 kHz), as a headset in call mode. */
  | 'mic-narrowband'
  | 'duet-secondary-quieter'
  | 'duet-secondary-louder'
  | 'timing-calibrating'
  | 'timing-fallback'
  /** Falling back because the Mic never heard the boot chime (headphones, low speaker volume). */
  | 'timing-probe-unheard'
  | 'timing-stale'
  | 'timing-clamped'
  | 'mic-frontier-lagging'
  | 'recording-failed';

export type ProductImpact = 'song' | 'voice' | 'recording' | 'timing';

export type ProductRecovery =
  | 'automatic'
  | 'check-playback'
  | 'retry-mic'
  | 'adjust-input'
  | 'lower-mic-gain'
  | 'raise-mic-gain'
  | 'retry-recording'
  | 'recalibrate'
  /** Audible probe playback waits until the Take ends. */
  | 'recalibrate-after-take'
  /** Realign helps only through speakers; with headphones the estimate stays. */
  | 'recalibrate-speaker'
  | 'host-service'
  | 'change-song'
  /** Reported for what it is; nothing in the room changes it. */
  | 'none'
  /** The second Mic's singer moves their own gain, on their own page. */
  | 'raise-secondary-gain'
  | 'lower-secondary-gain';

export type ProductIssue = {
  code: ProductIssueCode;
  scope: 'audio' | 'robot' | 'song' | 'mic' | 'timing' | 'take';
  severity: 'warning' | 'critical';
  cause: ProductIssueCause;
  affects: ProductImpact[];
  recovery: ProductRecovery;
  /** The second Mic's (Choir B's), rather than the Mic owner's. Absent for everything else. */
  subject?: 'secondary';
};

/**
 * Legacy compatibility surface. Keep this exact three-field shape while richer
 * product UI moves to `issues[]`.
 */
export type ProductAttention = {
  code: ProductAttentionCode;
  scope: ProductIssue['scope'];
  severity: ProductIssue['severity'];
};

export type ProductIssueFacts = {
  routeMode: 'idle' | 'song' | 'legacy' | 'robot';
  backing: {
    connected: boolean;
    streaming: boolean;
    robot: boolean;
  };
  robotSourceConnected: boolean;
  /** The Robot's player reported that it cannot play the room's current video. */
  robotVideoUnplayable?: boolean;
  songClockSeverity: 'warning' | 'critical' | null;
  mic: {
    ownerId: string | null;
    state: RoomMicState;
    /** Browser bounded media recovery exhausted while server PCM can still trickle. */
    mediaRecoveryDegraded?: boolean;
    /** Mic PCM is still arriving, whether or not the mix can place it. */
    arriving?: boolean;
    /** A flat-topped raw-input run occurred in the latest accepted uplink-health interval. */
    inputClipping?: boolean;
    /** The live Mic carries nothing above 8 kHz (or 4 kHz). */
    narrowband?: boolean;
    /**
     * The live Mic has been failing to reach the mix for a sustained stretch:
     * too little PCM arriving, holes where the mix reads, or exact digital
     * silence. The room Mic state stays live; this is its audible quality.
     */
    audibilityDegraded?: boolean;
    /** Captured audio is in transit beyond ordinary delay: the network, not the capture. */
    inTransit?: boolean;
    /** Sustained heavy limiting, or a post-gain peak too low to hear over the song. */
    levelWarning?: MicLevelWarning | null;
  };
  /** The second Mic (Choir B), from its own page's reports; absent without one. */
  secondaryMic?: {
    /** B's audio is connected to the room. */
    connected: boolean;
    inputClipping?: boolean;
    narrowband?: boolean;
    /** B's gain advice, judged as the main Mic's. */
    levelWarning?: MicLevelWarning | null;
    /** A and B far apart while both sing. */
    balance?: 'secondary-quieter' | 'secondary-louder' | null;
  };
  takeLifecycle: TakeLifecycle;
  audibleProbeRequired?: boolean;
  performanceActive: boolean;
  timingState: 'idle' | 'calibrating' | 'aligned' | 'fallback' | 'stale' | 'clamped';
  /** The serving alignment is being held back by the live Mic frontier, not only by buffer affordability. */
  timingFrontierCorrectionActive?: boolean;
  /** The last boot measurement ended because the Mic never heard its chime. */
  timingProbeUnheard?: boolean;
};

/** Audible probes wait for recording; passive content measurement remains available. */
function recalibrateRecovery(facts: ProductIssueFacts): ProductRecovery {
  return facts.audibleProbeRequired === true && (facts.takeLifecycle === 'recording' || facts.takeLifecycle === 'finalizing')
    ? 'recalibrate-after-take'
    : 'recalibrate';
}

function hostIssues(facts: ProductIssueFacts) {
  const issues: ProductIssue[] = [];
  if (facts.routeMode === 'idle') return issues;

  if (!facts.backing.connected) {
    const waitingForRoute = facts.routeMode === 'song'
      || (
        facts.routeMode === 'robot'
        && facts.robotSourceConnected
        && !facts.backing.robot
      );
    issues.push({
      code: facts.routeMode === 'robot' ? 'robot-audio-unavailable' : 'audio-unavailable',
      scope: facts.routeMode === 'robot' ? 'robot' : 'audio',
      severity: 'critical',
      // `song` has no concrete backing route yet. Likewise a Robot source can
      // arm the route before its first Robot backing socket registers. In both
      // cases a false `connected` bit means "not ready", not "disconnected".
      // Once Robot identity (or legacy grace) has been established, absence is
      // an actual unavailable route instead of normal startup.
      cause: waitingForRoute ? 'backing-not-ready' : 'backing-unavailable',
      affects: ['song', 'recording'],
      recovery: waitingForRoute ? 'automatic' : 'host-service',
    });
  } else if (!facts.backing.streaming) {
    issues.push({
      code: facts.routeMode === 'robot' ? 'robot-audio-unavailable' : 'audio-unavailable',
      scope: facts.routeMode === 'robot' ? 'robot' : 'audio',
      severity: 'critical',
      cause: 'backing-stalled',
      affects: ['song', 'recording'],
      recovery: 'automatic',
    });
  }

  if (facts.routeMode === 'robot' && facts.backing.connected && !facts.backing.robot) {
    issues.push({
      code: 'robot-route-invalid',
      scope: 'robot',
      severity: 'critical',
      cause: 'backing-route-mismatch',
      affects: ['song', 'recording'],
      recovery: 'host-service',
    });
  }

  if (facts.routeMode === 'robot' && !facts.robotSourceConnected) {
    issues.push({
      code: 'robot-player-unavailable',
      scope: 'robot',
      severity: 'critical',
      // Availability is observable; whether it ever connected is not.
      cause: 'robot-source-unavailable',
      affects: ['song', 'recording'],
      recovery: 'host-service',
    });
  } else if (facts.routeMode === 'robot' && facts.robotVideoUnplayable === true) {
    // The Robot is there but its player refuses this video: region-restricted,
    // removed or not embeddable. The room hears no Song, and before this the
    // only trace was a stale timing delta. Another upload usually plays.
    issues.push({
      code: 'robot-player-unavailable',
      scope: 'robot',
      severity: 'critical',
      cause: 'robot-video-unplayable',
      affects: ['song', 'recording'],
      recovery: 'change-song',
    });
  }

  return issues;
}

/**
 * Converts already-derived product facts into issues a normal UI can explain
 * without reading readiness snapshots or diagnostics evidence.
 *
 * Ordering is intentional: infrastructure/room continuity first, then song,
 * Mic, recording and finally timing. Legacy `attention` consumers receive a
 * three-field projection of the first issue while richer surfaces render all
 * issues directly.
 */
export function buildProductIssues(facts: ProductIssueFacts): ProductIssue[] {
  const issues = hostIssues(facts);

  if (facts.songClockSeverity) {
    issues.push({
      code: 'song-clock-unavailable',
      scope: 'timing',
      severity: facts.songClockSeverity,
      // The product model knows current clock availability and age, but not
      // whether a playback holder ever established the clock in this lifecycle.
      cause: 'song-clock-unavailable',
      // Missing observations establish timing uncertainty, not inaudible media.
      affects: facts.songClockSeverity === 'critical' ? ['timing', 'recording'] : ['timing'],
      recovery: 'check-playback',
    });
  }

  if (
    facts.mic.ownerId !== null
    && (
      facts.mic.state === 'interrupted'
      || (facts.mic.state === 'live' && facts.mic.mediaRecoveryDegraded === true)
    )
  ) {
    issues.push({
      code: 'mic-audio-stalled',
      scope: 'mic',
      severity: 'warning',
      // An interrupted Mic whose PCM still arrives has fallen behind the live
      // mix rather than stopped; saying "stopped arriving" sent people to the
      // network. A fresh capture re-anchors it, so the recovery is the same.
      // Audio still in transit is the network's: the voice returns on time
      // once it gets through, and a new capture would not get it there sooner.
      cause: facts.mic.inTransit === true
        ? 'mic-uplink-delayed'
        : facts.mic.state === 'interrupted' && facts.mic.arriving === true
          ? 'mic-timeline-behind'
          : 'mic-audio-stalled',
      affects: ['voice', 'recording'],
      recovery: facts.mic.inTransit === true ? 'automatic' : 'retry-mic',
    });
  } else if (
    facts.mic.ownerId !== null
    && facts.mic.state === 'live'
    && facts.mic.audibilityDegraded === true
  ) {
    // Without this the UI called a Mic live while the room heard almost none
    // of it: sparse PCM keeps the room Mic state live by design.
    issues.push({
      code: 'mic-audio-stalled',
      scope: 'mic',
      severity: 'warning',
      cause: facts.mic.inTransit === true ? 'mic-uplink-delayed' : 'mic-audio-intermittent',
      affects: ['voice', 'recording'],
      recovery: facts.mic.inTransit === true ? 'automatic' : 'retry-mic',
    });
  } else if (facts.mic.ownerId !== null && facts.mic.state === 'reconnecting') {
    issues.push({
      code: 'mic-reconnecting',
      scope: 'mic',
      severity: 'warning',
      cause: 'mic-transport-disconnected',
      affects: ['voice', 'recording'],
      recovery: 'automatic',
    });
  }

  if (
    facts.mic.ownerId !== null
    && facts.mic.state === 'live'
    && facts.mic.mediaRecoveryDegraded !== true
    && facts.mic.inputClipping === true
  ) {
    issues.push({
      code: 'mic-input-clipping',
      scope: 'mic',
      severity: 'warning',
      cause: 'mic-input-clipping',
      affects: ['voice', 'recording'],
      // The waveform is already flat before Relay software gain. Reconnecting
      // or lowering Relay Mic gain cannot restore those clipped peaks.
      recovery: 'adjust-input',
    });
  }

  // Gain advice only means something for a Mic that is otherwise healthy: a
  // stalled Mic is quiet for a reason gain cannot fix, and a clipping input is
  // already flat before Relay gain, so lowering it cannot restore the peaks.
  if (
    facts.mic.ownerId !== null
    && facts.mic.state === 'live'
    && facts.mic.levelWarning
    && !issues.some((issue) => issue.scope === 'mic')
  ) {
    const tooLoud = facts.mic.levelWarning === 'too-loud';
    issues.push({
      code: tooLoud ? 'mic-too-loud' : 'mic-too-quiet',
      scope: 'mic',
      severity: 'warning',
      cause: tooLoud ? 'mic-too-loud' : 'mic-too-quiet',
      affects: ['voice', 'recording'],
      recovery: tooLoud ? 'lower-mic-gain' : 'raise-mic-gain',
    });
  }

  // Last among the Mic's issues: it is how this Mic sounds, not something
  // going wrong now, and it must not hold back the gain advice above.
  if (facts.mic.ownerId !== null && facts.mic.state === 'live' && facts.mic.narrowband === true) {
    issues.push({
      code: 'mic-narrowband',
      scope: 'mic',
      severity: 'warning',
      cause: 'mic-narrowband',
      affects: ['voice', 'recording'],
      recovery: 'none',
    });
  }

  // The second Mic, from what B's own page reports: after everything of the
  // Mic owner's, so it never takes the place of the owner's own attention.
  const secondary = facts.secondaryMic;
  if (secondary?.connected) {
    if (secondary.inputClipping) {
      issues.push({
        code: 'mic-input-clipping', scope: 'mic', severity: 'warning', cause: 'mic-input-clipping',
        affects: ['voice', 'recording'], recovery: 'adjust-input', subject: 'secondary',
      });
    }
    // Gain advice, as the main Mic's: only for a B whose input is otherwise
    // fine, since a flattened input is not something gain can fix.
    if (secondary.levelWarning && !secondary.inputClipping) {
      const tooLoud = secondary.levelWarning === 'too-loud';
      issues.push({
        code: tooLoud ? 'mic-too-loud' : 'mic-too-quiet', scope: 'mic', severity: 'warning',
        cause: tooLoud ? 'mic-too-loud' : 'mic-too-quiet', affects: ['voice', 'recording'],
        // B moves B's own gain, on B's page.
        recovery: tooLoud ? 'lower-secondary-gain' : 'raise-secondary-gain', subject: 'secondary',
      });
    }
    if (secondary.narrowband) {
      issues.push({
        code: 'mic-narrowband', scope: 'mic', severity: 'warning', cause: 'mic-narrowband',
        affects: ['voice', 'recording'], recovery: 'none', subject: 'secondary',
      });
    }
    // The balance says the same as a level warning on either Mic when one is
    // raised; only otherwise does it speak.
    if (secondary.balance && !secondary.levelWarning && !facts.mic.levelWarning) {
      const quieter = secondary.balance === 'secondary-quieter';
      issues.push({
        code: 'duet-unbalanced', scope: 'mic', severity: 'warning',
        cause: quieter ? 'duet-secondary-quieter' : 'duet-secondary-louder',
        affects: ['voice', 'recording'],
        recovery: quieter ? 'raise-secondary-gain' : 'lower-secondary-gain',
      });
    }
  }

  if (facts.takeLifecycle === 'failed') {
    issues.push({
      code: 'take-failed',
      scope: 'take',
      severity: 'warning',
      cause: 'recording-failed',
      affects: ['recording'],
      recovery: 'retry-recording',
    });
  }

  if (facts.performanceActive && facts.timingState === 'clamped') {
    issues.push({
      code: 'timing-clamped',
      scope: 'timing',
      severity: 'warning',
      cause: facts.timingFrontierCorrectionActive === true
        ? 'mic-frontier-lagging'
        : 'timing-clamped',
      affects: ['timing', 'recording'],
      // A live frontier correction is capture/runtime damage: recalibrating
      // cannot move the samples that have actually arrived. Restarting the Mic
      // creates a fresh capture epoch and deliberately clears that correction.
      // A pure buffer/calibration clamp still belongs to timing calibration.
      recovery: facts.timingFrontierCorrectionActive === true ? 'retry-mic' : recalibrateRecovery(facts),
    });
  } else if (facts.performanceActive && ['calibrating', 'fallback', 'stale'].includes(facts.timingState)) {
    const probeUnheard = facts.timingState === 'fallback' && facts.timingProbeUnheard === true;
    const cause = facts.timingState === 'calibrating'
      ? 'timing-calibrating'
      : facts.timingState === 'stale'
        ? 'timing-stale'
        : probeUnheard
          ? 'timing-probe-unheard'
          : 'timing-fallback';
    issues.push({
      code: 'timing-recovering',
      scope: 'timing',
      severity: 'warning',
      cause,
      affects: ['timing', 'recording'],
      recovery: facts.timingState === 'calibrating'
        ? 'automatic'
        : probeUnheard && recalibrateRecovery(facts) === 'recalibrate'
          ? 'recalibrate-speaker'
          : recalibrateRecovery(facts),
    });
  }

  return issues;
}
