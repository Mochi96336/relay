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
  memory.remember('usb', '1:3', 240);
  assert.equal(memory.predict('usb'), 61);
  memory.remember('usb', '1:4', 70);
  assert.equal(memory.predict('usb'), 65.5);
  for (const [capture, ms] of [['1:5', 10], ['1:6', 12], ['1:7', 14]] as const) memory.remember('usb', capture, ms);
  assert.equal(memory.predict('usb'), 14, '240, 70, 10, 12, 14');
  assert.equal(memory.predict('other'), null);
}));

test('an offset past 250 ms is left out until another capture comes near it', inTemporaryDirectory((directory) => {
  const memory = new MicPathMemory({ file: path.join(directory, 'mic-paths.json') });
  memory.remember('phone', '1:1', 312);
  assert.equal(memory.predict('phone'), null, 'one capture is not enough to move a voice this far');
  memory.remember('phone', '1:1', 318);
  assert.equal(memory.predict('phone'), null, 'another song on the same capture is no second opinion');
  memory.remember('phone', '1:2', 95);
  assert.equal(memory.predict('phone'), 95, '318, 95');
  // A Mic that really is this late is believed the second time.
  memory.remember('bluetooth', '1:3', 300);
  memory.remember('bluetooth', '1:4', 360);
  assert.equal(memory.predict('bluetooth'), 330);
  memory.remember('unsettled', '1:5', 300);
  memory.remember('unsettled', '1:6', 361);
  assert.equal(memory.predict('unsettled'), null, '61 ms apart');
  memory.remember('early', '1:7', -251);
  assert.equal(memory.predict('early'), null);
  memory.remember('late', '1:8', 250);
  assert.equal(memory.predict('late'), 250);
}));

test('any other of the five captures can vouch for an offset past 250 ms', inTemporaryDirectory((directory) => {
  const memory = new MicPathMemory({ file: path.join(directory, 'mic-paths.json') });
  const predicted = (...offsetsMs: number[]) => {
    const mic = offsetsMs.join();
    offsetsMs.forEach((ms, capture) => memory.remember(mic, `1:${capture}`, ms));
    return memory.predict(mic);
  };
  assert.equal(predicted(300, 300), 300, 'the very same value');
  assert.equal(predicted(300, 10, 350), 300, 'not only the capture right before');
  assert.equal(predicted(250, 310), 280, 'one that needs no second opinion itself');
  assert.equal(predicted(300, 0, 10, 20, 320), 20, 'the oldest of the five');
  assert.equal(predicted(300, -300), null, 'but not one as far off on the other side');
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
  // One whose input changed and changed back cannot vouch for itself.
  memory.remember('phone', '1:4', 318);
  memory.remember('headset', '1:4', 30);
  memory.remember('phone', '1:4', 320);
  assert.equal(memory.predict('phone'), null);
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
  writeFileSync(file, '{"usb":{"offsetsMs":[300,5,10,20,30,320]}}');
  assert.equal(new MicPathMemory({ file }).predict('usb'), 15, 'only the last five are read');

  for (const damaged of ['{', 'null', '{"usb":null}', '{"usb":{"offsetsMs":"61"}}', '{"usb":{"offsetsMs":[null]}}']) {
    writeFileSync(file, damaged);
    assert.equal(new MicPathMemory({ file }).predict('usb'), null, damaged);
  }
}));

test('a singer who cannot be calibrated is placed where this Mic was found before', inTemporaryDirectory(async (directory) => {
  const INPUT = 'Desk Mic (1234:5678)';
  const file = path.join(directory, 'balance', 'mic-paths.json');
  mkdirSync(path.dirname(file));
  const keyFor = (inputLabel: string) => VoiceLoudnessMemory.key(participantIdFor('sample-song-phone'), inputLabel);
  const key = keyFor(INPUT);
  writeFileSync(file, JSON.stringify({
    [key]: { offsetsMs: [75, 80, 300], updatedAtMs: 1 },
    [keyFor('Odd Mic')]: { offsetsMs: [312], updatedAtMs: 1 },
  }));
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
    assert.equal(known.sampleSongFallback.pathOffsetMs, 77.5, JSON.stringify(known.sampleSongFallback));
    assert.equal(known.sampleSongFallback.pathOffsetFrom, 'memory');
    assert.ok(Math.abs(known.fallbackNetworkMs - known.sampleSongFallback.candidateMs - 77.5) < 25,
      `${known.fallbackNetworkMs} from ${known.sampleSongFallback.candidateMs}`);

    // One capture 312 ms out is no reason to open the next song there.
    report('Odd Mic');
    for (let i = 13; i <= 19; i++) await tick(i);
    const odd = await status();
    assert.equal(odd.sampleSongFallback.pathOffsetMs, null, JSON.stringify(odd.sampleSongFallback));
    assert.equal(odd.sampleSongFallback.pathOffsetFrom, null);
    assert.ok(Math.abs(odd.fallbackNetworkMs - odd.sampleSongFallback.candidateMs) < 25,
      `the last Mic's 77.5 ms must be gone too: ${odd.fallbackNetworkMs} from ${odd.sampleSongFallback.candidateMs}`);
  } finally {
    for (const client of clients) client.close();
    await server.stop();
  }
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8'))[key].offsetsMs, [75, 80, 300], 'nothing was measured, nothing learned');
}));
