import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { PublisherSession } from '../public/publisher-session.js';
import { functionCode, readSourceContract } from './support/source-contract.js';
const source = readSourceContract('public/app.js');

function harness(load: () => Promise<void> = async () => {}) {
  const events: string[] = [];
  const contexts: any[] = [];
  const old = { close: async () => { events.push('close-old'); } };
  const stream = { id: 'retained-track', getTracks: () => [] };
  const session = new PublisherSession({ closeMedia() {} });
  const epoch = session.activate(session.beginStartup(), {
    stream: stream as unknown as MediaStream, context: old as unknown as AudioContext, encoder: null,
  })!;
  const graph = { epoch: 1, sessionEpoch: epoch, stream, context: old, dispose() { events.push('dispose'); } };
  session.adoptGraph(epoch, graph as unknown as import('../public/mic-capture-graph.js').MicCaptureGraph);
  const env: any = { publisherSession: session,
    micCodecConfig: { opus: false },
    setTimeout, clearTimeout, setInterval, clearInterval, console: { warn() {}, error() {} },
    isCurrentPublisherCapture: (epoch: number, gen: number) => session.isCurrentCapture(epoch, gen),
    isCurrentPublisherSession: (epoch: number) => session.isCurrentSession(epoch),
    advanceCaptureGeneration: () => { events.push('generation'); return session.advanceGeneration('test'); },
    installCaptureGraph: (_epoch: number, s: object, c: object) => {
      assert.equal(s, stream); assert.equal(c, contexts[0]); events.push('install'); return {};
    },
    micCaptureRecovery: {
      noteGraphRebuilt: () => events.push('measured-recovery'),
      confirmContextReplacement: () => true,
    },
    captureSnapshot: () => ({ visible: true, inputMuted: false, contextState: 'suspended' }),
    restartPublisherConnectionForGeneration: () => events.push('reconnect'),
    startCaptureWatchdog: () => events.push('watchdog'),
    shouldRequestAudioResume: () => false,
    releaseSharedAudioOutput: async () => { events.push('release-output'); },
    finishMicrophoneSession: async (reason: string) => { events.push(`stop:${reason}`); },
  };
  env.AudioContext = class {
    state = 'suspended';
    audioWorklet = { addModule: load };
    constructor() { contexts.push(this); }
    async resume() { this.state = 'running'; }
    addEventListener() {}
    async close() { this.state = 'closed'; events.push('close-new'); }
  };
  const context = vm.createContext(env);
  vm.runInContext(functionCode(source, 'rebuildPublisherAudioContext'), context);
  return { env, events, contexts,
    run: () => vm.runInContext('rebuildPublisherAudioContext()', context),
    runSilent: () => vm.runInContext('rebuildPublisherAudioContext({ captureSilent: true })', context) };
}

test('full recovery replaces context, keeps the track and advances capture before reconnecting', async () => {
  const h = harness();
  const generation = h.env.publisherSession.generation;
  const first = h.run();
  assert.equal(h.run(), first, 'overlapping rebuilds share one operation');
  assert.equal(await first, true);
  assert.equal(h.env.publisherSession.context, h.contexts[0]);
  assert.equal(h.env.publisherSession.generation, (generation + 1) >>> 0);
  assert.deepEqual(h.events, ['dispose','close-old','generation','install','measured-recovery','reconnect','watchdog']);
  assert.equal(h.env.publisherSession.recovering, false);
});

test('retired preparation closes its new context without modifying the newer Mic session', async () => {
  let finish!: () => void;
  const h = harness(() => new Promise<void>(resolve => { finish = resolve; }));
  const generation = h.env.publisherSession.generation;
  const first = h.run();
  await Promise.resolve();
  h.env.publisherSession.retire();
  const newOwner = {};
  h.env.publisherSession.activate(h.env.publisherSession.beginStartup(), {
    stream: {}, context: newOwner, encoder: null,
  });
  finish();
  assert.equal(await first, false);
  assert.deepEqual(h.events, ['close-new']);
  assert.equal(h.env.publisherSession.context, newOwner);
  assert.equal(h.env.publisherSession.generation, generation);
});

test('failed context preparation preserves the existing Mic and closes the failed context', async () => {
  const h = harness(async () => { throw Error('load failed'); });
  const generation = h.env.publisherSession.generation;
  assert.equal(await h.run(), false);
  assert.deepEqual(h.events, ['close-new']);
  assert.equal(h.env.publisherSession.generation, generation);
});

// Safari plays all of a page's contexts through one output. One that joins a
// stopped output reads "running" and stays silent, so a silent capture has to
// be gone before its replacement starts (WebKit SharedAudioDestination).
test('a silent capture leaves the shared output before its replacement starts', async () => {
  const h = harness(async () => { h.events.push('start-new'); });
  const generation = h.env.publisherSession.generation;
  const first = h.runSilent();
  assert.equal(h.runSilent(), first, 'overlapping rebuilds share one operation');
  assert.equal(await first, true);
  assert.deepEqual(h.events, ['release-output', 'dispose', 'close-old', 'start-new',
    'generation', 'install', 'measured-recovery', 'reconnect', 'watchdog']);
  assert.equal(h.env.publisherSession.context, h.contexts[0]);
  assert.equal(h.env.publisherSession.generation, (generation + 1) >>> 0, 'one new capture generation');
  assert.equal(h.env.publisherSession.recovering, false);
});

test('a silent capture whose replacement will not start is ended for Retry Mic', async () => {
  const h = harness(async () => { throw Error('load failed'); });
  assert.equal(await h.runSilent(), false);
  assert.deepEqual(h.events, ['release-output', 'dispose', 'close-old', 'stop:context-rebuild-failed']);

  const none = harness();
  none.env.AudioContext = class { constructor() { throw Error('too many contexts'); } };
  assert.equal(await none.runSilent(), false);
  assert.deepEqual(none.events, ['release-output', 'stop:context-rebuild-failed']);
});

test('a Mic released while its silent context is being replaced is left alone', async () => {
  const h = harness();
  let released!: () => void;
  h.env.releaseSharedAudioOutput = () => new Promise<void>((resolve) => { released = resolve; });
  const beforeContext = h.runSilent();
  await Promise.resolve();
  h.env.publisherSession.retire();
  released();
  assert.equal(await beforeContext, false);
  assert.equal(h.contexts.length, 0, 'no context is made for a Mic that is gone');

  let loaded!: () => void;
  const later = harness(() => new Promise<void>((resolve) => { loaded = resolve; }));
  const duringLoad = later.runSilent();
  while (later.contexts.length === 0) await Promise.resolve();
  later.env.publisherSession.retire();
  loaded();
  assert.equal(await duringLoad, false);
  assert.deepEqual(later.events, ['release-output', 'dispose', 'close-old']);
});

test('the wait for the shared output is asked for once and bounded', async () => {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const asked: string[] = [];
  let leave!: () => void;
  const env: any = {
    setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    dispatchRelayEvent: (type: string, detail: { waitUntil(promise: Promise<void>): void }) => {
      asked.push(type);
      detail.waitUntil(new Promise<void>((resolve) => { leave = resolve; }));
    },
  };
  const context = vm.createContext(env);
  vm.runInContext(`async ${functionCode(source, 'releaseSharedAudioOutput')}`, context);
  const settle = async (promise: Promise<unknown>) => {
    let settled = false;
    void promise.then(() => { settled = true; });
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    return settled;
  };

  const left = vm.runInContext('releaseSharedAudioOutput()', context);
  assert.equal(await settle(left), false);
  leave();
  await left;

  // iOS can leave a suspend() pending for good.
  const stuck = vm.runInContext('releaseSharedAudioOutput()', context);
  assert.equal(await settle(stuck), false);
  assert.ok(timers[1].ms <= 1_000);
  timers[1].fn();
  await stuck;
  assert.deepEqual(asked, ['relay-release-audio-output', 'relay-release-audio-output']);
});
