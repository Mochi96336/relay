import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const CLAIM = 'c'.repeat(64);

async function fixture({ direct = false, denyMicrophone = false, reopenResults = [] as boolean[] } = {}) {
  let captureInstance: any = null;
  let reopens = 0;
  let now = 0;
  let timerId = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const events: Array<{ type: string; detail?: any }> = [];
  const listeners = new Map<string, Array<(event: any) => void>>();
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    sent: any[] = [];
    private handlers = new Map<string, Array<(event: any) => void>>();
    constructor(public url: string) { sockets.push(this); }
    addEventListener(type: string, fn: (event: any) => void) {
      this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
    }
    send(data: string) { this.sent.push(JSON.parse(data)); }
    close() {
      if (this.readyState === FakeSocket.CLOSED) return;
      this.readyState = FakeSocket.CLOSED;
      for (const fn of this.handlers.get('close') ?? []) fn({});
    }
    open() {
      this.readyState = FakeSocket.OPEN;
      for (const fn of this.handlers.get('open') ?? []) fn({});
    }
    reply(message: unknown) {
      for (const fn of this.handlers.get('message') ?? []) fn({ data: JSON.stringify(message) });
    }
  }
  class Capture {
    rate: number | null = null;
    constructor(public onFailure: (reason: string) => void, public onTrouble: (reason: string) => void) {
      captureInstance = this;
    }
    async reopen() {
      reopens += 1;
      this.socket = null;
      if (!(reopenResults.shift() ?? true)) { this.rate = null; throw new Error('will not open'); }
      this.rate = 48_000;
      return this.rate;
    }
    async prepare() {
      if (denyMicrophone) throw new DOMException('Microphone denied', 'NotAllowedError');
      this.rate = 48_000;
      return this.rate;
    }
    socket: FakeSocket | null = null;
    attach(socket: FakeSocket) { this.socket = socket; return true; }
    stop() { this.rate = null; }
    anchorFor() { return { generation: 7, sampleRate: 48_000, sampleIndex: 960, mediaDeltaSeconds: 0, uncertaintyMs: 40 }; }
    healthReport() { return { generation: 7, capture: null, captureLevel: null, captureClippingRecent: false, captureNarrowbandHz: null }; }
  }
  const window: any = {
    relayParticipantId: 'participant-b',
    addEventListener(type: string, fn: (event: any) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    dispatchEvent(event: any) {
      events.push(event);
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    },
  };
  const probeRetires = { count: 0 };
  const documentListeners = new Map<string, Array<() => void>>();
  const pageDocument = {
    visibilityState: 'visible',
    addEventListener(type: string, fn: () => void) {
      documentListeners.set(type, [...(documentListeners.get(type) ?? []), fn]);
    },
  };
  const source = (await readFile(new URL('../public/choir-media-client.js', import.meta.url), 'utf8'))
    .replace(/^import[^\n]*\n/gm, '');
  vm.runInNewContext(source, {
    window, WebSocket: FakeSocket, ChoirSecondaryCapture: Capture,
    CalibrationProbePlayback: class { play() {} retire() { probeRetires.count++; } retireRequest() {} },
    document: pageDocument,
    wsUrl: ({ direct: viaDirect = false } = {}) => (viaDirect && direct ? 'wss://pi.test/ws' : 'wss://relay.test/ws'),
    sendParticipantAuthentication: (socket: FakeSocket) => { socket.send(JSON.stringify({ type: 'participant-authenticate' })); return true; },
    MIC_GAIN_KEY: 'mic-gain', storedNumber: () => null,
    performance: { now: () => now },
    Event: class { constructor(public type: string) {} },
    CustomEvent: class { detail: any; constructor(public type: string, init: any) { this.detail = init.detail; } },
    setTimeout: (run: () => void, delay: number) => { timers.set(++timerId, { at: now + delay, run }); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
  });
  const emit = (type: string, detail?: unknown) => window.dispatchEvent({ type, detail });
  const claims = () => events.filter((e) => e.type === 'relay-choir-command'
    && e.detail?.type === 'choir-secondary-media-claim-request').length;
  const connection = () => events.filter((e) => e.type === 'relay-choir-media-connection').map((e) => e.detail);
  return {
    sockets, emit, claims, connection, events, probeRetires,
    trouble(reason: string) { captureInstance.onTrouble(reason); },
    get reopens() { return reopens; },
    hide() {
      pageDocument.visibilityState = 'hidden';
      for (const fn of documentListeners.get('visibilitychange') ?? []) fn();
    },
    show() {
      pageDocument.visibilityState = 'visible';
      for (const fn of documentListeners.get('visibilitychange') ?? []) fn();
    },
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.run(); }
    },
    async join() {
      emit('relay-choir-availability', { available: true });
      emit('relay-choir-start-secondary-capture');
      await new Promise((resolve) => setImmediate(resolve));
      emit('relay-choir-media-message', { type: 'choir-media-ready' });
      emit('relay-choir-media-message', { type: 'choir-secondary-media-claim', claimToken: CLAIM });
    },
  };
}

test('an open media socket the server never registers is dropped, and the next media-ready claims again', async () => {
  const f = await fixture();
  await f.join();
  assert.equal(f.claims(), 1);
  const socket = f.sockets.at(-1)!;
  socket.open();
  assert.equal(socket.sent[0].type, 'participant-authenticate');
  // The server goes quiet: no participant-authenticated, no registration.
  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  assert.equal(f.claims(), 1, 'a repeated media-ready does not disturb a socket still in its deadline');
  f.advance(5_000);
  assert.equal(socket.readyState, 3, 'the silent socket is closed');
  assert.equal(f.connection().at(-1).state, 'disconnected');
  assert.equal(f.connection().at(-1).reason, 'register-timeout');
  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  assert.equal(f.claims(), 2, 'the server\'s next media-ready brings a fresh claim');
});

test('a socket stalled after authentication is dropped too, but a registered one is kept', async () => {
  const f = await fixture();
  await f.join();
  const stalled = f.sockets.at(-1)!;
  stalled.open();
  stalled.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  assert.equal(stalled.sent.at(-1).type, 'choir-secondary-media-register');
  f.advance(5_000);
  assert.equal(stalled.readyState, 3);

  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  f.emit('relay-choir-media-message', { type: 'choir-secondary-media-claim', claimToken: CLAIM });
  const healthy = f.sockets.at(-1)!;
  assert.notEqual(healthy, stalled);
  healthy.open();
  healthy.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  healthy.reply({ type: 'choir-secondary-media-registered', sampleRate: 48_000 });
  f.advance(60_000);
  assert.equal(healthy.readyState, 1, 'a registered socket has no deadline');
  assert.equal(f.connection().at(-1).state, 'registered');
});

test('a direct socket that opens but goes quiet sends the next claim through the tunnel', async () => {
  const f = await fixture({ direct: true });
  await f.join();
  const direct = f.sockets.at(-1)!;
  assert.equal(direct.url, 'wss://pi.test/ws');
  direct.open();
  f.advance(5_000);
  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  f.emit('relay-choir-media-message', { type: 'choir-secondary-media-claim', claimToken: CLAIM });
  assert.equal(f.sockets.at(-1)!.url, 'wss://relay.test/ws');
});

test('permission refusal is reported to the second singer and opens no media socket', async () => {
  const f = await fixture({ denyMicrophone: true });
  f.emit('relay-choir-availability', { available: true });
  f.emit('relay-choir-start-secondary-capture');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.connection().at(-1)?.reason, 'permission-denied');
  assert.equal(f.sockets.length, 0);
});

test('an unopened tunnel does not keep a second Mic claim stuck during reconnect', async () => {
  const f = await fixture();
  await f.join();
  const stalled = f.sockets[0];
  f.advance(15_000);
  assert.equal(stalled.readyState, 3);
  assert.equal(f.connection().at(-1)?.reason, 'open-timeout');
  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  assert.equal(f.claims(), 2);
  f.emit('relay-choir-media-message', { type: 'choir-secondary-media-claim', claimToken: 'e'.repeat(64) });
  const next = f.sockets.at(-1)!;
  next.open();
  next.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  next.reply({ type: 'choir-secondary-media-registered', sampleRate: 48_000 });
  f.advance(20_000);
  assert.equal(next.readyState, 1);
});

test('a direct open timeout hands the unspent claim to exactly one tunnel attempt', async () => {
  const f = await fixture({ direct: true });
  await f.join();
  f.advance(2_500);
  assert.deepEqual(f.sockets.map(s => s.url), ['wss://pi.test/ws', 'wss://relay.test/ws']);
  assert.equal(f.claims(), 1);
  f.advance(15_000);
  assert.equal(f.sockets[1].readyState, 3);
  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  assert.equal(f.claims(), 2);
});

test('song alignment anchors start only after the current media socket is registered', async () => {
  const f = await fixture();
  await f.join();
  const socket = f.sockets[0];
  const sample = () => f.emit('relay-choir-song-anchor', {
    sampledAtPerformanceMs: 0, videoId: 'v', state: 1, currentTime: 10, playbackRate: 1,
  });
  const anchors = () => f.events.filter(e => e.detail?.type === 'choir-secondary-song-anchor').length;
  socket.open();
  sample();
  socket.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  sample();
  assert.equal(anchors(), 0, 'room has not registered this audio route yet');
  socket.reply({ type: 'choir-secondary-media-registered', sampleRate: 48_000 });
  sample();
  assert.equal(anchors(), 1);
  socket.close();
  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  f.emit('relay-choir-media-message', { type: 'choir-secondary-media-claim', claimToken: 'e'.repeat(64) });
  f.sockets.at(-1)!.open();
  sample();
  assert.equal(anchors(), 1, 'a replacement socket must register on its own');
});

test("B reports its own Mic every 2 s, once its media socket is registered", async () => {
  const f = await fixture();
  await f.join();
  const socket = f.sockets.at(-1)!;
  const reports = () => f.events.filter(e => e.detail?.type === 'choir-secondary-health').length;
  socket.open();
  socket.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  f.advance(2_000);
  assert.equal(reports(), 0, 'nothing before the room registers this audio route');
  socket.reply({ type: 'choir-secondary-media-registered', sampleRate: 48_000 });
  f.advance(2_000);
  f.advance(2_000);
  assert.equal(reports(), 2);
  socket.close();
  f.advance(2_000);
  assert.equal(reports(), 2, 'and nothing once it is gone');
});

test("pagehide silences B's scheduled test tone; hiding the page does not, and B stays connected", async () => {
  const f = await fixture();
  await f.join();
  const socket = f.sockets.at(-1)!;
  socket.open();
  socket.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  socket.reply({ type: 'choir-secondary-media-registered', sampleRate: 48_000 });
  const before = f.probeRetires.count;
  f.show();
  assert.equal(f.probeRetires.count, before, 'coming back to the foreground retires nothing');
  f.hide();
  assert.equal(f.probeRetires.count, before, 'a hidden page keeps measuring');
  f.emit('pagehide');
  assert.equal(f.probeRetires.count, before + 1);
  assert.equal(socket.readyState, 1, 'B stays connected and singing');
  assert.equal(f.connection().some((c: any) => c.state === 'disconnected'), false);
});

test('media-ready connects B at once, and a repeat never replaces that socket', async () => {
  const f = await fixture();
  f.emit('relay-choir-availability', { available: true });
  f.emit('relay-choir-start-secondary-capture');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.claims(), 0, 'nothing is claimed until the server asks');

  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  assert.equal(f.claims(), 1);
  f.emit('relay-choir-media-message', { type: 'choir-secondary-media-claim', claimToken: CLAIM });
  const socket = f.sockets.at(-1)!;
  socket.open();
  socket.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  assert.equal(socket.sent.at(-1).type, 'choir-secondary-media-register');
  socket.reply({ type: 'choir-secondary-media-registered', sampleRate: 48_000 });
  assert.equal(f.connection().at(-1).state, 'registered');

  // The server repeats media-ready only until B is connected; a repeat in
  // flight never replaces the socket B has.
  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  assert.equal(f.claims(), 1);
  assert.equal(f.sockets.length, 1);
  assert.notEqual(socket.readyState, 3, 'still connected');
});

test('a direct endpoint closing before registration sends the next fresh claim to the tunnel', async () => {
  const f = await fixture({ direct: true });
  await f.join();
  const direct = f.sockets.at(-1)!;
  direct.open();
  direct.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  direct.close();
  f.emit('relay-choir-media-message', { type: 'choir-media-ready' });
  f.emit('relay-choir-media-message', { type: 'choir-secondary-media-claim', claimToken: 'e'.repeat(64) });
  assert.equal(f.sockets.at(-1)!.url, 'wss://relay.test/ws');
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("B's Mic that stops is reopened without a tap, and B claims media again for it", async () => {
  const f = await fixture();
  await f.join();
  const first = f.sockets.at(-1)!;
  first.open();
  first.reply({ type: 'participant-authenticated', participantId: 'participant-b' });
  first.reply({ type: 'choir-secondary-media-registered', sampleRate: 48_000 });
  const claimsBefore = f.claims();
  f.trouble('input-device-changed');
  await flush();
  assert.equal(first.readyState, 3, "the old capture's media socket is closed");
  assert.equal(f.reopens, 1);
  assert.equal(f.claims(), claimsBefore + 1, 'and a claim is asked for the reopened capture');
  assert.deepEqual(f.connection().slice(-2).map((c: any) => c.state), ['recovering', 'recovered']);
  assert.equal(f.connection().some((c: any) => c.state === 'capture-failed'), false, 'B stays in');
});

test('a Mic that will not reopen is tried three times, then B leaves as before', async () => {
  const f = await fixture({ reopenResults: [false, false, false] });
  await f.join();
  f.trouble('input-ended');
  await flush();
  assert.equal(f.reopens, 1);
  f.advance(1_000);
  await flush();
  assert.equal(f.reopens, 2);
  f.advance(3_000);
  await flush();
  assert.equal(f.reopens, 3);
  assert.deepEqual({ ...f.connection().at(-1) }, { state: 'capture-failed', reason: 'recovery-failed:input-ended' });
});

test('a Mic that keeps failing ends B instead of reopening forever', async () => {
  const f = await fixture();
  await f.join();
  for (let i = 0; i < 4; i += 1) {
    f.trouble('input-gap');
    await flush();
  }
  assert.equal(f.reopens, 4);
  f.trouble('input-gap');
  await flush();
  assert.equal(f.reopens, 4, 'a fifth within a minute is not tried');
  assert.deepEqual({ ...f.connection().at(-1) }, { state: 'capture-failed', reason: 'recovery-limit:input-gap' });
});
