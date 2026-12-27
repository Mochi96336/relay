import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { MicCaptureRecoveryWatchdog } from '../public/mic-capture-recovery.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function snap(
  nowMs: number,
  contextTime: number,
  sampleCursor: number,
  contextState = 'running',
  visible = true,
  inputMuted = false,
) {
  return { nowMs, contextTime, sampleCursor, contextState, visible, inputMuted };
}

/** What app.js passes for each PCM chunk. Its watchdog tick passes no options. */
const PCM_CHUNK = { freshPcm: true, mayRebuild: false };

test('normal capture becomes healthy only after context clock and fresh PCM advance', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 1000 });
  watchdog.start(snap(0, 1, 0));

  assert.equal(watchdog.status().recovering, true);
  assert.equal(watchdog.observe(snap(10, 1.01, 0)).recovered, false);
  assert.equal(watchdog.observe(snap(20, 1.02, 128), { freshPcm: true }).recovered, true);
  assert.equal(watchdog.status().recovering, false);
});

test('processor errors share the one-shot graph-rebuild budget and re-arm only after fresh replacement PCM', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 1_000 });
  watchdog.start(snap(0, 1, 0));

  const first = watchdog.noteProcessorError(snap(10, 1.01, 0));
  assert.deepEqual(first, {
    rebuild: true,
    inFlight: false,
    exhausted: false,
    reason: 'processor-error',
  });

  const duplicate = watchdog.noteProcessorError(snap(11, 1.011, 0));
  assert.equal(duplicate.rebuild, false);
  assert.equal(duplicate.inFlight, true);
  assert.equal(duplicate.exhausted, false);

  watchdog.noteGraphRebuilt(snap(20, 1.02, 0));
  const replacementFailed = watchdog.noteProcessorError(snap(30, 1.03, 0));
  assert.equal(replacementFailed.rebuild, false);
  assert.equal(replacementFailed.inFlight, false);
  assert.equal(replacementFailed.exhausted, true);

  // Only fresh PCM from the replacement graph may close the recovery epoch and
  // re-arm a later, independent processor-error rebuild.
  assert.equal(
    watchdog.observe(snap(40, 1.04, 128), { freshPcm: true }).recovered,
    true,
  );
  const later = watchdog.noteProcessorError(snap(50, 1.05, 128));
  assert.equal(later.rebuild, true);
  assert.equal(later.exhausted, false);
});

test('background foreground without sample progress becomes a capture discontinuity', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ hiddenDiscontinuityMs: 250 });
  watchdog.start(snap(0, 1, 128));
  watchdog.observe(snap(20, 1.02, 256), { freshPcm: true });
  watchdog.noteHidden(snap(100, 1.1, 256, 'suspended', false));

  const foreground = watchdog.noteForeground(snap(500, 1.1, 256, 'running', true));
  assert.equal(foreground.discontinuity, true);
  assert.equal(foreground.rebuild, true);

  // app.js consumes the rebuild decision and starts a new capture generation.
  // Old-generation PCM cannot recover it; only fresh PCM from the installed
  // replacement graph may close this fault epoch.
  watchdog.noteGraphRebuilt(snap(505, 1.1, 0));
  assert.equal(watchdog.observe(snap(510, 1.11, 0)).recovered, false);
  assert.equal(watchdog.observe(snap(520, 1.12, 128), { freshPcm: true }).recovered, true);
});

test('background partial progress followed by a long stall becomes a capture discontinuity', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ hiddenDiscontinuityMs: 250 });
  watchdog.start(snap(0, 1, 128));
  watchdog.noteHidden(snap(100, 1.1, 128, 'running', false));

  // WebKit may deliver a little more PCM after the page hides and only then
  // suspend the graph. That brief progress must not bless the whole hidden
  // interval as one continuous sample clock.
  watchdog.observe(snap(200, 1.2, 256, 'running', false), { freshPcm: true });
  const foreground = watchdog.noteForeground(snap(1_000, 1.2, 256, 'running', true));
  assert.equal(foreground.discontinuity, true);
});

test('foreground immediately rebuilds a sustained input gap already proven while hidden', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ hiddenDiscontinuityMs: 250 });
  watchdog.start(snap(0, 1, 0));
  watchdog.noteHidden(snap(100, 1.1, 0, 'running', false));

  // Before the worklet's sustained-gap hysteresis fires, padded silence still
  // looks like sample progress to the generic watchdog.
  watchdog.observe(snap(1_000, 2.0, 48_000, 'running', false), { freshPcm: true });

  // The explicit gap report is authoritative, but hidden pages do not rebuild.
  const gap = watchdog.noteInputGap(
    snap(1_070, 2.07, 51_456, 'running', false),
    { recovered: false },
  );
  assert.equal(gap.rebuild, false);
  assert.equal(watchdog.status().inputGapActive, true);

  // Foregrounding only 100 ms after the report is below the generic 250 ms
  // discontinuity window. We must still rebuild immediately instead of waiting
  // for the next sustained-gap report.
  const foreground = watchdog.noteForeground(snap(1_170, 2.17, 56_256, 'running', true));
  assert.equal(foreground.discontinuity, true);
  assert.equal(foreground.rebuild, true);
});

test('background capture that keeps producing fresh PCM stays on the same generation', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ hiddenDiscontinuityMs: 250 });
  watchdog.start(snap(0, 1, 128));
  watchdog.noteHidden(snap(100, 1.1, 128, 'running', false));
  watchdog.observe(snap(700, 1.7, 256, 'running', false), { freshPcm: true });
  watchdog.observe(snap(900, 1.9, 384, 'running', false), { freshPcm: true });

  const foreground = watchdog.noteForeground(snap(1_000, 2.0, 384, 'running', true));
  assert.equal(foreground.discontinuity, false);
});

test('running AudioContext without PCM requests one graph rebuild', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));

  assert.equal(watchdog.observe(snap(50, 1.05, 0)).rebuild, false);
  const stalled = watchdog.observe(snap(120, 1.12, 0));
  assert.equal(stalled.contextAdvanced, true);
  assert.equal(stalled.rebuild, true);
  assert.equal(watchdog.observe(snap(140, 1.14, 0)).rebuild, false);
});

test('sustained worklet input gap requests one bounded graph rebuild even while padded PCM advances', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));

  // The worklet preserves sample time by emitting silence, so both the context
  // clock and sample cursor keep moving. Cursor-stall recovery alone therefore
  // cannot detect a physically missing input channel.
  assert.equal(
    watchdog.observe(snap(1_050, 2.05, 50_400), { freshPcm: true }).rebuild,
    false,
  );

  const first = watchdog.noteInputGap(snap(1_070, 2.07, 51_456), { recovered: false });
  assert.equal(first.rebuild, true);
  assert.equal(first.reason, 'input-gap');
  assert.equal(watchdog.status().recovering, true);

  // Silence padding keeps producing ArrayBuffers. Once the worklet has
  // positively identified the source gap, those buffers must not satisfy the
  // fresh-PCM recovery gate.
  const padded = watchdog.observe(snap(1_100, 2.10, 52_416), { freshPcm: true });
  assert.equal(padded.recovered, false);
  assert.equal(watchdog.status().recovering, true);

  // The worklet can report another sustained-gap tranche while the same gap
  // continues. That evidence must not create a rebuild storm.
  const repeated = watchdog.noteInputGap(snap(2_140, 3.14, 102_912), { recovered: false });
  assert.equal(repeated.rebuild, false);
});

test('app promotes current-graph input-gap evidence into capture-graph recovery', () => {
  const gapAt = app.indexOf("if (event.data?.type === 'input-gap')");
  assert.ok(gapAt >= 0);
  // Bound by the handler's own rebuild call rather than a fixed character
  // budget, so explanatory comments inside the handler cannot hide it.
  const rebuildAt = app.indexOf("rebuildPublisherCaptureGraph('input-gap')", gapAt);
  assert.ok(rebuildAt > gapAt);
  const gapHandler = app.slice(gapAt, rebuildAt + 64);
  assert.match(gapHandler, /micCaptureRecovery\.noteInputGap\(captureSnapshot\(\), \{\s*recovered:/);
  assert.match(gapHandler, /rebuildPublisherCaptureGraph\('input-gap'\)/);
});

test('suspended or interrupted context requests resume without generation-storm rebuilds', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));

  const suspended = watchdog.observe(snap(150, 1, 0, 'suspended'));
  assert.equal(suspended.resume, true);
  assert.equal(suspended.rebuild, false);

  const interrupted = watchdog.observe(snap(300, 1, 0, 'interrupted'));
  assert.equal(interrupted.resume, true);
  assert.equal(interrupted.rebuild, false);
});

test('graph rebuild requires fresh PCM before recovery is accepted', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));
  assert.equal(watchdog.observe(snap(120, 1.12, 0)).rebuild, true);

  watchdog.noteGraphRebuilt(snap(130, 1.13, 0));
  assert.equal(watchdog.status().rebuildRequested, false);
  assert.equal(watchdog.observe(snap(140, 1.14, 0)).recovered, false);
  assert.equal(watchdog.observe(snap(150, 1.15, 128), { freshPcm: true }).recovered, true);
});

test('replacement graph cannot spend another rebuild before fresh PCM proves recovery', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));

  const firstGap = watchdog.noteInputGap(
    snap(1_070, 2.07, 51_456),
    { recovered: false },
  );
  assert.equal(firstGap.rebuild, true);

  // The action succeeded in replacing the graph, but the replacement has not
  // produced any real microphone PCM yet.
  watchdog.noteGraphRebuilt(snap(1_080, 2.08, 0));

  // A permanently broken source can make the replacement worklet prove the
  // same sustained gap again. Bounded recovery must not turn that into an
  // unbounded generation/reconnect loop.
  const secondGap = watchdog.noteInputGap(
    snap(2_150, 3.15, 51_456),
    { recovered: false },
  );
  assert.equal(
    secondGap.rebuild,
    false,
    'a successful graph replacement must spend the rebuild budget until fresh PCM recovers',
  );
});

test('replacement graph cannot repeat a generic PCM-stall rebuild before fresh PCM', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));

  assert.equal(watchdog.observe(snap(120, 1.12, 0)).rebuild, true);
  watchdog.noteGraphRebuilt(snap(130, 1.13, 0));

  const repeated = watchdog.observe(snap(260, 1.26, 0));
  assert.equal(
    repeated.rebuild,
    false,
    'cursor-stall recovery must share the same spent cross-graph action budget',
  );
  assert.equal(watchdog.status().rebuildBudgetSpent, true);
});

// 2026-12-26: an iPhone Mic started twice with no samples at all. The rebuilt
// graph ran on the same AudioContext and stayed silent, and nothing followed:
// the singer had to reload the page.
test('a rebuilt graph that stays silent gets a new AudioContext once, and then gives up', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100, giveUpAfterMs: 300 });
  watchdog.start(snap(0, 1, 0));
  const stalled = watchdog.observe(snap(120, 1.12, 0));
  assert.equal(stalled.rebuild, true);
  assert.equal(stalled.replaceContext, false, 'the graph is rebuilt first');
  watchdog.noteGraphRebuilt(snap(130, 1.12, 0));

  assert.equal(watchdog.observe(snap(220, 1, 0)).replaceContext, false);
  const silent = watchdog.observe(snap(240, 1, 0));
  assert.equal(silent.rebuild, false);
  assert.equal(silent.replaceContext, true);
  assert.equal(silent.reason, 'context-silent');
  assert.equal(silent.exhausted, false);

  const inFlight = watchdog.observe(snap(900, 1, 0));
  assert.equal(inFlight.replaceContext, false);
  assert.equal(inFlight.exhausted, false, 'the replacement has not been tried yet');

  watchdog.noteGraphRebuilt(snap(1_000, 0, 0));
  const waiting = watchdog.observe(snap(1_250, 0.25, 0));
  assert.equal(waiting.replaceContext, false, 'a second new context would be a loop');
  assert.equal(waiting.exhausted, false);
  assert.equal(watchdog.observe(snap(1_300, 0.3, 0)).exhausted, true);
});

test('audio from the replacement context starts the recovery steps over once it has held', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100, giveUpAfterMs: 300, holdAfterMs: 200 });
  const replaced = (heardForMs: number) => {
    watchdog.start(snap(0, 1, 0));
    watchdog.observe(snap(120, 1.12, 0));
    watchdog.noteGraphRebuilt(snap(130, 1.12, 0));
    assert.equal(watchdog.observe(snap(240, 1.12, 0)).replaceContext, true);
    watchdog.noteGraphRebuilt(snap(300, 0, 0));
    assert.equal(watchdog.observe(snap(320, 0.02, 960), { freshPcm: true }).recovered, true);
    for (let ms = 20; ms <= heardForMs; ms += 20) {
      watchdog.observe(snap(320 + ms, 0.02 + ms / 1_000, 960 * (1 + ms / 20)), { freshPcm: true });
    }
    const until = 320 + heardForMs;
    return (ms: number) => watchdog.observe(snap(until + ms, 0.02 + (heardForMs + ms) / 1_000, 960 * (1 + heardForMs / 20)));
  };

  const same = replaced(180);
  const again = same(120);
  assert.equal(again.rebuild || again.replaceContext, false, 'the same fault: both steps have been tried');
  assert.equal(same(290).exhausted, false);
  assert.equal(same(300).exhausted, true);

  assert.equal(replaced(200)(120).rebuild, true, 'a separate fault starts from the graph again');
});

test('nothing is claimed while another repair of the capture runs', () => {
  let busy = false;
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100, giveUpAfterMs: 300, busy: () => busy });
  const quiet = (nowMs: number) => {
    const { rebuild, replaceContext, exhausted } = watchdog.observe(snap(nowMs, 1 + nowMs / 1_000, 0));
    return { rebuild, replaceContext, exhausted };
  };
  const nothing = { rebuild: false, replaceContext: false, exhausted: false };

  busy = true;
  watchdog.start(snap(0, 1, 0));
  assert.deepEqual(quiet(120), nothing);
  assert.equal(watchdog.noteProcessorError(snap(130, 1, 0)).rebuild, false);
  assert.equal(watchdog.noteInputGap(snap(140, 1, 0)).rebuild, false);
  watchdog.noteInputGap(snap(150, 1, 0), { recovered: true });
  assert.equal(watchdog.status().rebuildRequested, false, 'a claim nobody carries out would block every later one');
  busy = false;
  assert.deepEqual(quiet(260), { ...nothing, rebuild: true });
  watchdog.noteGraphRebuilt(snap(270, 1, 0));

  busy = true;
  assert.deepEqual(quiet(380), nothing);
  busy = false;
  assert.deepEqual(quiet(390), { ...nothing, replaceContext: true });
  watchdog.noteGraphRebuilt(snap(400, 0, 0));

  busy = true;
  assert.deepEqual(quiet(710), nothing);
  busy = false;
  assert.deepEqual(quiet(720), { ...nothing, exhausted: true });
});

test('time the capture could not deliver is not counted against its AudioContext', () => {
  for (const [name, state, visible, muted] of [
    ['still resuming', 'suspended', true, false],
    ['interrupted by the phone', 'interrupted', true, false],
    ['hidden', 'running', false, false],
    ['muted by the phone', 'running', true, true],
  ] as const) {
    const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100, giveUpAfterMs: 300 });
    watchdog.start(snap(0, 1, 0));
    watchdog.observe(snap(120, 1.01, 0));
    watchdog.noteGraphRebuilt(snap(130, 1.01, 0));
    for (let nowMs = 200; nowMs <= 2_000; nowMs += 100) {
      assert.equal(watchdog.observe(snap(nowMs, 1, 0, state, visible, muted)).replaceContext, false, name);
    }
    assert.equal(watchdog.observe(snap(2_050, 1.05, 0)).replaceContext, false, `${name}: only 50 ms back`);
    assert.equal(watchdog.observe(snap(2_100, 1.1, 0)).replaceContext, true, name);
  }
});

test('a missing input on the rebuilt graph is reported, not answered with a new AudioContext', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100, giveUpAfterMs: 300 });
  watchdog.start(snap(0, 1, 0));
  watchdog.noteInputGap(snap(1_070, 2.07, 51_456), { recovered: false });
  watchdog.noteGraphRebuilt(snap(1_080, 2.08, 0));
  watchdog.noteInputGap(snap(2_150, 3.15, 51_456), { recovered: false });
  // The worklet runs and pads the gap with silence, so the context is working.
  for (let step = 1; step <= 10; step += 1) {
    const decision = watchdog.observe(snap(2_150 + step * 100, 3.15 + step / 10, 51_456 + step * 4_800), { freshPcm: true });
    assert.equal(decision.replaceContext, false);
    assert.equal(decision.exhausted, false);
  }
});

// Drives the watchdog as the page does, once every 250 ms, through a capture
// that never sends. `clock(nowMs)` is the context's clock in milliseconds.
function silentCapture(clock: (nowMs: number) => number, untilMs: number, freeze: [number, number] | null = null) {
  const watchdog = new MicCaptureRecoveryWatchdog();
  const at = (nowMs: number) => snap(nowMs, 1 + clock(nowMs) / 1_000, 0);
  watchdog.start(at(0));
  for (let nowMs = 250; nowMs <= untilMs; nowMs += 250) {
    if (freeze && nowMs > freeze[0] && nowMs < freeze[1]) continue;
    const { rebuild, replaceContext, reason } = watchdog.observe(at(nowMs));
    if (rebuild || replaceContext) return { nowMs, repair: rebuild ? 'graph' : 'context', reason, watchdog, at };
  }
  return null;
}
const repairOf = (...args: Parameters<typeof silentCapture>) => {
  const { nowMs, repair, reason } = silentCapture(...args) ?? {};
  return { nowMs, repair, reason };
};

test('a clock that stood still for the whole stall skips the new graph', () => {
  const context = { repair: 'context', reason: 'context-clock-stopped' };
  assert.deepEqual(repairOf(() => 0, 9_000), { nowMs: 1_500, ...context });
  assert.deepEqual(repairOf((ms) => Math.min(ms, 20), 9_000), { nowMs: 1_750, ...context },
    'a clock that ran 20 ms and stopped');
});

test('a clock that moves, however slowly or with pauses, gets the new graph', () => {
  const graph = { repair: 'graph', reason: 'pcm-stall' };
  for (const speed of [1, 0.4, 0.05]) assert.deepEqual(repairOf((ms) => ms * speed, 9_000), { nowMs: 1_500, ...graph }, `at ${speed}`);
  assert.deepEqual(repairOf((ms) => (ms === 1_500 ? 1_250 : ms), 9_000), { nowMs: 1_500, ...graph }, 'flat for the look that decides');
  // It moved into the silence, so it did not cause it: no wait for the pause to end.
  assert.deepEqual(repairOf((ms) => (ms < 1_250 ? ms : Math.max(1_250, ms - 600)), 9_000), { nowMs: 1_500, ...graph });
  // Flat from the start, then back: the graph at the first look that sees it.
  assert.deepEqual(repairOf((ms) => Math.max(0, ms - 1_300), 9_000), { nowMs: 1_500, ...graph });
  assert.deepEqual(repairOf((ms) => Math.floor(ms / 500) * 500, 9_000), { nowMs: 1_500, ...graph });
});

test('a page that slept does not take the time for a stopped clock', () => {
  const graph = { nowMs: 60_500, repair: 'graph', reason: 'pcm-stall' };
  assert.deepEqual(repairOf((ms) => Math.min(ms, 500), 70_000, [500, 60_500]), graph);
  assert.deepEqual(repairOf(() => 0, 70_000, [1_250, 60_500]), graph, 'flat before it slept as well');
});

test('a clock that comes back before its context is closed keeps it', () => {
  const stopped = () => silentCapture(() => 0, 9_000)!;
  assert.equal(stopped().watchdog.confirmContextReplacement(snap(1_900, 1, 0)), true);

  const seenAtOnce = stopped();
  assert.equal(seenAtOnce.watchdog.confirmContextReplacement(snap(1_900, 1.1, 0)), false);
  const seenByLook = stopped();
  seenByLook.watchdog.observe(snap(1_750, 1.1, 0));
  assert.equal(seenByLook.watchdog.confirmContextReplacement(snap(1_900, 1.1, 0)), false);

  // Still no samples: the usual steps from the graph on, though the clock has
  // stopped again.
  for (const { watchdog } of [seenAtOnce, seenByLook]) {
    assert.equal(watchdog.observe(snap(2_000, 1, 0)).reason, 'pcm-stall');
    watchdog.noteGraphRebuilt(snap(2_010, 1, 0));
    watchdog.observe(snap(3_000, 1, 0));
    assert.equal(watchdog.observe(snap(3_510, 1, 0)).reason, 'context-silent');
  }
});

test('the watchdog acts on every recovery step it decides', () => {
  const start = app.indexOf('function startCaptureWatchdog(');
  const end = app.indexOf('function advanceCaptureGeneration(', start);
  assert.ok(start >= 0 && end > start);
  const watchdog = app.slice(start, end);
  assert.match(watchdog, /decision\.rebuild\) \{[^}]*void rebuildPublisherCaptureGraph\(decision\.reason\)/);
  assert.match(watchdog, /decision\.replaceContext\) \{[^}]*void rebuildPublisherAudioContext\(\{ captureSilent: true, reason: decision\.reason \}\)/);
  assert.match(watchdog, /decision\.exhausted\) \{[\s\S]*finishMicrophoneSession\('pcm-stall-repeated', \{ releaseMic: false \}\)/,
    'giving up must leave Retry Mic to the owner instead of a silent Mic');
});

test('app rebuild failure terminates local capture into bounded Mic reconnect grace', () => {
  const start = app.indexOf('function rebuildPublisherCaptureGraph(reason)');
  const end = app.indexOf('async function stop(', start);
  assert.ok(start >= 0 && end > start);
  const rebuild = app.slice(start, end);
  assert.match(
    rebuild,
    /finishMicrophoneSession\('capture-rebuild-failed', \{[\s\S]*releaseMic: false/,
    'damaged local capture must close its publisher transport without bypassing server Mic reconnect grace',
  );
  assert.doesNotMatch(rebuild, /noteGraphRebuildFailed|rearmRebuild/);

  const stopStart = app.indexOf('async function stop(');
  const stopEnd = app.indexOf('async function startPublisher', stopStart);
  assert.ok(stopStart >= 0 && stopEnd > stopStart);
  const stop = app.slice(stopStart, stopEnd);
  assert.match(stop, /const retired = publisherSession\.retire\(\)/);
  assert.match(stop, /micCaptureRecovery\.stop\(\)/);

  const releaseStart = app.indexOf("window.addEventListener('relay-release-microphone'");
  const sliderStart = app.indexOf('listenForSingerInput(', releaseStart);
  assert.ok(releaseStart >= 0 && sliderStart > releaseStart);
  const explicitRelease = app.slice(releaseStart, sliderStart);
  assert.match(
    explicitRelease,
    /finishMicrophoneSession\('released', \{[\s\S]*releaseMic: true/,
    'an intentional Release Mic must remain terminal and bypass reconnect grace',
  );
});

test('old graph PCM cannot rearm the rebuild budget while replacement is in flight', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));

  assert.equal(
    watchdog.noteInputGap(snap(1_070, 2.07, 51_456), { recovered: false }).rebuild,
    true,
  );
  assert.equal(watchdog.status().rebuildRequested, true);
  assert.equal(watchdog.status().rebuildBudgetSpent, true);

  // rebuildPublisherCaptureGraph() starts from a Promise microtask. The old
  // worklet can therefore queue a source-recovered event and one final real
  // PCM chunk after the rebuild decision but before graph replacement runs.
  watchdog.noteInputGap(snap(1_080, 2.08, 51_456), { recovered: true });
  const oldGraphPcm = watchdog.observe(
    snap(1_090, 2.09, 51_584),
    { freshPcm: true },
  );
  assert.equal(
    oldGraphPcm.recovered,
    false,
    'PCM from the graph being retired cannot prove its replacement recovered',
  );
  assert.equal(watchdog.status().rebuildRequested, true);
  assert.equal(watchdog.status().rebuildBudgetSpent, true);

  // Only PCM that arrives after the successful replacement has reset the
  // recovery baseline may begin the next independent fault epoch.
  watchdog.noteGraphRebuilt(snap(1_100, 2.10, 0));
  assert.equal(watchdog.status().rebuildRequested, false);
  assert.equal(watchdog.status().rebuildBudgetSpent, true);
  assert.equal(
    watchdog.observe(snap(1_120, 2.12, 128), { freshPcm: true }).recovered,
    true,
  );
  assert.equal(watchdog.status().rebuildBudgetSpent, false);
});

test('foreground discontinuity cannot bypass a spent rebuild budget', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ hiddenDiscontinuityMs: 250 });
  watchdog.start(snap(0, 1, 0));

  assert.equal(
    watchdog.noteInputGap(snap(1_070, 2.07, 51_456), { recovered: false }).rebuild,
    true,
  );
  watchdog.noteGraphRebuilt(snap(1_080, 2.08, 0));

  watchdog.noteHidden(snap(1_100, 2.10, 0, 'running', false));
  watchdog.noteInputGap(
    snap(2_170, 3.17, 51_456, 'running', false),
    { recovered: false },
  );
  const foreground = watchdog.noteForeground(
    snap(2_270, 3.27, 56_256, 'running', true),
  );

  assert.equal(foreground.discontinuity, true);
  assert.equal(
    foreground.rebuild,
    false,
    'foreground recovery must consume the same bounded rebuild authority',
  );
});

test('fresh PCM recovery rearms one future graph rebuild budget', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));

  assert.equal(
    watchdog.noteInputGap(snap(1_070, 2.07, 51_456), { recovered: false }).rebuild,
    true,
  );
  watchdog.noteGraphRebuilt(snap(1_080, 2.08, 0));

  // Real PCM from the replacement graph proves recovery and begins a new fault
  // epoch. A later independent sustained gap may then spend one rebuild again.
  assert.equal(
    watchdog.observe(snap(1_100, 2.10, 128), { freshPcm: true }).recovered,
    true,
  );
  assert.equal(
    watchdog.noteInputGap(snap(2_170, 3.17, 51_584), { recovered: false }).rebuild,
    true,
  );
});

test('foreground recovery consumes the watchdog rebuild decision instead of bypassing its budget', () => {
  const start = app.indexOf('function recoverPublisherAudio()');
  const end = app.indexOf('function schedulePublisherReconnect', start);
  assert.ok(start >= 0 && end > start);
  const foreground = app.slice(start, end);
  assert.match(foreground, /if \(foreground\.rebuild\) void rebuildPublisherCaptureGraph\('foreground-discontinuity'\)/);
  assert.doesNotMatch(foreground, /if \(foreground\.discontinuity\) void rebuildPublisherCaptureGraph/);
});

test('muted track PCM advances time but cannot prove capture recovery', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));
  assert.equal(
    watchdog.observe(snap(20, 1.02, 128), { freshPcm: true }).recovered,
    true,
  );

  watchdog.beginRecovery(snap(30, 1.03, 128), 'input-muted');

  const mutedPcm = watchdog.observe(
    snap(50, 1.05, 256),
    { freshPcm: false },
  );
  assert.equal(mutedPcm.sampleAdvanced, true);
  assert.equal(
    mutedPcm.recovered,
    false,
    'timeline progress from a muted track is not fresh microphone evidence',
  );
  assert.equal(watchdog.status().recovering, true);

  const unmutedPcm = watchdog.observe(
    snap(70, 1.07, 384),
    { freshPcm: true },
  );
  assert.equal(unmutedPcm.recovered, true);
  assert.equal(watchdog.status().recovering, false);
});

test('explicit source mute fences every graph-rebuild path without spending the rebuild budget', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({
    stallAfterMs: 100,
    hiddenDiscontinuityMs: 100,
  });
  watchdog.start(snap(0, 1, 0));

  const gap = watchdog.noteInputGap(
    snap(120, 1.12, 128, 'running', true, true),
    { recovered: false },
  );
  assert.equal(gap.rebuild, false);
  assert.equal(watchdog.status().inputGapActive, true);
  assert.equal(watchdog.status().rebuildBudgetSpent, false);

  watchdog.noteHidden(snap(130, 1.13, 128, 'running', false, true));
  const foreground = watchdog.noteForeground(
    snap(300, 1.30, 128, 'running', true, true),
  );
  assert.equal(foreground.discontinuity, true);
  assert.equal(foreground.rebuild, false);
  assert.equal(watchdog.status().rebuildBudgetSpent, false);

  const stalled = watchdog.observe(
    snap(500, 1.50, 128, 'running', true, true),
  );
  assert.equal(stalled.rebuild, false);
  assert.equal(watchdog.status().rebuildBudgetSpent, false);

  watchdog.beginRecovery(
    snap(520, 1.52, 128, 'running', true, false),
    'input-unmuted',
  );
  const unmutedGap = watchdog.observe(
    snap(770, 1.77, 12_128, 'running', true, false),
  );
  assert.equal(unmutedGap.rebuild, true);
  assert.equal(unmutedGap.reason, 'input-gap');
  assert.equal(watchdog.status().rebuildBudgetSpent, true);
});

test('unmute gives natural recovery one watchdog tick before consuming retained gap authority', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({
    stallAfterMs: 1_500,
    hiddenDiscontinuityMs: 250,
  });
  watchdog.start(snap(0, 1, 0));
  watchdog.noteInputGap(
    snap(1_070, 2.07, 51_456, 'running', true, true),
    { recovered: false },
  );
  assert.equal(watchdog.status().inputGapActive, true);
  assert.equal(watchdog.status().rebuildBudgetSpent, false);

  const naturallyRecovered = new MicCaptureRecoveryWatchdog({
    stallAfterMs: 1_500,
    hiddenDiscontinuityMs: 250,
  });
  naturallyRecovered.start(snap(0, 1, 0));
  naturallyRecovered.noteInputGap(
    snap(1_070, 2.07, 51_456, 'running', true, true),
    { recovered: false },
  );
  naturallyRecovered.beginRecovery(
    snap(1_100, 2.10, 52_896, 'running', true, false),
    'input-unmuted',
  );
  // The worklet pads a gap with silence, so chunks keep coming until it ends.
  naturallyRecovered.observe(snap(1_105, 2.105, 53_136), PCM_CHUNK);
  naturallyRecovered.noteInputGap(
    snap(1_110, 2.11, 53_376, 'running', true, false),
    { recovered: true },
  );
  const recovered = naturallyRecovered.observe(
    snap(1_250, 2.25, 60_096, 'running', true, false),
    PCM_CHUNK,
  );
  assert.equal(recovered.rebuild, false);
  assert.equal(recovered.recovered, true);
  assert.equal(naturallyRecovered.status().rebuildBudgetSpent, false);
  assert.equal(
    naturallyRecovered.observe(snap(2_800, 3.80, 60_096)).rebuild,
    true,
    'a later stall must still be repaired',
  );

  watchdog.beginRecovery(
    snap(1_100, 2.10, 52_896, 'running', true, false),
    'input-unmuted',
  );
  const paddedChunk = watchdog.observe(snap(1_120, 2.12, 53_856), PCM_CHUNK);
  assert.equal(paddedChunk.rebuild, false);
  assert.equal(
    watchdog.status().rebuildBudgetSpent,
    false,
    'a chunk must not spend the rebuild that only the watchdog carries out',
  );
  const persistentGap = watchdog.observe(
    snap(1_250, 2.25, 60_096, 'running', true, false),
  );
  assert.equal(
    persistentGap.rebuild,
    true,
    'a gap surviving unmute until the next watchdog tick must consume the preserved rebuild budget',
  );
  assert.equal(watchdog.status().rebuildBudgetSpent, true);
});

test('app includes explicit track mute in every capture-recovery snapshot', () => {
  const snapshotAt = app.indexOf('function captureSnapshot()');
  const watchdogAt = app.indexOf('function stopCaptureWatchdog()', snapshotAt);
  assert.ok(snapshotAt >= 0 && watchdogAt > snapshotAt);
  const snapshot = app.slice(snapshotAt, watchdogAt);
  assert.match(snapshot, /inputMuted:\s*captureInputMuted/);
});

test('app excludes muted-track buffers from fresh PCM recovery evidence', () => {
  const bufferAt = app.indexOf('const chunkFirstSampleIndex = captureSampleCursor;');
  const packetizeAt = app.indexOf('const pending = splitPcmForPacketLimit(', bufferAt);
  assert.ok(bufferAt >= 0 && packetizeAt > bufferAt);
  const bufferHandler = app.slice(bufferAt, packetizeAt);

  assert.match(
    bufferHandler,
    /micCaptureRecovery\.observe\(captureSnapshot\(\), \{\s*freshPcm: !dispatch\.stale && captureInputMuted !== true,\s*mayRebuild: false,?\s*\}\)/,
    'only fresh dispatch from an unmuted input can prove capture recovery, and it never claims a rebuild',
  );
  assert.doesNotMatch(
    bufferHandler,
    /freshPcm:\s*(?:true|captureInputMuted !== true)[,}]/,
    'neither muted PCM nor stale MessagePort backlog may count as fresh capture evidence',
  );
});

test('socket reconnect cannot count as capture recovery evidence', () => {
  const watchdog = new MicCaptureRecoveryWatchdog({ stallAfterMs: 100 });
  watchdog.start(snap(0, 1, 0));

  assert.equal(watchdog.observe(snap(50, 1.05, 0)).recovered, false);
  assert.equal(watchdog.status().recovering, true);
  assert.doesNotMatch(
    MicCaptureRecoveryWatchdog.toString(),
    /WebSocket|publisherActive|socket/,
    'the liveness state machine must remain sample/clock driven',
  );
});

test('app rebuild path advances generation and replaces the graph instead of splicing sample clocks', () => {
  assert.match(app, /function advanceCaptureGeneration\(reason\)[\s\S]*publisherSession\.advanceGeneration\(reason\)[\s\S]*captureSampleCursor = 0[\s\S]*capturePacketSequence = 0/);
  assert.match(app, /function rebuildPublisherCaptureGraph\(reason\)[\s\S]*advanceCaptureGeneration\(reason\)[\s\S]*installCaptureGraph/);
  assert.match(app, /micCaptureRecovery\.noteGraphRebuilt\(captureSnapshot\(\)\)/);
});

test('reconnect preserves a healthy generation while graph recovery re-registers the new one', () => {
  assert.match(app, /function schedulePublisherReconnect\(\s*sessionEpoch = publisherSession\.epoch,\s*expectedGeneration = publisherSession\.generation >>> 0,\s*\)/);
  assert.match(app, /async function connectPublisherSocket\(\s*sessionEpoch = publisherSession\.epoch,\s*expectedGeneration = publisherSession\.generation >>> 0,\s*\)/);
  assert.match(app, /captureGeneration: expectedGeneration/);
  assert.match(app, /restartPublisherConnectionForGeneration\(sessionEpoch, generation\)/);
});

test('stale async socket continuation and stale worklet messages cannot mutate replacement capture', () => {
  assert.match(app, /const ws = await connectSocket\(\(\) => isCurrentPublisherCapture\(sessionEpoch, expectedGeneration\)\);[\s\S]*!isCurrentPublisherCapture\(sessionEpoch, expectedGeneration\)[\s\S]*ws\.close\(\)/);
  assert.match(app, /if \(!captureGraphIsCurrent\(graph\)\) return;/);
});

test('track callbacks survive graph-generation changes but stay fenced to the Mic session', () => {
  assert.match(app, /const captureIsCurrent = \(\) => isCurrentPublisherSession\(sessionEpoch\)[\s\S]*publisherSession\.stream === captureStream[\s\S]*publisherSession\.context !== null/);
  assert.doesNotMatch(app, /const captureIsCurrent = \(\) => isCurrentPublisherCapture\(sessionEpoch, generation\)/);
});

test('background lifecycle fences media recovery before timers can freeze', () => {
  const helperAt = app.indexOf('function notePublisherBackgrounded()');
  const visibilityAt = app.indexOf("document.addEventListener('visibilitychange'", helperAt);
  const pageshowAt = app.indexOf("window.addEventListener('pageshow'", visibilityAt);
  assert.ok(helperAt >= 0 && visibilityAt > helperAt && pageshowAt > visibilityAt);

  const helper = app.slice(helperAt, visibilityAt);
  const boundaryAt = helper.indexOf('audioTransport.noteSourceIneligibleBoundary()');
  const captureHiddenAt = helper.indexOf('micCaptureRecovery.noteHidden(captureSnapshot())');
  assert.ok(boundaryAt >= 0, 'background lifecycle must synchronously fence media-path diagnostics');
  assert.ok(
    captureHiddenAt > boundaryAt,
    'media-path boundary must be recorded before hidden-page timer suspension can intervene',
  );

  const lifecycle = app.slice(visibilityAt, pageshowAt);
  assert.match(lifecycle, /notePublisherBackgrounded\(\)/);
  assert.match(
    lifecycle,
    /window\.addEventListener\('pagehide', \(\) => \{[\s\S]*?notePublisherBackgrounded\(\);\s*\}\)/,
    'pagehide/BFCache suspension must share the same synchronous source fence',
  );
});

test('foreground and unmute do not claim recovery before fresh PCM', () => {
  const unmuteAt = app.indexOf("track?.addEventListener('unmute'");
  const endedAt = app.indexOf("track?.addEventListener('ended'", unmuteAt);
  assert.ok(unmuteAt >= 0 && endedAt > unmuteAt);
  const unmute = app.slice(unmuteAt, endedAt);
  assert.doesNotMatch(unmute, /announceCaptureRecovered\(/);
  assert.match(unmute, /beginCaptureRecovery\('input-unmuted'/);

  const foregroundAt = app.indexOf('function recoverPublisherAudio');
  const reconnectAt = app.indexOf('function schedulePublisherReconnect', foregroundAt);
  assert.ok(foregroundAt >= 0 && reconnectAt > foregroundAt);
  const foreground = app.slice(foregroundAt, reconnectAt);
  assert.doesNotMatch(foreground, /announceCaptureRecovered\(/);
  assert.match(foreground, /micCaptureRecovery\.noteForeground/);
});
