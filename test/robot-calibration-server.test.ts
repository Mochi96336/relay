import assert from 'node:assert/strict';
import test from 'node:test';

import {
  QUICK_PROBE,
  RelayClient,
  laggedPair,
  pulseTrain,
  sendPcmInChunks,
  sleep,
  startCalibrationCollecting,
  startRelay,
  toInt16,
  tone,
  waitForNewMessage,
} from './helpers/harness.js';
import { playingRoomSong, timingStatus } from './support/client-commands.js';

const RATE = 48_000;
const FAST = {
  RELAY_LIVE_PREBUFFER_MS: '200',
  // Generous: a calibration has to finish even under a loaded full run.
  RELAY_CALIBRATION_TIMEOUT_MS: '15000',
  RELAY_AUTO_CALIBRATE: '0',
  RELAY_CALIBRATION_AGREEMENT: '1',
  RELAY_CALIBRATION_PROBE: '0',
  RELAY_CALIBRATION_VALIDATION: '0',
};

/**
 * Sends real-time 20 ms frames, as a live capture would, until stopped: one
 * second of the pulse train, looped. A 20 ms train on its own is exact zeros
 * (its first pulse is 50 ms in), and a Mic capture of exact zeros holds the
 * probe for up to 15 s once its first audibility window closes.
 */
function streamLive(client: RelayClient, gain: number) {
  const capture = toInt16(pulseTrain(RATE, RATE, 5), gain);
  const frameBytes = (RATE / 50) * 2;
  let offset = 0;
  const timer = setInterval(() => {
    client.sendPcm(capture.subarray(offset, offset + frameBytes));
    offset = (offset + frameBytes) % capture.length;
  }, 20);
  return () => clearInterval(timer);
}

test('a content calibration from the desktop route does not survive the room becoming Robot', async () => {
  // The drop only applies while a Robot boot probe is the room's strategy.
  const server = await startRelay({ ...FAST, RELAY_CALIBRATION_PROBE: '1' });
  try {
    const backing = await RelayClient.connectInfrastructure(server);
    const publisher = await RelayClient.connectAs(server, 'singer', 'Singer');
    const monitor = await RelayClient.connectAs(server, 'listener', 'Listener');
    backing.send({ type: 'register', role: 'backing', sampleRate: RATE });
    publisher.send({ type: 'register', role: 'publisher', sampleRate: RATE });
    monitor.send({ type: 'register', role: 'monitor' });
    await Promise.all([
      backing.waitForType('registered'),
      publisher.waitForType('registered'),
      monitor.waitForType('registered'),
    ]);
    const songTelemetry = await playingRoomSong(publisher);
    const prime = async () => {
      publisher.send(songTelemetry());
      await Promise.all([
        sendPcmInChunks(backing, tone(0.5, 0.8)),
        sendPcmInChunks(publisher, tone(0.5, 0.4)),
      ]);
    };
    await prime();
    await startCalibrationCollecting(publisher, monitor, prime);
    const from = monitor.messages.length;
    const pair = laggedPair(8, RATE, 260);
    await Promise.all([
      sendPcmInChunks(backing, pair.backing),
      sendPcmInChunks(publisher, pair.mic),
    ]);
    const settled = await waitForNewMessage(monitor, from, (message) => (
      message.type === 'timing-calibration-status'
      && (message.state === 'complete' || message.state === 'failed')
    ), 20_000);
    assert.equal(settled.state, 'complete', `calibration did not complete: ${settled.error}`);
    assert.equal(settled.calibrationKind, 'content');

    // The Robot takes over the Source. The desktop measurement was taken
    // over a different path and must not keep driving the Robot room.
    const robot = await RelayClient.connectInfrastructure(server);
    robot.send({ type: 'robot-source-hello' });
    await monitor.waitFor((message) => message.type === 'source-status' && message.robotSourceConnected === true);
    await sleep(200);

    const after = await timingStatus(monitor);
    assert.notEqual(after.calibrationKind, 'content');
    assert.equal(after.micLagMs, null);
    assert.equal(after.activeMicLagMs, null);
  } finally {
    await server.stop();
  }
});

const ROBOT = { ...FAST, ...QUICK_PROBE };

test('a manual recalibration on the Robot route starts a fresh probe run after one ran out', async () => {
  const server = await startRelay(ROBOT);
  const stops: Array<() => void> = [];
  try {
    const backing = await RelayClient.connectInfrastructure(server);
    const publisher = await RelayClient.connectAs(server, 'singer', 'Singer');
    const monitor = await RelayClient.connectAs(server, 'listener', 'Listener');
    backing.send({ type: 'register', role: 'backing', sampleRate: RATE, robot: true });
    publisher.send({ type: 'register', role: 'publisher', sampleRate: RATE });
    monitor.send({ type: 'register', role: 'monitor' });
    await Promise.all([
      backing.waitForType('registered'),
      publisher.waitForType('registered'),
      monitor.waitForType('registered'),
    ]);
    const robot = await RelayClient.connectInfrastructure(server);
    robot.send({ type: 'robot-source-hello' });
    // A probe starts only while both legs are streaming.
    stops.push(streamLive(backing, 0.8), streamLive(publisher, 0.4));
    await sleep(500);

    // The phone cannot play the automatic probe, three times over.
    let answered = 0;
    let status = await timingStatus(monitor);
    const deadline = Date.now() + 10_000;
    while (!(status.probeActive === false && status.probeError) && Date.now() < deadline) {
      const requests = publisher.messages.filter((message) => message.type === 'play-calibration-probe');
      for (const request of requests.slice(answered)) {
        publisher.send({
          type: 'calibration-probe-failed',
          target: request.target,
          requestId: request.requestId,
          generation: publisher.generationId,
          reason: 'test: cannot play',
        });
        answered += 1;
      }
      await sleep(100);
      status = await timingStatus(monitor);
    }
    assert.match(String(status.probeError), /failed after 3 attempts/);
    assert.equal(status.automatic, true, 'that run was the automatic one');

    const from = monitor.messages.length;
    publisher.send({ type: 'start-timing-calibration' });
    const fresh = await waitForNewMessage(monitor, from, (message) => (
      message.type === 'timing-calibration-status' && message.probeActive === true
    ), 3_000);
    assert.equal(fresh.calibrationKind, 'boot-probe');
    assert.equal(fresh.automatic, false, 'this one was asked for');
    assert.equal(fresh.probePhase, 'mic-requested');
    assert.equal(fresh.probeActive, true);
    assert.equal(fresh.probeError, null, 'the exhausted run is behind us');
    assert.deepEqual(fresh.probeAttempts, { mic: 1, backing: 0 });
  } finally {
    for (const stop of stops) stop();
    await server.stop();
  }
});
