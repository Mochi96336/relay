import assert from 'node:assert/strict';
import test from 'node:test';

import { AudioSession } from '../src/audio-session.js';
import { CalibrationAlignment, type CalibrationAlignmentHost } from '../src/calibration-alignment.js';
import { CalibrationSession } from '../src/calibration-session.js';
import { TimingRuntime } from '../src/timing-runtime.js';
import type { BootCalibrationResult } from '../src/boot-calibration.js';
import { READ_HEAD_MECHANISM } from './support/read-head-mechanism.js';

function fixture() {
  const state = {
    now: 0, robot: true, probeEnabled: false, bootSettled: true, source: true,
    song: true, deltaFresh: true, deltaEver: true, contentReady: true,
    targetLag: -86.06 as number | null, deltaMs: 40, rate: 1,
    pathDifferenceMs: 120 as number | null, probeMatches: true,
    bootResult: { advanceMs: 160, micLatencyMs: 180, backingLatencyMs: 60, deltaMs: 40, confidence: 0.9 } as BootCalibrationResult | null,
  };
  const context = { sessionGeneration: 1, micGeneration: 2, backingGeneration: 3, sourceGeneration: 4 };
  const timing = new TimingRuntime({ autoCalibrationRetryMs: 100 });
  const measurement = new CalibrationSession({
    sampleRate: 48_000, durationMs: 1_000, timeoutMs: 2_000, context: () => context,
    onSettled: () => timing.syncConfirmedAuthority({ confirmedRevision: measurement.confirmedRevision, hasConfirmedResult: measurement.confirmedResult !== null }),
  });
  // These pin which target the alignment hands the mixer and when; the 200 ms
  // moves below would be jumps under the live walk limit, which
  // audio-session-read-head-policy pins.
  const audio = new AudioSession({ ...READ_HEAD_MECHANISM, sampleRate: 48_000, frameMs: 20, prebufferMs: 400, backingGain: 0.65, retentionMs: 3_000 });
  audio.start(0);
  const reapplied: { lag: number; delta: number }[] = [];
  const diagnostics: { reason: string; previous: number | null; next: number }[] = [];
  const host: CalibrationAlignmentHost = {
    measurement, audio, timing,
    probe: {
      get pathDifferenceMs() { return state.pathDifferenceMs; },
      get calibrationResult() { return state.bootResult; },
      completedContextMatches: () => state.probeMatches,
      reapply: (lag, delta) => {
        reapplied.push({ lag, delta });
        state.bootResult = { ...state.bootResult!, advanceMs: lag, deltaMs: delta };
        timing.markBootProbeAuthority();
        measurement.applyExternalResult({ micLagMs: lag, confidence: 0.9 });
      },
    },
    context: () => context,
    probeContext: () => context,
    route: {
      robotActive: () => state.robot,
      probeTimingActive: () => state.probeEnabled,
      bootSettled: () => state.bootSettled,
      sourceConnected: () => state.source,
    },
    mapping: {
      roomHasSong: () => state.song,
      deltaFresh: () => state.deltaFresh,
      deltaEverEstablished: () => state.deltaEver,
      contentReady: () => state.contentReady,
      deltaMs: () => state.deltaMs,
      playbackRate: () => state.rate,
      contentLiveLag: () => state.targetLag,
    },
    bootReapplied: (reason, previous, next) => diagnostics.push({ reason, previous, next }),
  };
  const alignment = new CalibrationAlignment(150, host, () => state.now);
  function seed(kind: 'content' | 'boot-probe' = 'content', lag = -80) {
    if (kind === 'boot-probe') {
      timing.markBootProbeAuthority();
      measurement.applyExternalResult({ micLagMs: lag, confidence: 0.9 });
    } else {
      timing.markContentAuthority();
      measurement.applyValidatedResult({ micLagMs: lag, confidence: 0.9, segmentLagsMs: [lag], segmentCorrelations: [0.9], micLevelDbfs: -20, backingLevelDbfs: -12 });
    }
  }
  return { state, context, timing, measurement, audio, alignment, reapplied, diagnostics, seed };
}

test('new content revisions reach the mixer while mapping holds retain pending authority', () => {
  const f = fixture();
  f.audio.setAlignment({ calibratedMicLagMs: -131.59 });
  f.seed();
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, -86.06);
  f.state.targetLag = -80;
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.audio.alignment.calibratedMicLagMs, -86.06);
  const firstRevision = f.measurement.confirmedRevision;

  f.seed('content', -60);
  f.state.targetLag = -60;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, -60);
  assert.equal(f.alignment.authority?.revision, firstRevision + 1);

  f.state.contentReady = false;
  f.seed('content', -40);
  f.state.targetLag = -40;
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.alignment.authority?.revision, firstRevision + 1);
  f.state.contentReady = true;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, -40);
  assert.equal(f.alignment.authority?.revision, firstRevision + 2);

  f.state.source = false;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.alignment.authority, null);
  f.state.source = true;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, -40);
});

test('boot to content promotion applies a sub-threshold new authority immediately', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.alignment.sync();
  f.seed('content', 180);
  f.state.targetLag = 180;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 180);
  assert.deepEqual(f.alignment.authority, { revision: 2, kind: 'content' });
});

test('an equal target acknowledges its new revision without moving the read head', () => {
  const f = fixture();
  f.seed();
  f.alignment.sync();
  f.seed();
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.alignment.authority?.revision, 2);
  f.state.targetLag = -60;
  assert.equal(f.alignment.sync(), false);
});

test('content validation slews once and repeated synchronization cannot snap the read head to its target', () => {
  const f = fixture();
  f.seed('content', 310);
  f.state.targetLag = 310;
  f.alignment.sync();
  f.timing.prepareContentValidationSlew(f.measurement.confirmedRevision + 1);
  f.seed('content', 510);
  f.state.targetLag = 510;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 310);
  assert.equal(f.audio.calibratedMicLagTarget, 510);
  assert.equal(f.timing.contentValidationSlewRevision, null);
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 310);
  assert.equal(f.audio.calibratedMicLagTarget, 510);
});

test('mapping holds keep the prepared validation slew and pending confirmation intact', () => {
  const f = fixture();
  f.seed('content', 310);
  f.state.targetLag = 310;
  f.alignment.sync();
  f.timing.prepareContentValidationSlew(2);
  f.seed('content', 510);
  f.state.targetLag = 510;
  f.state.contentReady = false;
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.timing.contentValidationSlewRevision, 2);
  assert.equal(f.alignment.authority?.revision, 1);
  f.state.contentReady = true;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.calibratedMicLagTarget, 510);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 310);
});

test('new content confirmation at the current lag retires the old walk target', () => {
  const f = fixture();
  f.seed('content', 310);
  f.state.targetLag = 310;
  f.alignment.sync();
  f.timing.prepareContentValidationSlew(f.measurement.confirmedRevision + 1);
  f.seed('content', 320);
  f.state.targetLag = 320;
  f.alignment.sync();
  assert.equal(f.audio.calibratedMicLagTarget, 320);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 310);
  f.seed('content', 310);
  f.state.targetLag = 310;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.calibratedMicLagTarget, 310);
  assert.equal(f.alignment.sync(), false);
});

test('an unrelated confirmation cannot consume an old validation slew as its own', () => {
  const f = fixture();
  f.seed('content', 310);
  f.state.targetLag = 310;
  f.alignment.sync();
  f.timing.prepareContentValidationSlew(2);
  f.seed('content', 510);
  f.seed('content', 530);
  f.state.targetLag = 530;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 530);
  assert.equal(f.timing.contentValidationSlewRevision, null);
});

test('applied provenance queries cannot relabel a retained result or mutate confirmation metadata', () => {
  const f = fixture();
  f.seed();
  f.alignment.sync();
  f.measurement.beginExternalRecalibration();
  f.timing.beginBootProbe(false);
  const before = { revision: f.timing.authorityRevision, kind: f.timing.authorityKind };
  assert.equal(f.alignment.kind, 'content');
  assert.equal(f.alignment.kind, 'content');
  assert.deepEqual({ revision: f.timing.authorityRevision, kind: f.timing.authorityKind }, before);
  assert.equal(f.alignment.authority?.kind, 'content');
});

test('capture/source context changes revoke the alignment and its applied authority together', () => {
  const f = fixture();
  f.seed();
  f.alignment.sync();
  f.context.micGeneration++;
  assert.equal(f.alignment.stale, true);
  assert.equal(f.alignment.desiredLagMs(0), null);
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, null);
  assert.equal(f.alignment.authority, null);
});

test('a non-Robot route uses its measured lag independently of Robot mapping readiness', () => {
  const f = fixture();
  f.state.robot = false;
  f.state.contentReady = false;
  f.state.source = false;
  f.seed('content', 310);
  f.alignment.sync();
  assert.equal(f.audio.alignment.calibratedMicLagMs, 310);
  assert.equal(f.alignment.desiredLagMs(0), 310);
});

test('live application follows mapping drift independently of recording', () => {
  const f = fixture();
  f.seed('content', 310);
  f.state.targetLag = 310;
  f.alignment.sync();
  f.state.targetLag = 610;
  assert.equal(f.alignment.desiredLagMs(0), 610);
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 610);
});

test('diagnostic authority snapshots cannot mutate the application owner', () => {
  const f = fixture();
  f.seed();
  f.alignment.sync();
  const snapshot = f.alignment.authority!;
  Object.defineProperty(snapshot, 'revision', { value: 999 });
  assert.equal(f.alignment.authority?.revision, 1);
});

test('a boot baseline without Song applies only pipeline latency', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.state.song = false;
  assert.equal(f.alignment.desiredLagMs(0), 120);
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 120);
});

test('a quiet boot delta holds measured alignment but never claims a current desired total', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.alignment.sync();
  f.state.deltaFresh = false;
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 160);
  assert.equal(f.alignment.desiredLagMs(0), null);
  f.state.deltaEver = false;
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, null);
});

test('boot total without stored delta fails closed instead of reviving historical alignment', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.state.bootResult = null;
  f.audio.setAlignment({ calibratedMicLagMs: 160 });
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, null);
});

test('boot reapplication alone folds the current media delta into retained pipeline evidence', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.alignment.sync();
  f.state.deltaMs = 400;
  f.state.rate = 2;
  assert.equal(f.alignment.desiredLagMs(0), 320);
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 160);
  f.alignment.reapplyBoot(0);
  assert.deepEqual(f.reapplied, [{ lag: 320, delta: 400 }]);
  assert.deepEqual(f.diagnostics, [{ reason: 'delta-moved', previous: 160, next: 320 }]);
  assert.equal(f.alignment.sync(), true);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 320);
});

test('a new probe result replaces the old alignment though the player delta moved before it landed', () => {
  for (const previous of ['content', 'boot-probe'] as const) {
    const f = fixture();
    f.state.pathDifferenceMs = 60;
    f.seed(previous, 100);
    f.state.targetLag = 100;
    f.state.bootResult = { ...f.state.bootResult!, advanceMs: 100 };
    f.alignment.sync();
    assert.equal(f.audio.alignment.calibratedMicLagMs, 100, previous);

    // Measured at a delta of 40; the player's median is 40.25 by the time it
    // is applied. Neither that nor the 60 ms it corrects reaches the threshold.
    f.state.pathDifferenceMs = 120;
    f.seed('boot-probe', 160);
    f.state.bootResult = { ...f.state.bootResult!, advanceMs: 160 };
    f.state.deltaMs = 40.25;
    assert.equal(f.alignment.sync(), false);
    f.alignment.reapplyBoot(0);
    assert.equal(f.alignment.sync(), true);
    assert.equal(f.audio.alignment.calibratedMicLagMs, 160.25, previous);
    assert.deepEqual(f.diagnostics, [{ reason: 'new-result', previous: 100, next: 160.25 }]);

    // Once it is in, the same result follows the player only past the threshold.
    f.state.deltaMs = 41;
    f.alignment.reapplyBoot(0);
    assert.equal(f.alignment.sync(), false);
    assert.equal(f.reapplied.length, 1);
  }
});

test('valid boot evidence can reclaim revoked content, while a mapping hold cannot be reclaimed', () => {
  const f = fixture();
  f.seed('content', 310);
  f.state.targetLag = 310;
  f.alignment.sync();
  f.state.deltaMs = 400;
  f.state.contentReady = false;
  f.alignment.reapplyBoot(0);
  assert.deepEqual(f.reapplied, []);
  f.context.sourceGeneration++;
  f.alignment.reapplyBoot(0);
  assert.deepEqual(f.reapplied, [{ lag: 520, delta: 400 }]);
  assert.equal(f.diagnostics[0].reason, 'reclaim');
  assert.equal(f.alignment.kind, 'boot-probe');
});

/** Content confirmed for this song at `lag`, then withdrawn by the next song. */
function confirmContentThenChangeSong(f: ReturnType<typeof fixture>, lag: number) {
  f.seed('content', lag);
  f.state.targetLag = lag;
  f.alignment.sync();
  f.context.sourceGeneration++;
}

test('the next song starts on the path content measured, not back on the first probe', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.alignment.sync();
  // Probe path 120; with the player 40 ms ahead, content says 75 ms.
  confirmContentThenChangeSong(f, 115);
  assert.equal(f.alignment.pathDifferenceMs, 75);
  f.state.deltaMs = -300;
  f.alignment.reapplyBoot(0);
  assert.deepEqual(f.reapplied, [{ lag: -225, delta: -300 }]);
  assert.equal(f.alignment.desiredLagMs(0), -225);
  f.state.song = false;
  assert.equal(f.alignment.desiredLagMs(0), 75, 'without a song too');
});

test('the player delta content was confirmed at is taken off at the room rate', () => {
  const f = fixture();
  f.state.rate = 2;
  confirmContentThenChangeSong(f, 115);
  assert.equal(f.alignment.pathDifferenceMs, 95);
});

test('a content result half a beat away stays with its own song', () => {
  const f = fixture();
  confirmContentThenChangeSong(f, 115);
  confirmContentThenChangeSong(f, 120 + 40 + 150);
  assert.equal(f.alignment.pathDifferenceMs, 75, 'and leaves the last good one standing');
  f.alignment.reapplyBoot(0);
  assert.deepEqual(f.reapplied, [{ lag: 115, delta: 40 }]);
});

test('a path content measured ends with its probe, its capture or its session', () => {
  for (const end of ['probe', 'rerun', 'capture', 'session'] as const) {
    const f = fixture();
    confirmContentThenChangeSong(f, 115);
    assert.equal(f.alignment.pathDifferenceMs, 75);
    if (end === 'probe') f.state.pathDifferenceMs = 140;
    if (end === 'rerun') {
      // A probe run again can land on the same 5 ms step as before.
      f.state.pathDifferenceMs = null;
      assert.equal(f.alignment.pathDifferenceMs, null);
      f.state.pathDifferenceMs = 120;
    }
    if (end === 'capture') f.context.micGeneration++;
    if (end === 'session') f.alignment.sessionStopped();
    assert.equal(f.alignment.pathDifferenceMs, end === 'probe' ? 140 : 120, end);
  }
});

test('content confirmed while the player delta is unknown teaches no path', () => {
  const f = fixture();
  f.state.deltaFresh = false;
  f.seed('content', 115);
  f.state.targetLag = 115;
  f.alignment.sync();
  assert.equal(f.alignment.pathDifferenceMs, 120);
  // The same confirmation counts once the delta is back.
  f.state.deltaFresh = true;
  f.alignment.sync();
  assert.equal(f.alignment.pathDifferenceMs, 75);
});

for (const gate of ['route', 'context', 'delta', 'path', 'collection', 'transaction'] as const) {
  test(`boot reapplication respects the ${gate} fence`, () => {
    const f = fixture();
    f.seed('boot-probe', 160);
    f.alignment.sync();
    f.state.deltaMs = 400;
    if (gate === 'route') f.state.robot = false;
    if (gate === 'context') f.state.probeMatches = false;
    if (gate === 'delta') f.state.deltaFresh = false;
    if (gate === 'path') f.state.pathDifferenceMs = null;
    if (gate === 'collection') f.measurement.start(0);
    if (gate === 'transaction') f.measurement.beginExternalRecalibration();
    f.alignment.reapplyBoot(0);
    assert.deepEqual(f.reapplied, []);
  });
}

test('boot retention acknowledges a confirmed target already active under content authority', () => {
  const f = fixture();
  f.seed('content', 160);
  f.state.targetLag = 160;
  f.alignment.sync();
  f.seed('boot-probe', 160);
  assert.equal(f.alignment.sync(), false, 'no read-head movement is needed');
  assert.deepEqual(f.alignment.authority, { revision: 2, kind: 'boot-probe' });
  assert.equal(f.audio.alignment.calibratedMicLagMs, 160);
});

test('boot retention acknowledges an unchanged pipeline-only target without Song', () => {
  const f = fixture();
  // Content and probe agree on the path, so the target without a song is the same.
  f.state.deltaMs = 0;
  f.seed('content', 120);
  f.state.targetLag = 120;
  f.alignment.sync();
  f.seed('boot-probe', 160);
  f.state.song = false;
  assert.equal(f.alignment.sync(), false);
  assert.deepEqual(f.alignment.authority, { revision: 2, kind: 'boot-probe' });
  assert.equal(f.audio.alignment.calibratedMicLagMs, 120);
});

test('boot retention keeps a new revision pending through quiet-delta holds', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.alignment.sync();
  f.seed('boot-probe', 160);
  f.state.deltaFresh = false;
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.alignment.authority?.revision, 1);
  f.state.deltaFresh = true;
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.alignment.authority?.revision, 2);
});

test('boot retention cannot acknowledge a total until its stored delta matches the current coordinate', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.alignment.sync();
  f.seed('boot-probe', 160);
  f.state.deltaMs = 50;
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.alignment.authority?.revision, 1);
  f.state.deltaMs = 40;
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.alignment.authority?.revision, 2);
});

test('boot retention replaces a previous content slew target even when the read head already equals the boot result', () => {
  const f = fixture();
  f.seed('content', 310);
  f.state.targetLag = 310;
  f.alignment.sync();
  f.timing.prepareContentValidationSlew(2);
  f.seed('content', 510);
  f.state.targetLag = 510;
  f.alignment.sync();
  assert.equal(f.audio.alignment.calibratedMicLagMs, 310);
  assert.equal(f.audio.calibratedMicLagTarget, 510);
  f.seed('boot-probe', 310);
  assert.equal(f.alignment.sync(), true, 'retire the old slew target without moving the current read head');
  assert.equal(f.audio.alignment.calibratedMicLagMs, 310);
  assert.equal(f.audio.calibratedMicLagTarget, 310);
  assert.deepEqual(f.alignment.authority, { revision: 3, kind: 'boot-probe' });
  let mixedFrames = 0;
  f.audio.drain(() => { mixedFrames++; }, 500, 5);
  assert.ok(mixedFrames > 0);
  assert.equal(f.audio.alignment.calibratedMicLagMs, 310, 'later frames must not follow the retired content target');
});

test('a measured path is pending reclaim only while it waits for the player offset', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.state.deltaFresh = false;
  assert.equal(f.alignment.bootReclaimPending(0), false, 'an applied result needs no reclaim');
  f.context.sourceGeneration++;
  assert.equal(f.alignment.bootReclaimPending(0), true);

  // Anything that rules the reclaim out must not hold a content run back.
  f.state.probeMatches = false;
  assert.equal(f.alignment.bootReclaimPending(0), false, 'the path was measured on another capture');
  f.state.probeMatches = true;
  f.state.pathDifferenceMs = null;
  assert.equal(f.alignment.bootReclaimPending(0), false, 'the probe failed');
  f.state.pathDifferenceMs = 120;
  f.state.song = false;
  assert.equal(f.alignment.bootReclaimPending(0), false);
  f.state.song = true;
  f.state.robot = false;
  assert.equal(f.alignment.bootReclaimPending(0), false);
  f.state.robot = true;
  f.state.deltaFresh = true;
  assert.equal(f.alignment.bootReclaimPending(0), false, 'the offset settled: it is applied now');
});

test('session stop clears the applied marker and cannot reapply retained history', () => {
  const f = fixture();
  f.seed('boot-probe', 160);
  f.alignment.sync();
  f.audio.stop();
  f.alignment.sessionStopped();
  assert.equal(f.alignment.sync(), false);
  assert.equal(f.alignment.authority, null);
  assert.equal(f.audio.alignment.calibratedMicLagMs, null);
  assert.equal(f.measurement.confirmedResult?.micLagMs, 160, 'measurement history remains with its own owner');
});
