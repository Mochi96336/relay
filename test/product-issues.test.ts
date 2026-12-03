import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  buildProductIssues,
  type ProductIssueFacts,
} from '../src/product-issues.js';
import { buildProductViewModel, type ProductViewModelInput } from '../src/product-view-model.js';
import { buildReadiness, type ReadinessInput } from '../src/readiness.js';

const HEALTHY_ISSUES: ProductIssueFacts = {
  routeMode: 'robot',
  backing: { connected: true, streaming: true, robot: true },
  robotSourceConnected: true,
  songClockSeverity: null,
  mic: { ownerId: 'participant-a', state: 'live' },
  takeLifecycle: 'idle',
  performanceActive: true,
  timingState: 'aligned',
};

const READY: ReadinessInput = {
  routeMode: 'robot',
  backingConnected: true,
  backingStreaming: true,
  backingSampleRate: 48_000,
  backingIsRobot: true,
  micConnected: true,
  micStreaming: true,
  micFlowObserved: true,
  robotSourceConnected: true,
  sessionActive: true,
  timelineConnected: true,
  timelineState: 1,
  playerOffsetMs: 12,
  playerOffsetFresh: true,
  calibrationState: 'complete',
  calibrationValid: true,
  calibrationStale: false,
  calibrationKind: 'boot-probe',
  probeCorrelation: { mic: 0.8, backing: 0.9 },
  bootCalibration: { advanceMs: 20 },
};

function productInput(readinessInput: ReadinessInput = READY): ProductViewModelInput {
  return {
    readiness: buildReadiness(readinessInput),
    participantCount: 1,
    micOwnerId: 'participant-a',
    micOwnerNickname: 'Alice',
    roomSong: {
      videoId: 'abcdefghijk',
      connected: true,
      clockAgeMs: 0,
      state: 1,
      handoffState: 'idle',
    },
    take: {
      lifecycle: 'idle',
      takeId: null,
      qualityVerdict: null,
    },
    timing: {
      timingMode: 'acoustic-calibration',
      calibrationState: 'complete',
      calibrationStale: false,
      alignmentClamped: false,
      requiresRobotPlayerDelta: true,
      robotDeltaFresh: true,
    },
  };
}

describe('product issue contract', () => {
  test('healthy product facts have no issues', () => {
    assert.deepEqual(buildProductIssues(HEALTHY_ISSUES), []);
  });

  test('keeps independent room failures instead of collapsing everything into one attention flag', () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      backing: { connected: false, streaming: false, robot: false },
      robotSourceConnected: false,
    });

    assert.deepEqual(issues.map((issue) => issue.code), [
      'robot-audio-unavailable',
      'robot-player-unavailable',
    ]);
    assert.deepEqual(issues[0], {
      code: 'robot-audio-unavailable',
      scope: 'robot',
      severity: 'critical',
      cause: 'backing-unavailable',
      affects: ['song', 'recording'],
      recovery: 'host-service',
    });
    assert.equal(issues[1].cause, 'robot-source-unavailable');
  });

  test('a Song waiting for its first backing route is not mislabeled as a disconnect', () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      routeMode: 'song',
      backing: { connected: false, streaming: false, robot: false },
      robotSourceConnected: false,
    });

    assert.deepEqual(issues, [{
      code: 'audio-unavailable',
      scope: 'audio',
      severity: 'critical',
      cause: 'backing-not-ready',
      affects: ['song', 'recording'],
      recovery: 'automatic',
    }]);
  });

  test('a Robot source may arm before its first Robot backing socket is ready', () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      backing: { connected: false, streaming: false, robot: false },
      robotSourceConnected: true,
    });

    assert.deepEqual(issues, [{
      code: 'robot-audio-unavailable',
      scope: 'robot',
      severity: 'critical',
      cause: 'backing-not-ready',
      affects: ['song', 'recording'],
      recovery: 'automatic',
    }]);
  });

  test('missing song progress reports timing uncertainty with a playback-page check', () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      songClockSeverity: 'warning',
    });

    assert.deepEqual(issues, [{
      code: 'song-clock-unavailable',
      scope: 'timing',
      severity: 'warning',
      cause: 'song-clock-unavailable',
      affects: ['timing'],
      recovery: 'check-playback',
    }]);
  });

  test('critical missing song progress declares the new-recording restriction without song impact', () => {
    const issue = buildProductIssues({ ...HEALTHY_ISSUES, songClockSeverity: 'critical' })[0];
    assert.equal(issue.scope, 'timing');
    assert.deepEqual(issue.affects, ['timing', 'recording']);
    assert.equal(issue.recovery, 'check-playback');
  });

  test('surfaces recent Mic input clipping as a non-blocking input-adjustment warning', () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: {
        ownerId: 'participant-a',
        state: 'live',
        inputClipping: true,
      },
    });

    assert.deepEqual(issues, [{
      code: 'mic-input-clipping',
      scope: 'mic',
      severity: 'warning',
      cause: 'mic-input-clipping',
      affects: ['voice', 'recording'],
      recovery: 'adjust-input',
    }]);

    const input = productInput();
    input.micInputClipping = true;
    const model = buildProductViewModel(input);
    assert.equal(model.health, 'degraded');
    assert.equal(model.attention?.code, 'mic-input-clipping');
    assert.equal(model.actions.canStartTake, true, 'input clipping warns but does not block a recording');
  });

  test('does not let clipping hide a stronger Mic transport failure', () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: {
        ownerId: 'participant-a',
        state: 'interrupted',
        inputClipping: true,
      },
    });
    assert.deepEqual(issues.map((issue) => issue.code), ['mic-audio-stalled']);
  });

  test('a Mic held up by audio still in transit is the network, and recovers by itself', () => {
    for (const mic of [
      { state: 'interrupted' as const, arriving: true },
      { state: 'interrupted' as const, arriving: false },
      { state: 'live' as const, audibilityDegraded: true },
    ]) {
      const issues = buildProductIssues({
        ...HEALTHY_ISSUES,
        mic: { ownerId: 'participant-a', ...mic, inTransit: true },
      });
      assert.deepEqual(
        issues.map(({ code, cause, recovery }) => ({ code, cause, recovery })),
        [{ code: 'mic-audio-stalled', cause: 'mic-uplink-delayed', recovery: 'automatic' }],
        JSON.stringify(mic),
      );
    }
    const behind = buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: { ownerId: 'participant-a', state: 'interrupted', arriving: true, inTransit: false },
    });
    assert.deepEqual(
      behind.map(({ cause, recovery }) => ({ cause, recovery })),
      [{ cause: 'mic-timeline-behind', recovery: 'retry-mic' }],
      'without audio in transit, a Mic behind the mix is still a capture to retry',
    );
  });

  test('a narrowband Mic is reported for what it is, after the gain advice and without a recovery', () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: { ownerId: 'participant-a', state: 'live', narrowband: true, levelWarning: 'too-quiet' },
    });
    assert.deepEqual(issues.map(({ code, recovery }) => ({ code, recovery })), [
      { code: 'mic-too-quiet', recovery: 'raise-mic-gain' },
      { code: 'mic-narrowband', recovery: 'none' },
    ]);
    assert.deepEqual(buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: { ownerId: 'participant-a', state: 'interrupted', narrowband: true },
    }).map(({ code }) => code).includes('mic-narrowband'), false, 'only while the Mic is live');

    const input = productInput();
    input.micNarrowbandHz = 8_000;
    const model = buildProductViewModel(input);
    assert.ok(model.issues.some((issue) => issue.code === 'mic-narrowband'));
    assert.equal(model.actions.canStartTake, true, 'it does not block a recording');
  });

  test("the second Mic's own reports become its issues, after the owner's, only while its audio is connected", () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: { ownerId: 'participant-a', state: 'live', inputClipping: true },
      secondaryMic: { connected: true, inputClipping: true, narrowband: true },
    });
    assert.deepEqual(issues.map(({ code, subject }) => ({ code, subject })), [
      { code: 'mic-input-clipping', subject: undefined },
      { code: 'mic-input-clipping', subject: 'secondary' },
      { code: 'mic-narrowband', subject: 'secondary' },
    ]);
    assert.deepEqual(buildProductIssues({
      ...HEALTHY_ISSUES,
      secondaryMic: { connected: false, inputClipping: true, narrowband: true },
    }), [], 'a B whose audio has not connected reports nothing yet');
  });

  test("the second Mic's gain advice is its own, and the duet's balance speaks only without level advice", () => {
    const codes = (secondaryMic: object, mic: object = {}) => buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: { ownerId: 'participant-a', state: 'live', ...mic },
      secondaryMic: { connected: true, ...secondaryMic },
    }).map(({ code, cause, recovery, subject }) => ({ code, cause, recovery, subject }));
    assert.deepEqual(codes({ levelWarning: 'too-quiet' }), [
      { code: 'mic-too-quiet', cause: 'mic-too-quiet', recovery: 'raise-secondary-gain', subject: 'secondary' },
    ]);
    assert.deepEqual(codes({ levelWarning: 'too-loud', inputClipping: true }).map(({ code }) => code),
      ['mic-input-clipping'], 'a flattened input is not something gain fixes');
    assert.deepEqual(codes({ balance: 'secondary-quieter' }), [
      { code: 'duet-unbalanced', cause: 'duet-secondary-quieter', recovery: 'raise-secondary-gain', subject: undefined },
    ]);
    assert.deepEqual(codes({ balance: 'secondary-louder' })[0].recovery, 'lower-secondary-gain');
    assert.deepEqual(codes({ balance: 'secondary-quieter', levelWarning: 'too-quiet' }).map(({ code }) => code),
      ['mic-too-quiet'], "B's own level advice already says it");
    assert.deepEqual(codes({ balance: 'secondary-louder' }, { levelWarning: 'too-quiet' }).map(({ code, subject }) => [code, subject]),
      [['mic-too-quiet', undefined]], "so does the main Mic's");
  });

  test('surfaces Mic level as a non-blocking gain warning', () => {
    for (const [levelWarning, code, recovery] of [
      ['too-loud', 'mic-too-loud', 'lower-mic-gain'],
      ['too-quiet', 'mic-too-quiet', 'raise-mic-gain'],
    ] as const) {
      const issues = buildProductIssues({
        ...HEALTHY_ISSUES,
        mic: { ownerId: 'participant-a', state: 'live', levelWarning },
      });
      assert.deepEqual(issues, [{
        code,
        scope: 'mic',
        severity: 'warning',
        cause: code,
        affects: ['voice', 'recording'],
        recovery,
      }]);

      const input = productInput();
      input.micLevelWarning = levelWarning;
      const model = buildProductViewModel(input);
      assert.equal(model.health, 'degraded');
      assert.equal(model.attention?.code, code);
      assert.equal(model.actions.canStartTake, true, 'a level warning does not block a recording');
    }
  });

  test('does not give gain advice a lower gain cannot follow or a stalled Mic cannot use', () => {
    const clipping = buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: { ownerId: 'participant-a', state: 'live', inputClipping: true, levelWarning: 'too-loud' },
    });
    assert.deepEqual(clipping.map((issue) => issue.code), ['mic-input-clipping']);

    const stalled = buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: { ownerId: 'participant-a', state: 'live', audibilityDegraded: true, levelWarning: 'too-quiet' },
    });
    assert.deepEqual(stalled.map((issue) => issue.code), ['mic-audio-stalled']);

    const input = productInput();
    input.micOwnerId = null;
    input.micLevelWarning = 'too-quiet';
    assert.equal(
      buildProductViewModel(input).issues.some((issue) => issue.scope === 'mic'),
      false,
      'no live Mic, no level warning',
    );
  });

  test('describes cause, impact and recovery for concurrent user-visible warnings', () => {
    const issues = buildProductIssues({
      ...HEALTHY_ISSUES,
      mic: { ownerId: 'participant-a', state: 'interrupted' },
      takeLifecycle: 'failed',
      timingState: 'stale',
    });

    assert.deepEqual(issues.map((issue) => issue.code), [
      'mic-audio-stalled',
      'take-failed',
      'timing-recovering',
    ]);
    assert.deepEqual(issues[0].affects, ['voice', 'recording']);
    assert.equal(issues[0].recovery, 'retry-mic');
    assert.equal(issues[1].recovery, 'retry-recording');
    assert.equal(issues[2].cause, 'timing-stale');
    assert.equal(issues[2].recovery, 'recalibrate');
  });

  test('frontier-limited timing asks to retry Mic while a pure clamp asks to recalibrate', () => {
    const bufferClamp = buildProductIssues({
      ...HEALTHY_ISSUES,
      timingState: 'clamped',
    });
    assert.equal(bufferClamp.at(-1)?.code, 'timing-clamped');
    assert.equal(bufferClamp.at(-1)?.recovery, 'recalibrate');

    const frontierClamp = buildProductIssues({
      ...HEALTHY_ISSUES,
      timingState: 'clamped',
      timingFrontierCorrectionActive: true,
    });
    assert.equal(frontierClamp.at(-1)?.code, 'timing-clamped');
    assert.equal(frontierClamp.at(-1)?.cause, 'mic-frontier-lagging');
    assert.equal(frontierClamp.at(-1)?.recovery, 'retry-mic');
  });

  test('ProductViewModel carries frontier recovery evidence into the timing issue', () => {
    const input = productInput();
    input.timing.alignmentClamped = true;
    input.timing.frontierCorrectionActive = true;
    const model = buildProductViewModel(input);

    assert.equal(model.timing.state, 'clamped');
    assert.equal(model.issues.at(-1)?.code, 'timing-clamped');
    assert.equal(model.issues.at(-1)?.cause, 'mic-frontier-lagging');
    assert.equal(model.issues.at(-1)?.recovery, 'retry-mic');
  });

  test('ProductStatus exposes rich issues while attention preserves the legacy three-field shape', () => {
    const model = buildProductViewModel(productInput({
      ...READY,
      backingConnected: false,
      backingStreaming: false,
      robotSourceConnected: false,
    }));

    assert.equal(model.health, 'blocked');
    assert.equal(model.issues.length, 2);
    assert.deepEqual(model.attention, {
      code: 'robot-audio-unavailable',
      scope: 'robot',
      severity: 'critical',
    });
    assert.equal(model.issues[0].cause, 'backing-unavailable');
    assert.equal(model.issues[1].code, 'robot-player-unavailable');
  });
});

describe('a video the Robot cannot play', () => {
  test('is a critical Song issue whose recovery is another upload', () => {
    const issues = buildProductIssues({ ...HEALTHY_ISSUES, robotVideoUnplayable: true });
    assert.deepEqual(issues, [{
      code: 'robot-player-unavailable',
      scope: 'robot',
      severity: 'critical',
      cause: 'robot-video-unplayable',
      affects: ['song', 'recording'],
      recovery: 'change-song',
    }]);
  });

  test('yields to a Robot that is not there at all, and means nothing off the Robot route', () => {
    const missing = buildProductIssues({
      ...HEALTHY_ISSUES,
      robotSourceConnected: false,
      robotVideoUnplayable: true,
    });
    assert.deepEqual(
      missing.filter((issue) => issue.code === 'robot-player-unavailable').map((issue) => issue.cause),
      ['robot-source-unavailable'],
    );

    const legacy = buildProductIssues({ ...HEALTHY_ISSUES, routeMode: 'legacy', robotVideoUnplayable: true });
    assert.ok(!legacy.some((issue) => issue.cause === 'robot-video-unplayable'));
  });
});

describe('product status names a second singer', () => {
  test('a joined B rides on room.duet, and nothing is added without one', () => {
    const duet = { secondaryId: 'participant-b', secondaryNickname: 'Bea', state: 'aligning' as const };
    const withDuet = buildProductViewModel({ ...productInput(), duet });
    assert.deepEqual(withDuet.room.duet, duet);
    assert.notEqual(withDuet.room.duet, duet, 'a copy, not the server-owned object');

    const without = buildProductViewModel(productInput());
    assert.equal('duet' in without.room, false, 'N=1 product status keeps its exact shape');
    const noOwner = buildProductViewModel({ ...productInput(), micOwnerId: null, duet });
    assert.equal('duet' in noOwner.room, false, 'no second singer without a Mic owner');
  });
});
