import assert from 'node:assert/strict';
import test from 'node:test';

import { BootProbeCoordinator, type BootProbeCoordinatorConfig, type BootProbeHost } from '../src/boot-probe-coordinator.js';
import { CalibrationSession, MAX_CAPTURE_GAP_MS } from '../src/calibration-session.js';
import type { ProbeTarget } from '../src/probe-lifecycle.js';
import { TimingRuntime } from '../src/timing-runtime.js';
import { talkingOver } from './support/probe-capture.js';

const RATE = 48_000;
const CONFIG: BootProbeCoordinatorConfig = {
  sampleRate: RATE, maxAttempts: 2, retryMs: 100, leadMs: 100,
  searchMarginMs: 1_000, minCorrelation: 0.8,
  replyTimeoutMs: 500, analysisTimeoutMs: 1_000, debug: false,
};

function fixture({ realClock = false, ...overrides }: Partial<BootProbeCoordinatorConfig> & { realClock?: boolean } = {}) {
  const config = { ...CONFIG, ...overrides };
  const state = {
    micPcm: null as ((start: number, count: number) => Int16Array<ArrayBuffer>) | null,
    enabled: true, audibleProbeBlocked: false, active: true, generation: 10,
    micGeneration: 2, backingGeneration: 3, micSourceRate: RATE, backingSourceRate: RATE,
    reachedSamples: 1_000_000, gapSamples: 0, gapSamplesInChime: 0, frontierMissingSamples: 0,
    backingIsRobot: true, robotSourceConnected: true, ready: true,
    calibrationStale: false, staleReads: 0, forbidGenerationRead: false,
    deltaMs: 40, playbackRate: 2,
    pageClockExpected: false, pageClockOffsetMs: null as number | null,
    latencyMs: { mic: 120, backing: 60 }, correlation: { mic: 0.95, backing: 0.9 },
    /** The real clock, when a test needs work to take time; otherwise each call's own `nowMs`. */
    clockMs: null as number | null, analysisTakesMs: 0,
    /** How much louder the least of the three notes came in. */
    noteStart: 10,
    pcmReads: 0, evidenceReads: 0, analyses: 0, measured: 0,
    pathReads: [] as ProbeTarget[], backingMeasurements: [] as number[],
  };
  const events: string[] = [];
  const sent: { target: ProbeTarget; requestId: number; leadMs: number }[] = [];
  const settlements: { kind: string; pathDifferenceMs: number | null; contextMatches: boolean }[] = [];
  const context = () => ({
    sessionGeneration: state.generation,
    micGeneration: state.micGeneration, backingGeneration: state.backingGeneration,
    micSourceRate: state.micSourceRate, backingSourceRate: state.backingSourceRate,
  });
  const timing = new TimingRuntime({ autoCalibrationRetryMs: 100 });
  let coordinator: BootProbeCoordinator;
  const calibration = new CalibrationSession({
    sampleRate: RATE, durationMs: 1_000, timeoutMs: 2_000,
    context: () => ({ ...context(), sourceGeneration: 1 }),
    onSettled: () => {
      timing.syncConfirmedAuthority({
        confirmedRevision: calibration.confirmedRevision,
        hasConfirmedResult: calibration.confirmedResult !== null,
      });
      settlements.push({
        kind: timing.authorityKind, pathDifferenceMs: coordinator.pathDifferenceMs,
        contextMatches: coordinator.completedContextMatches(context()),
      });
      events.push('settled');
    },
  });
  let readingTarget: ProbeTarget = 'mic';
  const evidence = (_start: number, count: number) => {
    state.evidenceReads++;
    // Everything but the whole search window is the span of a chime found in it.
    const gapSamples = count < RATE ? state.gapSamplesInChime : state.gapSamples;
    return { gapSamples, frontierMissingSamples: state.frontierMissingSamples, unheaderedSamples: 0 };
  };
  const read = (target: ProbeTarget, count: number) => {
    readingTarget = target;
    state.pcmReads++;
    return new Int16Array(count);
  };
  const host: BootProbeHost = {
    audio: {
      get active() { return state.active; },
      get generation() { return state.generation; },
      get micGeneration() { assert.equal(state.forbidGenerationRead, false); return state.micGeneration; },
      get backingGeneration() { assert.equal(state.forbidGenerationRead, false); return state.backingGeneration; },
      get micTotalSamples() { return state.reachedSamples; },
      get backingTotalSamples() { return state.reachedSamples; },
      sessionSampleAt: (nowMs) => nowMs * RATE / 1_000,
      readMic: (start, count) => {
        const silence = read('mic', count);
        return state.micPcm?.(start, count) ?? silence;
      },
      readBacking: (_start, count) => read('backing', count),
      readMicEvidence: evidence, readBackingEvidence: evidence,
      noteMicCalibrationMeasured: () => { state.measured++; events.push('measured'); },
    },
    calibration, timing, context,
    sourceRate: (target) => target === 'mic' ? state.micSourceRate : state.backingSourceRate,
    enabled: () => state.enabled,
    audibleProbeBlocked: () => state.audibleProbeBlocked,
    calibrationStale: () => { state.staleReads++; return state.calibrationStale; },
    robotRouteActive: () => true,
    topology: () => ({ backingIsRobot: state.backingIsRobot, robotSourceConnected: state.robotSourceConnected }),
    pathReady: (target) => { state.pathReads.push(target); return state.ready; },
    deltaMs: () => state.deltaMs,
    playbackRate: () => state.playbackRate,
    micPageClockOffsetMs: () => state.pageClockOffsetMs,
    micPageClockExpected: () => state.pageClockExpected,
    send: (target, request) => { sent.push({ ...request, target }); events.push(`sent:${target}`); },
    changed: () => events.push('changed'),
    onBackingMeasured: (latencyMs) => state.backingMeasurements.push(latencyMs),
  };
  if (realClock) host.sendClockMs = () => state.clockMs!;
  coordinator = new BootProbeCoordinator(config, host, () => {
    state.analyses++;
    if (state.clockMs !== null) state.clockMs += state.analysisTakesMs;
    return {
      offsetSamples: Math.round((config.searchMarginMs / 8 + state.latencyMs[readingTarget]) * RATE / 1_000),
      correlation: state.correlation[readingTarget],
    };
  }, () => state.noteStart);

  function reply(target: ProbeTarget, nowMs: number) {
    const request = sent.at(-1)!;
    assert.equal(request.target, target);
    coordinator.played({ requestId: request.requestId, generation: target === 'mic' ? state.micGeneration : state.backingGeneration }, nowMs);
  }
  function measure(target: ProbeTarget, nowMs: number) {
    coordinator.startIfReady(nowMs);
    reply(target, nowMs + 20);
    coordinator.finishAnalysis(nowMs + 30);
  }
  return { coordinator, state, sent, events, settlements, calibration, timing, context, reply, measure };
}

test('Take ownership, disabled probes and inactive audio cannot request a measurement', () => {
  for (const blocked of ['audibleProbeBlocked', 'enabled', 'active'] as const) {
    const f = fixture();
    f.state[blocked] = blocked === 'audibleProbeBlocked';
    f.coordinator.startIfReady(0);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.state.pathReads, []);
  }
});

test('Robot topology is admitted before sampling a playable leg', () => {
  for (const missing of ['backingIsRobot', 'robotSourceConnected'] as const) {
    const f = fixture();
    f.state[missing] = false;
    f.coordinator.startIfReady(0);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.state.pathReads, []);
  }
});

test('a pending request is neither duplicated nor reclassified as a manual run', () => {
  const f = fixture();
  f.coordinator.startIfReady(0);
  f.coordinator.startIfReady(10);
  assert.equal(f.sent.length, 1);
  assert.equal(f.timing.automatic, true);
  assert.equal(f.state.staleReads, 0, 'no calibration exists to sample for staleness');
});

test('a reply from another capture cannot consume the current request', () => {
  const f = fixture();
  f.coordinator.startIfReady(0);
  f.coordinator.played({ requestId: f.sent[0].requestId, generation: 999 }, 20);
  assert.equal(f.coordinator.status(20).phase, 'mic-requested');
  f.reply('mic', 30);
  f.coordinator.finishAnalysis(40);
  assert.equal(f.coordinator.hasMicLeg, true);
  assert.equal(f.state.analyses, 1);
});

for (const outcome of ['played', 'failed'] as const) {
  test(`a stale-session ${outcome} retires the run without reading capture identity or charging an attempt`, () => {
    const f = fixture();
    f.coordinator.startIfReady(0);
    f.state.active = false;
    f.state.forbidGenerationRead = true;
    const reply = { requestId: f.sent[0].requestId, generation: 2, reason: 'late' };
    f.coordinator[outcome](reply, 20);
    assert.equal(f.coordinator.idle, true);
    assert.deepEqual(f.coordinator.status(20).attempts, { mic: 0, backing: 0 });
    assert.equal(f.state.analyses, 0);
  });
}

test('a changed capture after acknowledgement retires analysis before reading sparse PCM', () => {
  const f = fixture();
  f.coordinator.startIfReady(0);
  f.reply('mic', 20);
  f.state.micGeneration++;
  f.coordinator.finishAnalysis(30);
  assert.equal(f.coordinator.idle, true);
  assert.equal(f.state.evidenceReads, 0);
  assert.equal(f.state.pcmReads, 0);
});

test('a stale session outranks an expired analysis deadline', () => {
  const f = fixture();
  f.coordinator.startIfReady(0);
  f.reply('mic', 20);
  f.state.active = false;
  f.state.forbidGenerationRead = true;
  f.coordinator.finishAnalysis(2_000);
  assert.equal(f.coordinator.status(2_000).phase, 'idle');
  assert.deepEqual(f.coordinator.status(2_000).attempts, { mic: 0, backing: 0 });
  assert.equal(f.state.analyses, 0);
});

test('analysis waits for the captured frontier; its deadline consumes the attempt and allows a bounded retry', (t) => {
  t.mock.method(console, 'log', () => {});
  const f = fixture();
  f.state.reachedSamples = 0;
  f.coordinator.startIfReady(0);
  f.reply('mic', 20);
  f.coordinator.finishAnalysis(30);
  assert.equal(f.coordinator.status(30).phase, 'mic-analyzing');
  assert.equal(f.state.evidenceReads, 0);
  f.coordinator.finishAnalysis(1_021);
  assert.equal(f.coordinator.status(1_021).phase, 'mic-retry-wait');
  assert.equal(f.coordinator.status(1_021).attempts.mic, 1);
  f.coordinator.startIfReady(1_050);
  assert.equal(f.sent.length, 1);
  f.coordinator.startIfReady(1_122);
  assert.equal(f.sent.length, 2);
  assert.equal(f.state.analyses, 0);
});

const TOO_MUCH_GAP = Math.ceil(MAX_CAPTURE_GAP_MS * RATE / 1_000) + 1;

test('a window past the capture frontier cannot reach the probe correlator', (t) => {
  t.mock.method(console, 'log', () => {});
  const f = fixture();
  f.state.frontierMissingSamples = 1;
  f.measure('mic', 0);
  assert.equal(f.state.evidenceReads, 1);
  assert.equal(f.state.pcmReads, 0);
  assert.equal(f.state.analyses, 0);
  assert.equal(f.coordinator.status(30).attempts.mic, 1);
});

test('a Robot window with a gap cannot reach the probe correlator', (t) => {
  t.mock.method(console, 'log', () => {});
  const f = fixture();
  f.measure('mic', 0);
  f.state.gapSamples = TOO_MUCH_GAP;
  f.measure('backing', 100);
  assert.equal(f.state.analyses, 1, 'the Mic leg only');
  assert.equal(f.calibration.result, null);
});

test('a Mic chime that came through whole counts, though audio around it was lost', () => {
  const f = fixture();
  f.state.gapSamples = TOO_MUCH_GAP;
  f.measure('mic', 0);
  assert.equal(f.coordinator.hasMicLeg, true);
  f.state.gapSamples = 0;
  f.measure('backing', 100);
  assert.equal(f.calibration.result?.micLagMs, 80);
});

for (const [why, change] of [
  ['lost a part of itself', { gapSamplesInChime: 1 }],
  ['is only a fair match', { correlation: { mic: 0.69, backing: 0.9 } }],
  ['is where no chime can be heard', { latencyMs: { mic: 1_400, backing: 60 } }],
] as const) {
  test(`a match in a Mic window with a gap does not count when it ${why}`, (t) => {
    const log = t.mock.method(console, 'log', () => {});
    const f = fixture({ minCorrelation: 0.5 });
    Object.assign(f.state, { gapSamples: TOO_MUCH_GAP, ...change });
    f.measure('mic', 0);
    assert.equal(f.coordinator.hasMicLeg, false);
    assert.equal(f.coordinator.status(30).attempts.mic, 1);
    assert.equal(f.coordinator.status(30).micProbeUnheard, false);
    assert.match(String(log.mock.calls.at(-1)?.arguments[1]), /captured audio gap/);
  });
}

test('a two-leg result commits evidence and authority before settlement observers run', () => {
  const f = fixture();
  f.measure('mic', 0);
  const beforeBacking = (() => f.calibration.result)();
  assert.equal(beforeBacking, null);
  f.measure('backing', 100);
  assert.equal(f.calibration.result?.micLagMs, 80, '120 ms Mic - 60 ms Robot + 40 ms media / 2');
  assert.equal(f.calibration.result?.confidence, 0.9);
  assert.deepEqual(f.state.backingMeasurements, [60]);
  assert.equal(f.state.measured, 1);
  assert.deepEqual(f.settlements, [{ kind: 'boot-probe', pathDifferenceMs: 60, contextMatches: true }]);
  assert.ok(f.events.indexOf('measured') < f.events.indexOf('settled'));
  assert.notEqual(f.coordinator.completedTimingEvidence, f.coordinator.timingEvidence);
  const requests = f.sent.length;
  f.coordinator.startIfReady(200);
  assert.equal(f.sent.length, requests, 'completed context cannot trigger another automatic probe');
});

test('a rate-only capture change retires the measured Mic leg before choosing the next leg', () => {
  const f = fixture();
  f.measure('mic', 0);
  f.state.micSourceRate = 44_100;
  f.coordinator.startIfReady(100);
  assert.equal(f.sent.at(-1)?.target, 'mic');
  assert.equal(f.coordinator.hasMicLeg, false);
});

test('manual replacement retains confirmed authority and terminal failure restores its provenance', (t) => {
  t.mock.method(console, 'log', () => {});
  const f = fixture({ maxAttempts: 1 });
  f.timing.beginContentCalibration(0, false);
  f.calibration.applyExternalResult({ micLagMs: 75, confidence: 0.9 });
  f.calibration.beginExternalRecalibration();
  f.coordinator.restart(100);
  assert.equal(f.timing.automatic, false);
  assert.equal(f.timing.authorityKind, 'content');
  assert.equal(f.calibration.confirmedResult?.micLagMs, 75);
  f.coordinator.failed({ requestId: f.sent.at(-1)!.requestId, generation: 2, reason: 'could not play' }, 120);
  assert.equal(f.timing.calibrationKind, 'content');
  assert.equal(f.timing.authorityKind, 'content');
  assert.equal(f.calibration.confirmedResult?.micLagMs, 75);
  assert.equal(f.coordinator.status(120).phase, 'failed');
});

test('reapplying player delta updates the retained baseline without inventing a fresh Mic measurement', () => {
  const f = fixture();
  f.measure('mic', 0);
  f.measure('backing', 100);
  f.coordinator.reapply(100, 80);
  assert.equal(f.calibration.result?.micLagMs, 100);
  assert.equal(f.coordinator.calibrationResult?.deltaMs, 80);
  assert.equal(f.state.measured, 1);
  assert.equal(f.timing.authorityKind, 'boot-probe');
});

test('reply timeout diagnostics distinguish retry from exhaustion', (t) => {
  const records: Record<string, unknown>[] = [];
  t.mock.method(console, 'log', (tag: unknown, json: unknown) => {
    assert.equal(tag, '[probe-attempt-failed]');
    records.push(JSON.parse(String(json)));
  });
  const f = fixture();
  f.coordinator.startIfReady(0);
  f.coordinator.expireRequest(501);
  f.coordinator.startIfReady(602);
  f.coordinator.expireRequest(1_103);
  assert.deepEqual(records.map(({ attempt, maxAttempts, terminal }) => ({ attempt, maxAttempts, terminal })), [
    { attempt: 1, maxAttempts: 2, terminal: false },
    { attempt: 2, maxAttempts: 2, terminal: true },
  ]);
  assert.equal(f.coordinator.status(1_103).phase, 'failed');
});

test('an unknown reply does not retire the authoritative request or sample capture identity', () => {
  const f = fixture();
  f.coordinator.startIfReady(0);
  const attempts = f.coordinator.status(0).attempts;
  f.state.forbidGenerationRead = true;
  f.coordinator.failed({ requestId: 999, generation: 2, reason: 'old reply' }, 20);
  f.coordinator.played({ requestId: 999, generation: 2 }, 20);
  assert.equal(f.coordinator.status(20).phase, 'mic-requested');
  assert.deepEqual(f.coordinator.status(20).attempts, attempts);
});

test('an unheard Mic probe terminates instead of replaying notes into headphones indefinitely', (t) => {
  t.mock.method(console, 'log', () => {});
  const f = fixture();
  f.state.correlation.mic = 0.2;
  f.measure('mic', 0);
  f.measure('mic', 200);
  assert.equal(f.coordinator.status(230).micProbeUnheard, true);
  assert.equal(f.coordinator.status(230).phase, 'failed');
  f.coordinator.startIfReady(1_000);
  assert.equal(f.sent.length, 2);
  assert.equal(f.calibration.result, null);
});

test('a new manual request cannot mutate the diagnostic snapshot of the completed measurement', () => {
  const f = fixture();
  f.state.correlation = { mic: 1.2, backing: 1.5 };
  f.measure('mic', 0);
  f.measure('backing', 100);
  assert.equal(f.calibration.result?.confidence, 1, 'promoted confidence is bounded');
  const completed = structuredClone(f.coordinator.completedTimingEvidence);
  f.calibration.beginExternalRecalibration();
  f.coordinator.restart(200);
  assert.equal(f.coordinator.timingEvidence.mic, undefined);
  assert.deepEqual(f.coordinator.completedTimingEvidence, completed);
  f.coordinator.clear();
  assert.equal(f.coordinator.completedTimingEvidence, null);
  assert.equal(f.coordinator.pathDifferenceMs, null);
  assert.equal(f.coordinator.completedContextMatches(f.context()), false);
});

test('a weak Mic match at a latency no probe can have is not a measurement', (t) => {
  t.mock.method(console, 'log', () => {});
  // The two matches applied on 2026-11-14: 0.584 at 40 ms and 0.518 at 1485 ms.
  for (const latencyMs of [40, 1_485]) {
    const f = fixture({ minCorrelation: 0.5 });
    f.state.correlation.mic = 0.55;
    f.state.latencyMs.mic = latencyMs;
    f.measure('mic', 0);
    f.measure('mic', 200);
    assert.equal(f.coordinator.status(230).micProbeUnheard, true, `${latencyMs} ms`);
    assert.equal(f.coordinator.status(230).phase, 'failed');
    assert.equal(f.calibration.result, null);
  }
});

test('a Mic match at a plausible latency measures, and no strength makes up for another', (t) => {
  t.mock.method(console, 'log', () => {});
  for (const [correlation, latencyMs, measures] of [
    [0.55, 260, true], [0.9, 135, true], [0.75, 40, false], [0.9, 1_485, false],
  ] as const) {
    const f = fixture({ minCorrelation: 0.5 });
    f.state.correlation.mic = correlation;
    f.state.latencyMs.mic = latencyMs;
    f.measure('mic', 0);
    assert.equal(f.coordinator.hasMicLeg, measures, `${correlation} at ${latencyMs} ms`);
  }
});

test('a Mic match where some note never starts is not the chime', (t) => {
  t.mock.method(console, 'log', () => {});
  for (const [correlation, gapSamples] of [[0.61, 0], [0.95, 0], [0.95, RATE]] as const) {
    const f = fixture({ minCorrelation: 0.5, maxAttempts: 3 });
    Object.assign(f.state, { noteStart: 1.1, gapSamples });
    f.state.correlation.mic = correlation;
    f.measure('mic', 0);
    assert.equal(f.coordinator.hasMicLeg, false, `${correlation}, gap ${gapSamples}`);
    f.state.noteStart = 1.3;
    f.measure('mic', 200);
    assert.equal(f.coordinator.hasMicLeg, true, `${correlation}, gap ${gapSamples}`);
  }
  // Nor do two weak ones vouch for each other.
  const f = fixture({ minCorrelation: 0.5, maxAttempts: 3 });
  f.state.noteStart = 1.1;
  f.state.correlation.mic = 0.4;
  for (let attempt = 0; attempt < 3; attempt++) f.measure('mic', attempt * 200);
  assert.equal(f.coordinator.hasMicLeg, false);
  assert.equal(f.coordinator.status(700).phase, 'failed');
});

test('the Robot leg is not asked how its notes start', () => {
  const f = fixture();
  f.measure('mic', 0);
  f.state.noteStart = 0;
  f.measure('backing', 100);
  assert.ok(f.calibration.result !== null);
});

test('two weak Mic matches at the same latency are the chime', (t) => {
  t.mock.method(console, 'log', () => {});
  // A laptop Mic on 2026-12-12: 265 ms (0.272) and 310 ms (0.491); it measured 300 ms when it passed.
  const f = fixture({ minCorrelation: 0.5, maxAttempts: 3 });
  f.state.correlation.mic = 0.272;
  f.state.latencyMs.mic = 265;
  f.measure('mic', 0);
  assert.equal(f.coordinator.hasMicLeg, false);
  f.state.correlation.mic = 0.491;
  f.state.latencyMs.mic = 310;
  f.measure('mic', 200);
  assert.equal(f.coordinator.hasMicLeg, true, 'no third chime is played');
  f.measure('backing', 300);
  assert.equal(Math.round(f.coordinator.calibrationResult!.micLatencyMs), 310, 'the stronger of the two');
  assert.ok(Math.abs(f.calibration.result!.confidence! - 0.491) < 1e-9, 'kept as weak as it was');
});

test('weak Mic matches that disagree, are out of range or are only noise still fail', (t) => {
  t.mock.method(console, 'log', () => {});
  for (const attempts of [
    [[0.47, 275], [0.415, 2_565], [0.45, 640]],
    [[0.3, 600], [0.3, 605], [0.3, 610]],
    [[0.2, 200], [0.24, 200], [0.2, 205]],
    [[0.4, 200], [0.4, 260], [0.2, 265]],
  ]) {
    const f = fixture({ minCorrelation: 0.5, maxAttempts: 3 });
    attempts.forEach(([correlation, latencyMs], index) => {
      f.state.correlation.mic = correlation!;
      f.state.latencyMs.mic = latencyMs!;
      f.measure('mic', index * 200);
    });
    assert.equal(f.coordinator.hasMicLeg, false, JSON.stringify(attempts));
    assert.equal(f.coordinator.status(500).phase, 'failed');
  }
});

test('a chime under the singer\'s voice is measured where it is, not where the weak match fell', (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (...values: unknown[]) => lines.push(values.join(' ')));
  const CHIME_MS = 215;
  for (const chime of [{ latencyMs: CHIME_MS, belowVoiceDb: 12 }, null]) {
    for (const weak of [{ correlation: 0.34, latencyMs: 720 }, { correlation: 0.55, latencyMs: 1_900 }]) {
      const f = fixture({ minCorrelation: 0.5, maxAttempts: 3, searchMarginMs: 3_000 });
      f.state.correlation.mic = weak.correlation;
      f.state.latencyMs.mic = weak.latencyMs;
      let seed = 0;
      f.state.micPcm = (_start, count) => talkingOver({
        sampleRate: RATE, seed: ++seed, targetOffset: 3_000 / 8 * RATE / 1_000, chime }).subarray(0, count);
      for (let attempt = 0; attempt < 3 && !f.coordinator.hasMicLeg; attempt++) f.measure('mic', attempt * 200);
      assert.equal(f.coordinator.hasMicLeg, chime !== null, JSON.stringify({ chime, weak }));
      if (chime === null) {
        assert.equal(f.coordinator.status(700).phase, 'failed');
        continue;
      }
      assert.ok(Math.abs(f.coordinator.timingEvidence.mic!.latencyMs! - CHIME_MS) <= 10);
      f.measure('backing', 800);
      assert.ok(Math.abs(f.coordinator.calibrationResult!.micLatencyMs - CHIME_MS) <= 10);
      assert.equal(f.calibration.result!.confidence, weak.correlation, 'no surer than its shape was');
    }
  }
  assert.equal(lines.filter((line) => line.startsWith('[probe-under-voice]')).length, 2);
});

test('a weak match of an earlier run or another capture cannot vouch for this one', (t) => {
  t.mock.method(console, 'log', () => {});
  const f = fixture({ minCorrelation: 0.5, maxAttempts: 3 });
  f.state.correlation.mic = 0.4;
  f.state.latencyMs.mic = 200;
  f.measure('mic', 0);
  f.state.micGeneration = 9;
  f.measure('mic', 200);
  assert.equal(f.coordinator.hasMicLeg, false, 'another capture');
  f.coordinator.restart(1_000);
  f.reply('mic', 1_020);
  f.coordinator.finishAnalysis(1_030);
  assert.equal(f.coordinator.hasMicLeg, false, 'another run');
});

test('the Robot leg is never held to the Mic latency range', () => {
  const f = fixture({ minCorrelation: 0.5 });
  f.state.correlation.backing = 0.6;
  f.state.latencyMs.backing = 40;
  f.measure('mic', 0);
  f.measure('backing', 100);
  assert.ok(f.calibration.result !== null);
});

test('a Robot chime played two seconds late is asked for again, not taken as the path', (t) => {
  t.mock.method(console, 'log', () => {});
  const f = fixture({ minCorrelation: 0.5 });
  f.measure('mic', 0);
  // 2026-12-04 04:51: 2165 ms at 0.995.
  f.state.latencyMs.backing = 2_165;
  f.measure('backing', 100);
  assert.equal(f.calibration.result, null);
  assert.deepEqual(f.state.backingMeasurements, [], 'the second Mic must not get it either');
  f.state.latencyMs.backing = 60;
  f.measure('backing', 300);
  assert.ok(f.calibration.result !== null);
  assert.deepEqual(f.state.backingMeasurements, [60]);
});

test('a Mic probe waits, boundedly, for the clock of a page that plays the song', () => {
  const f = fixture({ pageClockWaitMs: 4_000 });
  f.state.pageClockExpected = true;
  f.coordinator.startIfReady(0);
  f.coordinator.startIfReady(2_000);
  assert.deepEqual(f.sent, [], 'no probe while the clock is coming');
  f.state.pageClockOffsetMs = 1_234;
  f.coordinator.startIfReady(2_100);
  assert.equal(f.sent.length, 1, 'sent as soon as the clock is known');
});

test('a page whose clock never comes delays the Mic probe once, by the wait', () => {
  const f = fixture({ pageClockWaitMs: 4_000 });
  f.state.pageClockExpected = true;
  f.coordinator.startIfReady(0);
  f.coordinator.startIfReady(3_999);
  assert.deepEqual(f.sent, []);
  f.coordinator.startIfReady(4_000);
  assert.equal(f.sent.length, 1);
});

test('a new capture generation waits again; a page not playing the song never waits', () => {
  const waiting = fixture({ pageClockWaitMs: 4_000 });
  waiting.state.pageClockExpected = true;
  waiting.coordinator.startIfReady(0);
  waiting.state.micGeneration = 3;
  waiting.coordinator.startIfReady(4_000);
  assert.deepEqual(waiting.sent, [], 'the rebuilt capture starts its own wait');
  waiting.coordinator.startIfReady(8_000);
  assert.equal(waiting.sent.length, 1);

  const other = fixture({ pageClockWaitMs: 4_000 });
  other.coordinator.startIfReady(0);
  assert.equal(other.sent.length, 1);

  const disabled = fixture({ pageClockWaitMs: 0 });
  disabled.state.pageClockExpected = true;
  disabled.coordinator.startIfReady(0);
  assert.equal(disabled.sent.length, 1);
});

test('the Robot leg never waits for a page clock', () => {
  const f = fixture({ pageClockWaitMs: 4_000 });
  f.measure('mic', 0);
  f.state.pageClockExpected = true;
  f.coordinator.startIfReady(100);
  assert.equal(f.sent.at(-1)?.target, 'backing');
});

test('the time spent locating the Mic notes is not read as the Robot request travelling', () => {
  const f = fixture({ realClock: true });
  f.state.clockMs = 0;
  f.coordinator.startIfReady(0);
  f.reply('mic', 20);

  // One tick: its clock is read once, the analysis takes 30 ms, and the Robot
  // is asked after it. The Robot answers 4 ms after it was asked.
  f.state.analysisTakesMs = 30;
  f.state.clockMs = 1_000;
  f.coordinator.finishAnalysis(1_000);
  f.coordinator.startIfReady(1_000);
  assert.equal(f.sent.at(-1)?.target, 'backing');
  f.reply('backing', 1_034);

  const { schedule, roundTripMs } = f.coordinator.timingEvidence.backing!;
  assert.equal(roundTripMs, 4);
  assert.equal(schedule.targetAtMs, 1_030 + 2 + CONFIG.leadMs, 'asked at 1030, half of 4 ms on the way');
});

test('the server dates a probe request when it sends it', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['server.ts', 'choir-runtime.ts']) {
    assert.match(await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8'), /sendClockMs: \(\) => performance\.now\(\),/, file);
  }
});

test('the server waits for the page clock of the singer who plays or is taking over the song', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../src/server.ts', import.meta.url), 'utf8');
  assert.match(server, /pageClockWaitMs: relayConfig\.probePageClockWaitMs,/);
  assert.match(server, /micPageClockExpected: \(\) => \{[\s\S]*?leaderIdentity\(\)\?\.participantId === owner[\s\S]*?handoffTarget\(\)\?\.participantId === owner/);
});
