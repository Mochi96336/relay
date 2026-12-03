import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { decodeAudioPacket } from '../src/audio-packet.js';
import {
  ChoirSecondaryCapture, encodeChoirMicV2,
} from '../public/choir-secondary-capture.js';

test('mobile B AudioPacket v2 matches server canonical framing at native 44.1k/48k rates', () => {
  for (const count of [882, 960, 1920]) {
    const native = new Int16Array(count);
    native[0] = -32_000;
    native[1] = 17_000;
    native[native.length - 1] = 12_000;
    const packet = encodeChoirMicV2(native.buffer, 7, 42, 13_765);
    const decoded = decodeAudioPacket(Buffer.from(packet));
    assert.equal(decoded.ok, true);
    if (!decoded.ok) continue;
    assert.deepEqual({
      source: decoded.packet.source,
      generation: decoded.packet.generation,
      sequence: decoded.packet.sequence,
      firstSampleIndex: decoded.packet.firstSampleIndex,
      sampleCount: decoded.packet.sampleCount,
    }, {
      source: 'mic', generation: 7, sequence: 42,
      firstSampleIndex: 13_765, sampleCount: count,
    });
    assert.deepEqual([...new Int16Array(
      decoded.packet.pcm.buffer,
      decoded.packet.pcm.byteOffset,
      decoded.packet.pcm.byteLength / 2,
    )], [...native]);
  }
});

test('v2 encoder rejects malformed source PCM, cursor overflow and invalid generation', () => {
  assert.throws(() => encodeChoirMicV2(new ArrayBuffer(0), 1, 0, 0), RangeError);
  assert.throws(() => encodeChoirMicV2(new ArrayBuffer(3), 1, 0, 0), RangeError);
  assert.throws(() => encodeChoirMicV2(new ArrayBuffer(4), -1, 0, 0), RangeError);
  assert.throws(() => encodeChoirMicV2(new ArrayBuffer(4), 1, 0, -1), RangeError);
  assert.throws(() => encodeChoirMicV2(new ArrayBuffer(4), 1, 0,
    Number.MAX_SAFE_INTEGER), RangeError);
});

for (const bitrate of [null, 32_000, 64_000, 128_000]) {
  test(`B bounds ${bitrate ?? 'PCM'} backlog by time, including the next packet, across rebinds`, () => {
    const c = new ChoirSecondaryCapture();
    const sent: ArrayBuffer[] = [];
    const socket = { readyState: 1, bufferedAmount: 0, send: (p: ArrayBuffer) => sent.push(p) };
    c.socket = socket;
    c.transport.setEncodedBitrate(bitrate);
    c.transport.bind(socket, { sampleRate: 48_000 });
    const packet = new ArrayBuffer(bitrate === null ? 1944 : bitrate / 8 / 50 + 28);
    const budget = c.transport.maxBufferedBytes;
    socket.bufferedAmount = budget - packet.byteLength;
    assert.equal(c.sendPacket(packet), true, 'one frame may exactly fill the budget');
    socket.bufferedAmount++;
    assert.equal(c.sendPacket(packet), false, 'incoming bytes count before enqueueing');
    const replacement = { ...socket, bufferedAmount: 0 };
    c.socket = replacement;
    c.transport.bind(replacement, { sampleRate: 48_000 });
    assert.equal(c.transport.maxBufferedBytes, budget);
    assert.equal(c.sendPacket(packet), true);
    assert.equal(sent.length, 2);
    c.stop();
    assert.equal(c.sendPacket(packet), false);
  });
}

test('secondary capture advances native cursor through WebSocket backlog without replaying old samples', () => {
  const previous = globalThis.WebSocket;
  Object.assign(globalThis, { WebSocket: { OPEN: 1 } });
  try {
    const c = new ChoirSecondaryCapture();
    const sent: ArrayBuffer[] = [];
    const socket = {
      readyState: 1, bufferedAmount: 0,
      send: (packet: ArrayBuffer) => sent.push(packet),
    };
    const graph = { returnBuffer: () => { returned++; }, submitVisualAnalysis: () => {}, dispose: () => {} };
    let returned = 0;
    c.graph = graph;
    c.context = { state: 'running', currentTime: 1, close: async () => {} };
    c.socket = socket;
    c.transport.bind(socket, { sampleRate: 48_000 });
    c.rate = 48_000;
    c.generation = 55;
    const epoch = c.epoch;
    const pcm = new Int16Array(960).fill(2_500).buffer;
    c.onCapture({ data: { type: 'pcm', buffer: pcm, capturedAtContextTime: 0.98 } }, graph, epoch);
    socket.bufferedAmount = 300_000;
    c.onCapture({ data: { type: 'pcm', buffer: pcm, capturedAtContextTime: 0.98 } }, graph, epoch);
    assert.equal(c.anchorFor(performance.now())?.sampleIndex, 0, 'a chunk skipped under backlog supplies no song anchor');
    socket.bufferedAmount = 0;
    c.onCapture({ data: { type: 'pcm', buffer: pcm, capturedAtContextTime: 0.98 } }, graph, epoch);
    assert.equal(c.cursor, 2_880);
    assert.equal(returned, 3);
    assert.equal(sent.length, 2);
    const packets = sent.map(buf => decodeAudioPacket(Buffer.from(buf)));
    assert.equal(packets.every(p => p.ok), true);
    assert.deepEqual(packets.map(p => p.ok && p.packet.firstSampleIndex), [0, 1920]);
    assert.deepEqual(packets.map(p => p.ok && p.packet.sequence), [0, 1]);
    c.stop();
  } finally {
    Object.assign(globalThis, { WebSocket: previous });
  }
});

test('stale PCM never enters a newer capture generation, and an input gap that does not recover fails closed', () => {
  const previous = globalThis.WebSocket;
  Object.assign(globalThis, { WebSocket: { OPEN: 1 } });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const stopped: string[] = [];
    const c = new ChoirSecondaryCapture(reason => stopped.push(reason));
    const sent: ArrayBuffer[] = [];
    const socket = { readyState: 1, bufferedAmount: 0,
      send: (p: ArrayBuffer) => sent.push(p) };
    const graph = { returnBuffer: () => {}, submitVisualAnalysis: () => {}, dispose: () => {} };
    c.graph = graph;
    c.context = { currentTime: 3, close: async () => {} };
    c.socket = socket;
    c.transport.bind(socket, { sampleRate: 44_100 });
    c.rate = 44_100;
    c.generation = 9;
    const epoch = c.epoch;
    c.onCapture({ data: { type: 'pcm',
      buffer: new Int16Array(882).buffer,
      capturedAtContextTime: 2.1 } }, graph, epoch);
    assert.equal(sent.length, 0, 'nearly one second old audio must be dropped');
    assert.equal(c.cursor, 882);
    c.onCapture({ data: { type: 'input-gap', recovered: true, quanta: 1, samples: 128 } }, graph, epoch);
    assert.deepEqual(stopped, [], 'a padded quantum already recovered must not eject the singer');
    c.onCapture({ data: { type: 'input-gap', quanta: 2, samples: 256 } }, graph, epoch);
    mock.timers.tick(2_999);
    assert.deepEqual(stopped, [], 'a gap gets 3 s to recover');
    mock.timers.tick(1);
    assert.deepEqual(stopped, ['input-gap'], 'without a way to reopen, it fails as before');
    assert.equal(c.context, null);
    c.onCapture({ data: { type: 'pcm', buffer: new Int16Array(882).buffer,
      capturedAtContextTime: 2.98 } }, graph, epoch);
    assert.equal(sent.length, 0, 'late Worklet callback cannot revive a stopped capture');
  } finally {
    mock.timers.reset();
    Object.assign(globalThis, { WebSocket: previous });
  }
});

test('a gap or a mute that comes back by itself is left alone; one that stays asks to reopen the Mic', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const troubles: string[] = [];
    const failures: string[] = [];
    const c = new ChoirSecondaryCapture(reason => failures.push(reason), reason => troubles.push(reason));
    const graph = { returnBuffer: () => {}, submitVisualAnalysis: () => {}, dispose: () => {} };
    c.graph = graph;
    c.context = { state: 'running', currentTime: 3, close: async () => {} };
    c.rate = 48_000;
    c.generation = 9;
    let epoch = c.epoch;
    c.onCapture({ data: { type: 'input-gap', quanta: 2, samples: 256 } }, graph, epoch);
    mock.timers.tick(2_000);
    c.onCapture({ data: { type: 'input-gap', recovered: true, quanta: 0, samples: 0 } }, graph, epoch);
    mock.timers.tick(5_000);
    assert.deepEqual(troubles, [], 'the Worklet reporting the input back ends the gap');

    c.noteMuted(epoch);
    mock.timers.tick(7_000);
    c.clearMuted();
    mock.timers.tick(5_000);
    assert.deepEqual(troubles, [], 'an input unmuted within 8 s is left alone');

    c.noteMuted(epoch);
    mock.timers.tick(8_000);
    assert.deepEqual(troubles, ['input-muted']);
    assert.notEqual(c.epoch, epoch, 'nothing more from that capture until it is reopened');
    assert.notEqual(c.graph, null, 'and it is not torn down here: reopening keeps the running context');

    epoch = c.epoch;
    c.onCapture({ data: { type: 'input-gap', quanta: 2, samples: 256 } }, graph, epoch);
    mock.timers.tick(3_000);
    assert.deepEqual(troubles, ['input-muted', 'input-gap']);
    assert.deepEqual(failures, [], 'trouble is not failure when the Mic can be reopened');
  } finally {
    mock.timers.reset();
  }
});

test('the silence the Worklet pads a gap with does not end it', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const troubles: string[] = [];
    const c = new ChoirSecondaryCapture(() => {}, reason => troubles.push(reason));
    const graph = { returnBuffer: () => {}, submitVisualAnalysis: () => {}, dispose: () => {} };
    c.graph = graph;
    c.context = { state: 'running', currentTime: 3, close: async () => {} };
    c.rate = 48_000;
    c.generation = 9;
    const epoch = c.epoch;
    c.onCapture({ data: { type: 'input-gap', quanta: 2, samples: 256 } }, graph, epoch);
    // The input stays missing: a padded 20 ms chunk keeps arriving.
    for (let ms = 0; ms < 3_000; ms += 20) {
      c.onCapture({ data: { type: 'pcm', buffer: new Int16Array(960).buffer, capturedAtContextTime: 3 } }, graph, c.epoch);
      mock.timers.tick(20);
    }
    assert.deepEqual(troubles, ['input-gap']);
  } finally {
    mock.timers.reset();
  }
});

test('a reopen whose microphone never comes gives up in 10 s, and a late one is stopped', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let grant: (stream: unknown) => void = () => {};
  let stoppedTracks = 0;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: {
    getUserMedia: () => new Promise((resolve) => { grant = resolve; }),
  } } });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const c = new ChoirSecondaryCapture(() => {}, () => {});
    const context = { state: 'running', close: async () => {}, removeEventListener: () => {} };
    c.context = context;
    c.claimedAudio = true;
    let outcome: unknown = 'pending';
    const reopening = c.reopen().then((value: unknown) => { outcome = value; }, (error: Error) => { outcome = error.message; });
    await Promise.resolve();
    mock.timers.tick(9_999);
    await Promise.resolve();
    assert.equal(outcome, 'pending');
    mock.timers.tick(1);
    await reopening;
    assert.equal(outcome, 'Microphone did not open in time');
    assert.equal(c.context, context, 'the context is kept for the next try');
    grant({ getTracks: () => [{ stop: () => { stoppedTracks += 1; } }] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stoppedTracks, 1, 'a microphone granted after the deadline is stopped');
    assert.equal(c.stream, null);
  } finally {
    mock.timers.reset();
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
  }
});

test("a kept context does not keep each reopened capture's statechange listener", () => {
  const c = new ChoirSecondaryCapture(() => {}, () => {});
  const removed: unknown[] = [];
  const context = { state: 'running', close: async () => {}, removeEventListener: (type: string, listener: unknown) => {
    assert.equal(type, 'statechange');
    removed.push(listener);
  } };
  const listener = () => {};
  c.context = context;
  c.contextStateListener = { context, listener };
  c.release({ keepContext: true });
  assert.deepEqual(removed, [listener]);
  assert.equal(c.context, context, 'the context itself is kept for the reopen');
  assert.equal(c.contextStateListener, null);
});

test('a newly claimed B socket starts matching codec history without replacing the capture clock', () => {
  const previous = globalThis.WebSocket;
  Object.assign(globalThis, { WebSocket: { OPEN: 1 } });
  try {
    const c = new ChoirSecondaryCapture();
    const resets: number[] = [];
    c.opus = { reset: (generation: number) => resets.push(generation), close() {} };
    c.graph = {};
    c.context = { state: 'running' };
    (c as any).track = { readyState: 'live', muted: false };
    c.rate = 48_000; c.generation = 7; c.cursor = 19_440; c.sequence = 20;
    const first = { readyState: 1 }, second = { readyState: 1 };
    assert.equal(c.attach(first, 48_000), true);
    assert.equal(c.attach(first, 48_000), true, 'the same binding does not restart prediction');
    assert.equal(c.attach(second, 48_000), true);
    assert.deepEqual(resets, [7, 7]);
    assert.deepEqual([c.generation, c.cursor, c.sequence], [7, 19_440, 20]);
  } finally { Object.assign(globalThis, { WebSocket: previous }); }
});

test('a HyperX-style 66% AudioContext capture clock cannot pass as valid secondary PCM', () => {
  const previous = globalThis.WebSocket;
  Object.assign(globalThis, { WebSocket: { OPEN: 1 } });
  try {
    const failures: string[] = [];
    const c = new ChoirSecondaryCapture(reason => failures.push(reason));
    const sent: ArrayBuffer[] = [];
    let returned = 0;
    const graph = { returnBuffer: () => { returned++; }, submitVisualAnalysis: () => {}, dispose: () => {} };
    c.graph = graph;
    c.context = { currentTime: 6, close: async () => {} };
    c.socket = { readyState: 1, bufferedAmount: 0,
      send: (packet: ArrayBuffer) => sent.push(packet) };
    c.rate = 48_000;
    c.generation = 10;
    // The actual wall clock has advanced 6s, but the AudioContext would
    // produce only 4s of native samples (66.7%). This MUST be detected
    // before the next packet gets promoted as a fresh Content sample.
    c.clockWallOriginMs = performance.now() - 6_000;
    c.clockSampleOrigin = 0;
    c.cursor = 4 * 48_000;
    const epoch = c.epoch;
    c.onCapture({ data: { type: 'pcm', buffer: new Int16Array(960).buffer,
      capturedAtContextTime: 5.98 } }, graph, epoch);
    assert.deepEqual(failures, ['capture-clock-diverged']);
    assert.equal(returned, 1,
      'clock rejection must execute the Worklet buffer finally before exit');
    assert.equal(sent.length, 0);
    assert.equal(c.context, null);
    assert.equal(c.rate, null);
    c.onCapture({ data: { type: 'pcm', buffer: new Int16Array(960).buffer,
      capturedAtContextTime: 5.98 } }, graph, epoch);
    assert.equal(sent.length, 0);
  } finally {
    Object.assign(globalThis, { WebSocket: previous });
  }
});

test('an Opus chunk becomes the song anchor only once its encoded packet is sent', () => {
  const previous = globalThis.WebSocket;
  Object.assign(globalThis, { WebSocket: { OPEN: 1 } });
  try {
    const c = new ChoirSecondaryCapture();
    const sent: ArrayBuffer[] = [];
    const socket = { readyState: 1, bufferedAmount: 0, send: (packet: ArrayBuffer) => sent.push(packet) };
    const graph = { returnBuffer: () => {}, submitVisualAnalysis: () => {}, dispose: () => {} };
    const queued: number[] = [];
    c.graph = graph;
    c.context = { state: 'running', currentTime: 1, close: async () => {} };
    c.socket = socket;
    c.transport.bind(socket, { sampleRate: 48_000 });
    c.rate = 48_000;
    c.generation = 55;
    c.opus = { encode: (_pcm: ArrayBuffer, _seq: number, first: number) => { queued.push(first); return true; },
      reset() {}, close() {}, bitrate: 32_000 };
    const encoded = (first: number, generation = 55) => {
      const packet = new ArrayBuffer(28 + 40);
      const view = new DataView(packet);
      view.setUint16(0, 0x4c52, true); view.setUint8(2, 3); view.setUint8(3, 1);
      view.setUint32(4, generation, true); view.setUint32(12, 960, true); view.setFloat64(16, first, true);
      return packet;
    };
    const epoch = c.epoch;
    const capture = () => c.onCapture({ data: { type: 'pcm', buffer: new Int16Array(960).buffer,
      capturedAtContextTime: 0.98 } }, graph, epoch);
    capture();
    assert.deepEqual(queued, [0]);
    assert.equal(c.anchorFor(performance.now()), null, 'queued for encoding is not yet sent');
    socket.bufferedAmount = 300_000;
    assert.equal(c.sendOpusPacket(encoded(0)), false);
    assert.equal(c.anchorFor(performance.now()), null, 'a packet the socket refused anchors nothing');
    capture();
    socket.bufferedAmount = 0;
    assert.equal(c.sendOpusPacket(encoded(960)), true);
    assert.equal(c.anchorFor(performance.now())?.sampleIndex, 960);
    capture();
    assert.equal(c.sendOpusPacket(encoded(1920, 54)), true);
    assert.equal(c.anchorFor(performance.now())?.sampleIndex, 960, 'another capture generation never anchors');
    c.stop();
  } finally {
    Object.assign(globalThis, { WebSocket: previous });
  }
});

test("B's own Mic report: level, a flattened input since the last report, and the analysis Worker's narrowband verdict", () => {
  const c = new ChoirSecondaryCapture();
  assert.equal(c.healthReport(), null, 'nothing without a capture');
  const analysed: ArrayBuffer[] = [];
  const graph = {
    returnBuffer: () => {}, dispose: () => {},
    submitVisualAnalysis: (pcm: ArrayBuffer) => analysed.push(pcm),
    visualAnalysis: { spectrumBands: [0, 0, 0, 0, 0], f0Hz: null, pitchConfidence: 0, narrowbandHz: 8_000 },
  };
  c.graph = graph;
  c.context = { state: 'running', currentTime: 1, close: async () => {} };
  c.rate = 48_000;
  c.generation = 55;
  c.captureSettings = { echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    audioSessionType: null, inputLabel: 'AirPods Pro', device: 'iPhone' };
  const epoch = c.epoch;
  const level = (windowMaxConsecutiveRailSamples: number) => c.onCapture({ data: {
    type: 'input-level', peakDbfs: -0.1, rmsDbfs: -12,
    railSamples: 40, maxConsecutiveRailSamples: 8, windowMaxConsecutiveRailSamples,
  } }, graph, epoch);
  level(6);
  level(0);
  c.onCapture({ data: { type: 'pcm', buffer: new Int16Array(960).buffer, capturedAtContextTime: 0.98 } }, graph, epoch);
  assert.equal(analysed.length, 1, 'its PCM goes to the analysis Worker, as the main Mic\'s does');
  assert.deepEqual(c.healthReport(), {
    generation: 55, capture: c.captureSettings, captureLevel: { peakDbfs: -0.1, rmsDbfs: -12 },
    captureClippingRecent: true, captureNarrowbandHz: 8_000,
  });
  assert.equal(c.healthReport()?.captureClippingRecent, false, 'clipping restarts with each report');
  c.stop();
});
