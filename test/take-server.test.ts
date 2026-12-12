import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { participantIdFor, RelayClient, sleep, startRelay, waitForNewMessage, type RelayServer } from './helpers/harness.js';
import { loadRoomSong, registerPlayback } from './support/client-commands.js';
import { uplinkHealthReport } from './support/uplink-health.js';

const RATE = 48_000;
const FRAME_SAMPLES = 960;
const VIDEO = 'dQw4w9WgXcQ';
const FAST = {
  RELAY_AUTO_CALIBRATE: '0',
  RELAY_CALIBRATION_PROBE: '0',
  RELAY_LIVE_PREBUFFER_MS: '40',
};

function keyQuery(key?: string) {
  return key ? `?key=${encodeURIComponent(key)}` : '';
}

function pcmFrame(value: number) {
  const frame = Buffer.alloc(FRAME_SAMPLES * 2);
  for (let i = 0; i < FRAME_SAMPLES; i += 1) frame.writeInt16LE(value, i * 2);
  return frame;
}

async function establishRoomSong(client: RelayClient, transportId: string) {
  await registerPlayback(client, transportId);
  await loadRoomSong(client, { positionSeconds: 0, commandId: `load-${transportId}` });
}

async function startBacking(server: RelayServer, key?: string) {
  const backing = await RelayClient.connectInfrastructure(server, keyQuery(key));
  backing.send({ type: 'register', role: 'backing', sampleRate: RATE });
  await backing.waitFor((message) => message.type === 'registered' && message.role === 'backing');
  return backing;
}

function toneFrame(frame: number, hz: number, amplitude: number) {
  const pcm = Buffer.alloc(FRAME_SAMPLES * 2);
  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    pcm.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * hz * (frame * FRAME_SAMPLES + i)) / RATE)), i * 2);
  }
  return pcm;
}

function feedBacking(backing: RelayClient, frames = 30, value = 10_000) {
  const frame = pcmFrame(value);
  for (let i = 0; i < frames; i += 1) backing.sendPcm(frame);
}

function feedMic(mic: RelayClient, frames = 30, value = 4_000) {
  const frame = pcmFrame(value);
  for (let i = 0; i < frames; i += 1) mic.sendPcm(frame);
}

function uplinkHealth(
  generation: number,
  capturedSamples: number,
  inputGapSamples: number,
  inputGapActive = false,
) {
  return {
    type: 'audio-uplink-health',
    ...uplinkHealthReport(generation, capturedSamples, {
      inputGapSamples,
      inputGapActive,
      droppedSamples: { captureBacklog: 0 },
    }),
  };
}

function feedMicV2(mic: RelayClient, frames = 30, value = 4_000) {
  const frame = pcmFrame(value);
  for (let i = 0; i < frames; i += 1) mic.sendAudioPacket(frame);
}

async function waitReady(client: RelayClient, takeId: string) {
  return client.waitFor((message) => (
    message.type === 'take-status'
    && message.lifecycle === 'ready'
    && message.take?.takeId === takeId
  ));
}

/** These lifecycle cases need admitted recording, not a race with the first PCM delivery. */
async function waitForRecordableFlow(control: RelayClient, mic: RelayClient, backing: RelayClient) {
  const deadline = Date.now() + 5_000;
  let last: any;
  while (Date.now() < deadline) {
    feedMic(mic, 3); feedBacking(backing, 3);
    const from = control.messages.length;
    control.send({ type: 'product-status-request' });
    last = await waitForNewMessage(control, from, message => message.type === 'product-status');
    if (last.actions.canStartTake) return;
    await sleep(20);
  }
  assert.fail(`recording admission never became ready: ${JSON.stringify(last)}`);
}

function assertWav(bytes: Buffer) {
  assert.ok(bytes.byteLength > 44, 'Take artifact must contain PCM after the WAV header');
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.toString('ascii', 12, 16), 'fmt ');
  assert.equal(bytes.readUInt16LE(20), 1, 'WAV must be PCM');
  assert.equal(bytes.readUInt16LE(22), 1, 'Take must be mono');
  assert.equal(bytes.readUInt32LE(24), RATE);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.toString('ascii', 36, 40), 'data');
  assert.equal(bytes.readUInt32LE(40), bytes.byteLength - 44);
  let peak = 0;
  for (let offset = 44; offset + 1 < bytes.byteLength; offset += 2) {
    peak = Math.max(peak, Math.abs(bytes.readInt16LE(offset)));
  }
  assert.ok(peak > 100, 'server Take should contain the authoritative non-silent mix');
}

test('Relay records the authoritative mixed PCM directly into an authenticated WAV artifact', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-server-'));
  const key = 'take-secret';
  const server = await startRelay({ ...FAST, RELAY_KEY: key, RELAY_TAKE_DIR: directory });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A', keyQuery(key));
    await establishRoomSong(control, 'take-playback-a');
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    const backing = await startBacking(server, key);
    feedMic(control, 8);
    feedBacking(backing, 8);
    await sleep(60);

    control.send({ type: 'start-take' });
    const accepted = await control.waitFor((message) => (
      message.type === 'take-command-accepted' && message.command === 'start'
    ));
    const takeId = String(accepted.takeId);
    const recording = await control.waitFor((message) => (
      message.type === 'take-status'
      && message.lifecycle === 'recording'
      && message.take?.takeId === takeId
    ));
    assert.equal(recording.take.startedByParticipantId, participantIdFor('participant-a'));
    assert.equal(recording.take.song.videoId, VIDEO);
    assert.equal(recording.take.quality, null, 'quality is sealed when the recording stops');

    feedBacking(backing, 40);
    feedMic(control, 40);
    await sleep(260);

    control.send({ type: 'stop-take', takeId });
    await control.waitFor((message) => (
      message.type === 'take-command-accepted'
      && message.command === 'stop'
      && message.takeId === takeId
    ));
    const ready = await waitReady(control, takeId);
    assert.equal(ready.take.stopReason, 'user');
    assert.equal(ready.take.startedByParticipantId, participantIdFor('participant-a'));
    assert.equal(ready.take.stoppedByParticipantId, participantIdFor('participant-a'));
    assert.equal(ready.take.artifact.mimeType, 'audio/wav');
    assert.equal(ready.take.artifact.sampleRate, RATE);
    assert.equal(ready.take.artifact.channels, 1);
    assert.equal(ready.take.artifact.bitsPerSample, 16);
    assert.ok(ready.take.artifact.durationMs > 0);
    assert.equal(ready.take.quality.policyVersion, 'take-quality-v6');
    assert.equal(
      ready.take.quality.evidence.recordedSamples,
      ready.take.artifact.sampleCount,
      'quality must describe exactly the samples published in this WAV',
    );
    assert.equal(
      ready.take.quality.evidence.recordedDurationMs,
      ready.take.artifact.durationMs,
    );
    assert.ok(
      ['review', 'degraded'].includes(ready.take.quality.verdict),
      'this synthetic uncalibrated Song Take should expose timing fallback evidence',
    );

    const unauthorized = await fetch(server.httpUrl(ready.take.artifact.url));
    assert.equal(unauthorized.status, 401, 'RELAY_KEY must also protect Take artifacts');

    const authorized = await fetch(`${server.httpUrl(ready.take.artifact.url)}?key=${encodeURIComponent(key)}`);
    assert.equal(authorized.status, 200);
    assert.match(authorized.headers.get('content-type') ?? '', /audio\/wav/);
    assert.match(authorized.headers.get('cache-control') ?? '', /private/);
    assertWav(Buffer.from(await authorized.arrayBuffer()));

    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a Take sung over a song tells every page where its voice and music download', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-tracks-'));
  // Stems keep clear of a nearly full disk; a test machine's may be one.
  const server = await startRelay({
    ...FAST,
    RELAY_TAKE_DIR: directory,
    RELAY_TAKE_MIN_FREE_GIB: '0',
    RELAY_TAKE_STEM_MIN_FREE_GIB: '0',
  });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    await establishRoomSong(control, 'take-playback-tracks');
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    const backing = await startBacking(server);
    // Tones, not the steady value the other cases feed: loudness ignores DC.
    const feed = (from: number, frames: number) => {
      for (let frame = from; frame < from + frames; frame += 1) {
        control.sendPcm(toneFrame(frame, 440, 8_000));
        backing.sendPcm(toneFrame(frame, 997, 8_000));
      }
    };
    feed(0, 8);
    await sleep(60);
    control.send({ type: 'start-take' });
    const { takeId } = await control.waitFor((message) => (
      message.type === 'take-command-accepted' && message.command === 'start'
    ));
    for (let frame = 8; frame < 68; frame += 10) {
      feed(frame, 10);
      await sleep(200);
    }
    control.send({ type: 'stop-take', takeId });
    const status = await control.waitFor((message) => (
      message.type === 'take-status'
      && message.history.some((entry: { takeId: string; tracks: unknown }) => entry.takeId === takeId && entry.tracks)
    ));
    const entry = status.history.find((item: { takeId: string }) => item.takeId === takeId);
    for (const track of ['voice', 'music'] as const) {
      const response = await fetch(server.httpUrl(entry.tracks[track]));
      assert.equal(response.status, 200);
      const bytes = Buffer.from(await response.arrayBuffer());
      assertWav(bytes);
      assert.equal((bytes.byteLength - 44) / 2, entry.artifact.durationMs * RATE / 1000, `${track} lines up with the Take`);
    }
    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a Mic input gap completed before Start does not contaminate the later Take', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-prestart-input-gap-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const control = await RelayClient.connectAs(server, 'participant-pre-gap', 'PreGap');
    await establishRoomSong(control, 'pre-gap-playback');
    const backing = await startBacking(server);

    control.send({
      type: 'register',
      role: 'publisher',
      sampleRate: RATE,
      captureGeneration: 1,
      audioPacketVersion: 2,
    });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');

    control.send(uplinkHealth(1, 0, 0, false));
    await control.waitFor((message) => (
      message.type === 'audio-uplink-health-ack'
      && message.captureGeneration === 1
    ));
    feedMicV2(control, 8);
    feedBacking(backing, 8);

    // The missing-input interval is fully over before recording starts. A later
    // Take must not inherit this cumulative source-health delta.
    feedMicV2(control, 5, 0);
    feedBacking(backing, 5);
    const preGapAckFrom = control.messages.length;
    control.send(uplinkHealth(1, control.cursor, 4_800, false));
    await control.waitFor((message) => (
      control.messages.indexOf(message) >= preGapAckFrom
      && message.type === 'audio-uplink-health-ack'
      && message.captureGeneration === 1
    ));

    control.send({ type: 'start-take' });
    const started = await control.waitFor((message) => (
      message.type === 'take-command-accepted' && message.command === 'start'
    ));
    const takeId = String(started.takeId);
    await control.waitFor((message) => (
      message.type === 'take-status'
      && message.lifecycle === 'recording'
      && message.take?.takeId === takeId
    ));

    // The first explicit health inside the recording is a baseline, not
    // retroactive evidence for everything that happened before Start.
    const baselineAckFrom = control.messages.length;
    control.send(uplinkHealth(1, control.cursor, 4_800, false));
    await control.waitFor((message) => (
      control.messages.indexOf(message) >= baselineAckFrom
      && message.type === 'audio-uplink-health-ack'
      && message.captureGeneration === 1
    ));

    feedMicV2(control, 16);
    feedBacking(backing, 16);
    await sleep(140);

    control.send({ type: 'stop-take', takeId });
    const ready = await waitReady(control, takeId);
    assert.equal(ready.take.quality.policyVersion, 'take-quality-v6');
    assert.equal(ready.take.quality.evidence.events['mic-input-gap'], 0);
    assert.equal(
      ready.take.quality.issues.some((issue: any) => issue.code === 'mic-input-gap'),
      false,
      'a source gap completed before the recording boundary must not become Take evidence',
    );

    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a short worklet input gap prevents a padded-silence Take from assessing clean', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-input-gap-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const control = await RelayClient.connectAs(server, 'participant-gap', 'Gap');
    await establishRoomSong(control, 'input-gap-playback');
    const backing = await startBacking(server);
    feedBacking(backing, 16);
    await sleep(60);

    // Start on the already-supported Song/backing-only path. The v2 Mic joins
    // while the room-owned Take is recording.
    control.send({ type: 'start-take' });
    const started = await control.waitFor((message) => (
      message.type === 'take-command-accepted' && message.command === 'start'
    ));
    const takeId = String(started.takeId);
    await control.waitFor((message) => (
      message.type === 'take-status'
      && message.lifecycle === 'recording'
      && message.take?.takeId === takeId
    ));

    control.send({
      type: 'register',
      role: 'publisher',
      sampleRate: RATE,
      captureGeneration: 1,
      audioPacketVersion: 2,
    });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');

    // Establish the accepted capture-health baseline, then send real v2 audio.
    control.send(uplinkHealth(1, 0, 0, false));
    await control.waitFor((message) => (
      message.type === 'audio-uplink-health-ack'
      && message.captureGeneration === 1
    ));
    feedMicV2(control, 12);
    feedBacking(backing, 12);
    await sleep(80);

    // A 100 ms input loss is shorter than the worklet's sustained-gap report
    // threshold. Production still emits positioned silence PCM for that whole
    // interval, so the mixer sees a continuous timeline rather than micGapSamples.
    feedMicV2(control, 5, 0);
    feedBacking(backing, 5);
    await sleep(40);

    // This is the short-gap recovery shape: inputGapActive is false on both
    // accepted snapshots. Only the cumulative source-gap counter says the
    // positioned silence above was missing input rather than intentional quiet.
    const gapAckFrom = control.messages.length;
    control.send(uplinkHealth(1, control.cursor, 4_800, false));
    await control.waitFor((message) => (
      control.messages.indexOf(message) >= gapAckFrom
      && message.type === 'audio-uplink-health-ack'
      && message.captureGeneration === 1
    ));

    feedMicV2(control, 16);
    feedBacking(backing, 16);
    await sleep(140);

    control.send({ type: 'stop-take', takeId });
    const ready = await waitReady(control, takeId);
    assert.equal(ready.take.quality.policyVersion, 'take-quality-v6');
    assert.equal(ready.take.quality.evidence.events['mic-input-gap'], 1);
    assert.equal(
      ready.take.quality.issues.some((issue: any) => issue.code === 'mic-input-gap'),
      true,
    );
    assert.notEqual(
      ready.take.quality.verdict,
      'clean',
      'positioned silence inserted for a real Mic input loss must never disappear from Take quality',
    );

    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a Take survives Mic takeover and can be stopped by the new participant without splitting', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-takeover-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const a = await RelayClient.connectAs(server, 'participant-a', 'A');
    await registerPlayback(a, 'takeover-playback-a');
    a.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await a.waitFor((message) => message.type === 'registered' && message.role === 'publisher');

    await loadRoomSong(a, { positionSeconds: 0, commandId: 'takeover-load' });

    const backing = await startBacking(server);
    feedMic(a, 8);
    feedBacking(backing, 8);
    await sleep(60);
    a.send({ type: 'start-take' });
    const start = await a.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);
    await a.waitFor((message) => message.type === 'take-status' && message.lifecycle === 'recording' && message.take?.takeId === takeId);
    feedBacking(backing, 20, 8_000);

    const b = await RelayClient.connectAs(server, 'participant-b', 'B');
    b.send({
      type: 'register',
      role: 'publisher',
      sampleRate: RATE,
      captureGeneration: 1,
      takeoverExpectedOwnerId: participantIdFor('participant-a'),
    });
    await b.waitFor((message) => message.type === 'registered' && message.role === 'publisher');

    b.send({ type: 'take-status-request' });
    const afterTakeover = await b.waitFor((message) => (
      message.type === 'take-status'
      && message.lifecycle === 'recording'
      && message.take?.takeId === takeId
    ));
    assert.equal(afterTakeover.take.startedByParticipantId, participantIdFor('participant-a'));
    assert.equal(afterTakeover.take.endedAtMs, null);

    feedBacking(backing, 20, 12_000);
    await sleep(220);
    b.send({ type: 'stop-take', takeId });
    const ready = await waitReady(b, takeId);
    assert.equal(ready.take.startedByParticipantId, participantIdFor('participant-a'));
    assert.equal(ready.take.stoppedByParticipantId, participantIdFor('participant-b'));
    assert.equal(ready.take.takeId, takeId);
    assert.equal(ready.take.quality.evidence.events['mic-owner-changed'], 1);

    b.close();
    backing.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('Take keeps recording after the controller socket disconnects and another participant can finish it', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-controller-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const a = await RelayClient.connectAs(server, 'participant-a', 'A');
    await establishRoomSong(a, 'controller-playback-a');
    a.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await a.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    const backing = await startBacking(server);
    feedMic(a, 8);
    feedBacking(backing, 8);
    await sleep(60);

    a.send({ type: 'start-take' });
    const start = await a.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);
    await a.waitFor((message) => message.type === 'take-status' && message.lifecycle === 'recording' && message.take?.takeId === takeId);
    a.close();

    feedBacking(backing, 30, 9_000);
    await sleep(220);

    const b = await RelayClient.connectAs(server, 'participant-b', 'B');
    b.send({ type: 'take-status-request' });
    await b.waitFor((message) => message.type === 'take-status' && message.lifecycle === 'recording' && message.take?.takeId === takeId);
    b.send({ type: 'stop-take', takeId });
    const ready = await waitReady(b, takeId);
    assert.equal(ready.take.stoppedByParticipantId, participantIdFor('participant-b'));

    b.close();
    backing.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a sustained backing outage is attached to the Take and degrades the final quality verdict', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-quality-outage-'));
  const server = await startRelay({
    ...FAST,
    RELAY_TAKE_DIR: directory,
    RELAY_BACKING_GRACE_MS: '1200',
  });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    await registerPlayback(control, 'quality-playback-a');
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');

    await loadRoomSong(control, { positionSeconds: 0, commandId: 'quality-load' });

    let backing = await startBacking(server);
    feedMic(control, 60);
    // Keep only a small real-audio frontier. Exact Take evidence must not count
    // wall-clock disconnect time while already-buffered backing is still what
    // the WAV actually receives.
    feedBacking(backing, 10);
    await sleep(80);

    await waitForRecordableFlow(control, control, backing);
    control.send({ type: 'start-take' });
    const start = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);
    await control.waitFor((message) => message.type === 'take-status' && message.lifecycle === 'recording' && message.take?.takeId === takeId);

    feedMic(control, 80);
    // Let the small backing frontier drain before disconnecting so the next
    // emitted frames genuinely contain missing backing rather than buffered
    // pre-outage audio.
    await sleep(160);
    backing.close();
    await sleep(340);

    backing = await startBacking(server);
    feedBacking(backing, 40, 12_000);
    feedMic(control, 40, 5_000);
    await sleep(100);

    control.send({ type: 'stop-take', takeId });
    const ready = await waitReady(control, takeId);
    assert.equal(ready.take.quality.verdict, 'degraded');
    assert.ok(ready.take.quality.evidence.backingUnavailableMs >= 250);
    assert.equal(ready.take.quality.evidence.events['backing-transport-disconnected'], 1);
    assert.equal(ready.take.quality.evidence.events['backing-transport-connected'], 1);
    assert.equal(
      ready.take.quality.issues.some((issue: { code: string; severity: string }) => (
        issue.code === 'backing-unavailable' && issue.severity === 'critical'
      )),
      true,
    );

    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a Robot source that closes during a Take is recorded on the Take', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-robot-close-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    await establishRoomSong(control, 'robot-close-playback-a');

    const backing = await startBacking(server);
    feedMic(control, 60);
    feedBacking(backing, 60);
    await sleep(80);

    control.send({ type: 'start-take' });
    const start = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);
    await control.waitFor((message) => message.type === 'take-status' && message.lifecycle === 'recording' && message.take?.takeId === takeId);

    const robot = await RelayClient.connectInfrastructure(server);
    robot.send({ type: 'robot-source-hello' });
    await sleep(100);
    robot.close();
    feedMic(control, 20);
    feedBacking(backing, 20);
    await sleep(100);

    control.send({ type: 'stop-take', takeId });
    const ready = await waitReady(control, takeId);
    assert.equal(ready.take.quality.evidence.events['robot-source-disconnected'], 1);

    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a Mic or Desktop Source that restarts its capture during a Take is recorded on the Take', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-capture-restart-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    await establishRoomSong(control, 'capture-restart-playback-a');

    const backing = await startBacking(server);
    feedMic(control, 60);
    feedBacking(backing, 60);
    await sleep(80);

    await waitForRecordableFlow(control, control, backing);
    control.send({ type: 'start-take' });
    const start = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);
    await control.waitFor((message) => message.type === 'take-status' && message.lifecycle === 'recording' && message.take?.takeId === takeId);

    control.newCaptureSession();
    backing.newCaptureSession();
    feedMic(control, 20);
    feedBacking(backing, 20);
    await sleep(100);

    control.send({ type: 'stop-take', takeId });
    const ready = await waitReady(control, takeId);
    assert.equal(ready.take.quality.evidence.events['mic-capture-restarted'], 1);
    assert.equal(ready.take.quality.evidence.events['backing-capture-restarted'], 1);

    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a Desktop Source or Robot that is replaced during a Take is recorded on the Take', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-source-replaced-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    await establishRoomSong(control, 'source-replaced-playback-a');

    const backing = await startBacking(server);
    feedMic(control, 60);
    feedBacking(backing, 60);
    await sleep(80);

    await waitForRecordableFlow(control, control, backing);
    control.send({ type: 'start-take' });
    const start = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);
    await control.waitFor((message) => message.type === 'take-status' && message.lifecycle === 'recording' && message.take?.takeId === takeId);

    const newerTab = await startBacking(server);
    const firstRobot = await RelayClient.connectInfrastructure(server);
    firstRobot.send({ type: 'robot-source-hello' });
    await sleep(100);
    const secondRobot = await RelayClient.connectInfrastructure(server);
    secondRobot.send({ type: 'robot-source-hello' });
    await firstRobot.waitForType('robot-source-replaced');
    feedMic(control, 20);
    feedBacking(newerTab, 20);
    await sleep(100);

    control.send({ type: 'stop-take', takeId });
    const stopped = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'stop');
    assert.equal(stopped.duplicate, false);
    // A second Stop for the same Take is the same request, not a new one.
    const againFrom = control.messages.length;
    control.send({ type: 'stop-take', takeId });
    const again = await waitForNewMessage(control, againFrom, (message) => (
      message.type === 'take-command-accepted' && message.command === 'stop'
    ));
    assert.equal(again.duplicate, true);
    const ready = await waitReady(control, takeId);
    const events = ready.take.quality.evidence.events;
    assert.equal(events['backing-transport-replaced'], 1);
    assert.equal(events['robot-source-connected'], 1);
    assert.equal(events['robot-source-replaced'], 1);

    secondRobot.close();
    newerTab.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a Mic that drops and comes back with a new capture during a Take is recorded on the Take', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-mic-return-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory, RELAY_MIC_TRANSPORT_GRACE_MS: '5000' });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    await establishRoomSong(control, 'mic-return-playback-a');
    const mic = await RelayClient.connectAs(server, 'participant-a', 'A');
    mic.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await mic.waitFor((message) => message.type === 'registered' && message.role === 'publisher');

    const backing = await startBacking(server);
    feedMic(mic, 60);
    feedBacking(backing, 60);
    await sleep(80);

    control.send({ type: 'start-take' });
    const start = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);
    await control.waitFor((message) => message.type === 'take-status' && message.lifecycle === 'recording' && message.take?.takeId === takeId);

    // The phone's socket drops; it comes back within the grace with a fresh capture.
    mic.close();
    await sleep(100);
    const returned = await RelayClient.connectAs(server, 'participant-a', 'A');
    returned.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 2 });
    await returned.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    feedMic(returned, 20);
    feedBacking(backing, 20);
    await sleep(100);

    control.send({ type: 'stop-take', takeId });
    const ready = await waitReady(control, takeId);
    const events = ready.take.quality.evidence.events;
    assert.equal(events['mic-transport-disconnected'], 1);
    assert.equal(events['mic-transport-connected'], 1);
    assert.equal(events['mic-capture-restarted'], 1);

    returned.close();
    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('ending the authoritative live mix auto-finalizes the active Take instead of leaving fake recording state', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-mix-end-'));
  const server = await startRelay({
    ...FAST,
    RELAY_TAKE_DIR: directory,
    RELAY_BACKING_GRACE_MS: '100',
  });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    await establishRoomSong(control, 'mix-end-playback-a');
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    const backing = await startBacking(server);
    feedMic(control, 8);
    feedBacking(backing, 8);
    await sleep(60);

    control.send({ type: 'start-take' });
    const start = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);
    feedBacking(backing, 20, 11_000);
    feedMic(control, 20);
    await sleep(180);

    backing.close();
    const ready = await waitReady(control, takeId);
    assert.equal(ready.take.stopReason, 'mix-ended');
    assert.equal(ready.take.stoppedByParticipantId, null);
    assert.ok(ready.take.artifact.durationMs > 0);
    assert.ok(ready.take.quality, 'auto-finalized Takes keep their quality evidence');

    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('Start Take follows blocked product health while a Song route has no audio flow', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-health-gate-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    await establishRoomSong(control, 'health-gate-playback-a');
    const backing = await startBacking(server);

    control.send({ type: 'product-status-request' });
    const product = await control.waitFor((message) => (
      message.type === 'product-status'
      && message.health === 'blocked'
      && message.attention?.code === 'audio-unavailable'
    ));
    assert.equal(product.actions.canStartTake, false);
    assert.equal(product.actions.startTakeBlockedReason, 'room-blocked');
    assert.equal(product.actions.startTakeBlockingIssue?.cause, 'backing-stalled');

    control.send({ type: 'start-take' });
    const rejected = await control.waitFor((message) => (
      message.type === 'take-command-rejected'
      && message.command === 'start'
    ));
    assert.equal(rejected.reason, 'room-blocked');

    backing.close();
    control.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('Take commands require participant identity, recordable room audio, and the current Take id', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-reject-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  try {
    const anonymous = await RelayClient.connect(server);
    anonymous.send({ type: 'start-take' });
    assert.equal((await anonymous.waitForType('take-command-rejected')).reason, 'participant-required');

    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    control.send({ type: 'start-take' });
    assert.equal((await control.waitForType('take-command-rejected')).reason, 'mic-required');

    const backing = await startBacking(server);
    feedBacking(backing, 8);
    await sleep(60);
    control.send({ type: 'start-take' });
    const noSong = await control.waitFor((message) => (
      message.type === 'take-command-rejected'
      && message.command === 'start'
      && message.reason === 'mic-required'
    ));
    assert.equal(noSong.reason, 'mic-required');

    await establishRoomSong(control, 'reject-playback-a');
    feedBacking(backing, 8);
    await sleep(60);

    // A loaded Song preserves the existing backing-only start path. Correctness
    // repair must not silently require a Mic for a mode the product already had.
    control.send({ type: 'start-take' });
    const start = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    const takeId = String(start.takeId);

    // Mic may join later without changing the room-owned Take identity.
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    feedMic(control, 8);
    feedBacking(backing, 8);
    await sleep(60);

    control.send({ type: 'product-status-request' });
    const recordingProduct = await control.waitFor((message) => (
      message.type === 'product-status'
      && message.take?.takeId === takeId
      && message.take?.lifecycle === 'recording'
    ));
    // This fixture has burst PCM and a cued song, not a playing calibration
    // path. Its ordinary readiness gates still apply; Take itself cannot veto
    // passive Content work (covered with live streams in room-availability).
    assert.notEqual(recordingProduct.actions.startCalibrationBlockedReason, 'take-active');

    control.send({ type: 'stop-take', takeId: 'older-take' });
    const stale = await control.waitFor((message) => message.type === 'take-command-rejected' && message.command === 'stop');
    assert.equal(stale.reason, 'stale-take');

    control.send({ type: 'stop-take', takeId });
    await waitReady(control, takeId);

    backing.close();
    control.close();
    anonymous.close();
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
