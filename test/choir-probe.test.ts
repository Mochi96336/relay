import assert from 'node:assert/strict';
import test from 'node:test';

import { generateProbeReference } from '../src/calibration-probe.js';
import { ChoirProbe, type ProbeLegTimeline } from '../src/choir-probe.js';

const RATE = 48_000;
const LEAD_MS = 300;

/** A timeline in session samples (1 ms = 48 samples), with notes at each of `chimesAtMs`. */
function timeline(chimesAtMs: number[], generation: number | null, totalMs = 6_000) {
  const pcm = new Int16Array((totalMs * RATE) / 1000);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin(i * 0.37) * 60);
  const reference = generateProbeReference(RATE);
  for (const atMs of chimesAtMs) {
    const at = Math.round((atMs * RATE) / 1000);
    for (let i = 0; i < reference.length; i++) pcm[at + i] += reference[i] * 2;
  }
  const state = { generation, total: pcm.length };
  const view: ProbeLegTimeline = {
    totalSamples: () => state.total,
    generation: () => state.generation,
    read: (start, count) => pcm.slice(start, start + count),
    evidence: () => ({ gapSamples: 0, frontierMissingSamples: 0 }),
  };
  return { view, state };
}

function fixture({
  bChimesAtMs = [] as number[], robotChimesAtMs = [] as number[],
  backingLatencyMs = 40 as number | null, robotAvailable = true,
  sendClockMs = undefined as (() => number) | undefined,
} = {}) {
  const b = timeline(bChimesAtMs, 7);
  const robot = timeline(robotChimesAtMs, null);
  const sentB: number[] = [];
  const sentRobot: number[] = [];
  const kept = { backingLatencyMs };
  const probe = new ChoirProbe({
    sampleRate: RATE, leadMs: LEAD_MS, searchMarginMs: 1_200, minCorrelation: 0.35,
    replyTimeoutMs: 4_000, analysisTimeoutMs: 6_000,
    sessionSampleAt: (ms) => (ms * RATE) / 1000,
    secondary: b.view, backing: robot.view,
    backingLatencyMs: () => kept.backingLatencyMs,
    onBackingMeasured: (ms) => { kept.backingLatencyMs = ms; },
    robotAvailable: () => robotAvailable,
    sendSecondary: ({ requestId }) => { sentB.push(requestId); return true; },
    sendRobot: ({ requestId }) => { sentRobot.push(requestId); return true; },
    sendClockMs,
  });
  return { probe, sentB, sentRobot, b, kept };
}

test("B's Mic path is where its notes land after the moment they were due", () => {
  // Sent at 0, answered at 100 ms: due at 50 + 300 = 350 ms. B's path is 120 ms.
  const f = fixture({ bChimesAtMs: [470] });
  assert.equal(f.probe.begin('b:7', 0), true);
  assert.equal(f.probe.silencing, true);
  assert.equal(f.sentRobot.length, 0, 'a kept Robot leg is reused');
  assert.equal(f.probe.played({ requestId: f.sentB[0], generation: 7 }, 100), true);
  assert.equal(f.probe.state, 'analyzing');
  f.probe.tick(200);
  assert.equal(f.probe.state, 'measured', JSON.stringify(f.probe.status()));
  assert.ok(Math.abs(f.probe.micLatencyMs! - 120) < 3, `${f.probe.micLatencyMs}`);
  assert.equal(f.probe.silencing, false);
  // The boot calibration's formula: Mic path − backing path + player offset.
  assert.ok(Math.abs(f.probe.advanceMs(10, 1)! - 90) < 3);
});

test('with no Robot leg yet, the Robot plays first and its path is kept for the room', () => {
  // Robot asked at 0, answered at 100 (due 350), its notes land at 410: 60 ms.
  // B is asked as the Robot's leg completes (150), answered at 300
  // (due 150 + 75 + 300 = 525), its notes land at 675: 150 ms.
  const f = fixture({ backingLatencyMs: null, robotChimesAtMs: [410], bChimesAtMs: [675] });
  f.probe.begin('b:7', 0);
  assert.equal(f.probe.state, 'robot');
  assert.equal(f.probe.silencing, false, "B is not held silent for the Robot's notes");
  assert.equal(f.probe.ownsRobotRequest(f.sentRobot[0]), true);
  assert.equal(f.probe.ownsRobotRequest(1), false, "the boot probe's own ids are not ours");
  f.probe.robotPlayed({ requestId: f.sentRobot[0] }, 100);
  f.probe.tick(150);
  assert.ok(Math.abs(f.kept.backingLatencyMs! - 60) < 3, `${f.kept.backingLatencyMs}`);
  assert.equal(f.probe.state, 'requested', "then B's own notes");
  f.probe.played({ requestId: f.sentB[0], generation: 7 }, 300);
  f.probe.tick(400);
  assert.equal(f.probe.state, 'measured', JSON.stringify(f.probe.status()));
  assert.ok(Math.abs(f.probe.advanceMs(0, 1)! - 90) < 4);
});

test("the time spent locating the Robot's notes is not read as B's request travelling", () => {
  // As above, but the tick at 150 spends 30 ms on the Robot's notes, so B is
  // asked at 180. Answered at 300, B's notes were due at 180 + 60 + 300 = 540;
  // they land at 690: 150 ms. Dated from 150 the path would read 165 ms.
  let clockMs = 0;
  const f = fixture({ backingLatencyMs: null, robotChimesAtMs: [410], bChimesAtMs: [690], sendClockMs: () => clockMs });
  f.probe.begin('b:7', 0);
  f.probe.robotPlayed({ requestId: f.sentRobot[0] }, 100);
  clockMs = 180;
  f.probe.tick(150);
  f.probe.played({ requestId: f.sentB[0], generation: 7 }, 300);
  f.probe.tick(400);
  assert.ok(Math.abs(f.probe.micLatencyMs! - 150) < 3, `${f.probe.micLatencyMs}`);
});

test('no Robot leg and no Robot: fails at once instead of waiting', () => {
  const f = fixture({ backingLatencyMs: null, robotAvailable: false });
  f.probe.begin('b:7', 0);
  assert.equal(f.probe.state, 'failed');
  assert.match(f.probe.failureReason!, /no Robot/);
});

test('once per B capture automatically; B may ask again', () => {
  const f = fixture({ bChimesAtMs: [470] });
  f.probe.begin('b:7', 0);
  assert.equal(f.probe.begin('b:7', 50), false);
  assert.equal(f.probe.realign('b:7', 60), false, 'not while one is running');
  f.probe.played({ requestId: f.sentB[0], generation: 7 }, 100);
  f.probe.tick(200);
  assert.equal(f.probe.realign('b:7', 300), true);
  assert.equal(f.sentB.length, 2);
  assert.equal(f.probe.micLatencyMs, null, 'a new measurement replaces the old one');
});

test('notes B never heard (headphones) fail once and release B', () => {
  const f = fixture();
  f.probe.begin('b:7', 0);
  f.probe.played({ requestId: f.sentB[0], generation: 7 }, 100);
  f.probe.tick(200);
  assert.equal(f.probe.state, 'failed');
  assert.match(f.probe.failureReason!, /not heard/);
  assert.equal(f.probe.silencing, false);
  assert.equal(f.probe.advanceMs(0, 1), null);
});

test('a Robot capture replaced during the probe cannot seed the shared backing path', () => {
  const robot = timeline([410], 12);
  const b = timeline([], 7);
  const kept: number[] = [];
  const probe = new ChoirProbe({
    secondary: b.view, backing: robot.view, backingLatencyMs: () => null,
    onBackingMeasured: ms => kept.push(ms), robotAvailable: () => true,
    sendRobot: () => true, sendSecondary: () => true,
    sampleRate: RATE, leadMs: LEAD_MS, searchMarginMs: 1200, minCorrelation: 0.5,
    replyTimeoutMs: 4000, analysisTimeoutMs: 6000, sessionSampleAt: ms => ms * 48,
  });
  probe.begin('b:7', 0);
  probe.robotPlayed({ requestId: 1000000000 }, 100);
  robot.state.generation = 13;
  probe.tick(200);
  assert.deepEqual(kept, []);
  assert.equal(probe.failureReason, 'Robot: capture changed');
});

test('a partial chime 40 ms after its target is rejected on the second Mic', () => {
  const f = fixture();
  const truncated = generateProbeReference(RATE).slice(0, 48 * 130);
  f.b.view.read = (start, count) => {
    const window = new Int16Array(count);
    window.set(truncated, 390 * 48 - start);
    return window;
  };
  f.probe.begin('b:7', 0);
  f.probe.played({ requestId: f.sentB[0], generation: 7 }, 100);
  f.probe.tick(200);
  assert.equal(f.probe.state, 'failed');
  assert.match(f.probe.failureReason!, /implausible latency 40 ms/);
  assert.equal(f.probe.advanceMs(0, 1), null);
});

test('a single ping where the last note would be is not the chime on the second Mic', () => {
  const f = fixture();
  f.b.view.read = (start, count) => Int16Array.from({ length: count }, (_, i) => {
    // 150 ms after its target (350 ms), plus the last note's 330.
    const seconds = (start + i) / RATE - 0.83;
    return seconds < 0 ? 0 : Math.round(6_000 * Math.exp(-70 * seconds) * Math.sin(2 * Math.PI * 1568 * seconds));
  });
  f.probe.begin('b:7', 0);
  f.probe.played({ requestId: f.sentB[0], generation: 7 }, 100);
  f.probe.tick(200);
  assert.equal(f.probe.state, 'failed');
  assert.match(f.probe.failureReason!, /not every note starts/);
});

test('a stale reply, a silent page and a changed capture all end the probe', () => {
  const stale = fixture({ bChimesAtMs: [470] });
  stale.probe.begin('b:7', 0);
  assert.equal(stale.probe.played({ requestId: 99, generation: 7 }, 100), false);
  stale.probe.tick(5_000);
  assert.equal(stale.probe.state, 'failed');
  assert.match(stale.probe.failureReason!, /did not answer/);

  const changed = fixture({ bChimesAtMs: [470] });
  changed.probe.begin('b:7', 0);
  changed.probe.played({ requestId: changed.sentB[0], generation: 7 }, 100);
  changed.b.state.generation = 8;
  changed.probe.tick(200);
  assert.match(changed.probe.failureReason!, /capture changed/);

  const waiting = fixture({ bChimesAtMs: [470] });
  waiting.b.state.total = 1_000;
  waiting.probe.begin('b:7', 0);
  waiting.probe.played({ requestId: waiting.sentB[0], generation: 7 }, 100);
  waiting.probe.tick(200);
  assert.equal(waiting.probe.state, 'analyzing', 'waits for B audio to arrive');
  waiting.probe.tick(7_000);
  assert.equal(waiting.probe.state, 'failed');
});

test('a departed singer’s Robot reply is retired and the same capture can resume', () => {
  const f = fixture({ backingLatencyMs: null });
  f.probe.begin('b:7', 0);
  f.probe.cancelPending();
  assert.equal(f.probe.robotPlayed({ requestId: f.sentRobot[0] }, 100), false);
  assert.equal(f.probe.running, false);
  assert.equal(f.probe.begin('b:7', 200), true);
  assert.notEqual(f.sentRobot[0], f.sentRobot[1]);
});

test('a Take defers a new capture probe without lending it the old capture’s lag', () => {
  const f = fixture({ bChimesAtMs: [470] });
  f.probe.begin('b:7', 0);
  f.probe.played({ requestId: f.sentB[0], generation: 7 }, 100);
  f.probe.tick(200);
  assert.notEqual(f.probe.advanceMs(0, 1), null);
  f.b.state.generation = 8;
  assert.equal(f.probe.begin('b:8', 300, false), false);
  assert.equal(f.probe.advanceMs(0, 1), null);
  assert.equal(f.sentB.length, 1);
  assert.equal(f.probe.begin('b:8', 400, true), true);
  assert.equal(f.probe.begin('b:8', 420, true), false);
  assert.equal(f.sentB.length, 2);
});

test('a control reconnect keeps a measured capture but an explicit handoff remeasures it', () => {
  const f = fixture({ bChimesAtMs: [470] });
  f.probe.begin('b:7', 0);
  f.probe.played({ requestId: f.sentB[0], generation: 7 }, 100);
  f.probe.tick(200);
  f.probe.endCapture(true);
  assert.equal(f.probe.state, 'measured');
  assert.equal(f.probe.begin('b:7', 300), false);
  f.probe.endCapture(false);
  assert.equal(f.probe.advanceMs(0, 1), null);
  assert.equal(f.probe.begin('b:7', 400, false), false, 'a Take defers the new measurement');
  assert.equal(f.probe.begin('b:7', 500), true);
});
