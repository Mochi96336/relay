import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { MicPathMemory } from '../src/mic-path-memory.js';
import { VoiceLoudnessMemory } from '../src/voice-loudness-memory.js';
import { participantIdFor, RelayClient, sleep, startRelay } from './helpers/harness.js';
import { joinSampleSongRoom, sampleSongVideoId as videoId } from './support/sample-song-room.js';
import { uplinkHealthReport } from './support/uplink-health.js';

function inTemporaryDirectory(run: (directory: string) => Promise<void> | void) {
  return async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'relay-mic-path-'));
    try { await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
  };
}

test('a Mic is expected where its last five captures put it, by their median', inTemporaryDirectory((directory) => {
  const memory = new MicPathMemory({ file: path.join(directory, 'mic-paths.json') });
  assert.equal(memory.predict('usb'), null);
  assert.equal(memory.predict(null), null);
  memory.remember('usb', '1:1', 61);
  assert.equal(memory.predict('usb'), 61);
  // One capture that went wrong does not decide the next.
  memory.remember('usb', '1:2', 50);
  memory.remember('usb', '1:3', 352);
  assert.equal(memory.predict('usb'), 61);
  memory.remember('usb', '1:4', 70);
  assert.equal(memory.predict('usb'), 65.5);
  for (const [capture, ms] of [['1:5', 10], ['1:6', 12], ['1:7', 14]] as const) memory.remember('usb', capture, ms);
  assert.equal(memory.predict('usb'), 14, '352, 70, 10, 12, 14');
  assert.equal(memory.predict('other'), null);
}));

test('a capture counts once, with the last offset learned on it', inTemporaryDirectory((directory) => {
  const memory = new MicPathMemory({ file: path.join(directory, 'mic-paths.json') });
  memory.remember('usb', '1:1', 60);
  for (let song = 0; song < 10; song++) memory.remember('usb', '1:2', 200 + song);
  memory.remember('usb', '1:3', 62);
  assert.equal(memory.predict('usb'), 62, '60, 209, 62');
  // The same capture number under another singer is another capture.
  memory.remember('ipad', '1:3', 20);
  memory.remember('usb', '1:3', 64);
  assert.equal(memory.predict('ipad'), 20);
}));

test('what was remembered survives a restart, and a damaged file starts empty', inTemporaryDirectory(async (directory) => {
  const file = path.join(directory, 'balance', 'mic-paths.json');
  mkdirSync(path.dirname(file));
  const memory = new MicPathMemory({ file });
  memory.remember('usb', '1:1', 61.4);
  memory.remember('usb', '1:2', Number.NaN);
  await memory.flush();
  const restarted = new MicPathMemory({ file });
  assert.equal(restarted.predict('usb'), 61);
  // Capture numbers start over with the server: 1:1 is a new capture now.
  restarted.remember('usb', '1:1', 71);
  assert.equal(restarted.predict('usb'), 66);

  for (const damaged of ['{', 'null', '{"usb":null}', '{"usb":{"offsetsMs":"61"}}', '{"usb":{"offsetsMs":[null]}}']) {
    writeFileSync(file, damaged);
    assert.equal(new MicPathMemory({ file }).predict('usb'), null, damaged);
  }
}));

test('a singer who cannot be calibrated is placed where this Mic was found before', inTemporaryDirectory(async (directory) => {
  const INPUT = 'Desk Mic (1234:5678)';
  const file = path.join(directory, 'balance', 'mic-paths.json');
  mkdirSync(path.dirname(file));
  const key = VoiceLoudnessMemory.key(participantIdFor('sample-song-phone'), INPUT);
  writeFileSync(file, JSON.stringify({ [key]: { offsetsMs: [75, 80, 300], updatedAtMs: 1 } }));
  const server = await startRelay({
    RELAY_TAKE_DIR: directory,
    RELAY_AUTO_CALIBRATE: '0', RELAY_CALIBRATION_PROBE: '0', RELAY_CALIBRATION_VALIDATION: '0' });
  const clients: RelayClient[] = [];
  try {
    const { phone, backing, robot, telemetry, status } = await joinSampleSongRoom(server, clients, { audioPackets: true });
    const tick = async (index: number) => {
      const pcm = Buffer.alloc(12_000 * 2);
      phone.sendAudioPacket(pcm); backing.sendPcm(pcm);
      const at = Date.now();
      robot.send({ type: 'robot-player-offset', offsetMs: 200, songObservation: {
        videoId, state: 1, mediaSeconds: index * .25 + .2, playbackRate: 1, observedAtUnixMs: at } });
      telemetry(1, index * .25, { generation: 1, sampleRate: 48_000,
        sampleIndex: index * 12_000, mediaDeltaSeconds: 0, uncertaintyMs: 40 });
      await sleep(30);
      backing.send({ type: 'backing-song-clock', generation: 1, sampleRate: 48_000,
        sampleIndex: index * 12_000, observedAtUnixMs: at });
      await sleep(220);
    };
    const report = (inputLabel: string) => phone.send({ type: 'audio-uplink-health', ...uplinkHealthReport(1, 48_000, {
      capture: { inputLabel, device: 'Test', echoCancellation: false, noiseSuppression: false, autoGainControl: false, audioSessionType: null } }) });

    // A Mic never calibrated before gets the bare estimate.
    report('Another Mic');
    for (let i = 1; i <= 5; i++) await tick(i);
    const bare = await status();
    assert.equal(bare.sampleSongFallback.pathOffsetMs, null, JSON.stringify(bare.sampleSongFallback));
    assert.equal(bare.sampleSongFallback.pathOffsetFrom, null);

    report(INPUT);
    for (let i = 6; i <= 12; i++) await tick(i);
    const known = await status();
    assert.equal(known.activeMicLagMs, null);
    assert.equal(known.sampleSongFallback.pathOffsetMs, 80, JSON.stringify(known.sampleSongFallback));
    assert.equal(known.sampleSongFallback.pathOffsetFrom, 'memory');
    assert.ok(Math.abs(known.fallbackNetworkMs - known.sampleSongFallback.candidateMs - 80) < 25,
      `${known.fallbackNetworkMs} from ${known.sampleSongFallback.candidateMs}`);
  } finally {
    for (const client of clients) client.close();
    await server.stop();
  }
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8'))[key].offsetsMs, [75, 80, 300], 'nothing was measured, nothing learned');
}));
