import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ProbeTakeStandIn, type ProbeTakeEvidence } from '../src/probe-take-stand-in.js';
import { pulseTrain, RelayClient, sleep, startRelay, toInt16 } from './helpers/harness.js';
import { joinSampleSongRoom, sampleSongVideoId } from './support/sample-song-room.js';

const PATH = { sessionGeneration: 1, micGeneration: 5, backingGeneration: 9, micSourceRate: 48_000, backingSourceRate: 48_000 };
const evidence = (over: Partial<ProbeTakeEvidence> = {}): ProbeTakeEvidence => ({
  context: PATH, takeActive: true, probeIdle: true, probeFinished: false,
  contentCollecting: false, contentConfirmed: false, hasResult: false, ...over,
});

test('content stands in only for a probe the Take keeps from starting', () => {
  for (const over of [{ takeActive: false }, { probeIdle: false }, { probeFinished: true }, { hasResult: true }]) {
    const standIn = new ProbeTakeStandIn();
    standIn.observe(evidence(over));
    assert.equal(standIn.active(PATH), false, JSON.stringify(over));
  }
  const standIn = new ProbeTakeStandIn();
  standIn.observe(evidence());
  assert.equal(standIn.active(PATH), true);
  assert.equal(standIn.active({ ...PATH, micGeneration: 6 }), false, 'another capture is another path');
});

test('after the Take, content finishes what it began and keeps what it confirmed', () => {
  const standIn = new ProbeTakeStandIn();
  const observe = (over: Partial<ProbeTakeEvidence>) => { standIn.observe(evidence(over)); return standIn.active(PATH); };
  observe({});
  assert.equal(observe({ takeActive: false, contentCollecting: true, hasResult: true }), true);
  assert.equal(observe({ takeActive: false, contentConfirmed: true, hasResult: true }), true);
  // The next song: the result no longer describes the room.
  assert.equal(observe({ takeActive: false, hasResult: true }), false, 'the probe has its turn');

  observe({});
  assert.equal(observe({ takeActive: false }), false, 'nothing measured in the Take');
});

test('a Take begun before the probe is calibrated by content, and stays so when it ends', async () => {
  const RATE = 48_000, PIECE = RATE / 20, LEAD = RATE, LAG_MS = 400, CLOCK_MS = 200;
  const takes = mkdtempSync(path.join(tmpdir(), 'relay-take-stand-in-'));
  const server = await startRelay({
    RELAY_TAKE_DIR: takes, RELAY_TAKE_MIN_FREE_GIB: '0', RELAY_CALIBRATION_PROBE: '1', RELAY_CALIBRATION_VALIDATION: '0', RELAY_AUTO_CALIBRATE: '1',
    // The chime waits for the phone's clock, which is when the singer presses record.
    RELAY_CALIBRATION_PROBE_PAGE_CLOCK_WAIT_MS: '60000',
    RELAY_AUTO_CALIBRATION_RETRY_MS: '100', RELAY_CALIBRATION_AGREEMENT: '1',
  });
  const clients: RelayClient[] = [];
  let pump: NodeJS.Timeout | undefined;
  try {
    const { phone, backing, robot, telemetry, status } = await joinSampleSongRoom(server, clients);
    const lag = RATE * LAG_MS / 1000;
    const master = pulseTrain(RATE * 60, RATE, 11);
    const startedAt = Date.now();
    let sent = 0;
    const feed = () => {
      const due = (Date.now() - startedAt) * RATE / 1000 + LEAD;
      for (; sent < due; sent += PIECE) {
        phone.sendPcm(toInt16(master.subarray(sent, sent + PIECE), 0.5));
        backing.sendPcm(toInt16(master.subarray(sent + lag, sent + lag + PIECE), 0.5));
      }
    };
    feed();
    pump = setInterval(feed, 20);
    const tick = async () => {
      const sampleIndex = sent, seconds = sent / RATE, at = Date.now();
      robot.send({ type: 'robot-player-offset', offsetMs: CLOCK_MS, songObservation: {
        videoId: sampleSongVideoId, state: 1, mediaSeconds: seconds + CLOCK_MS / 1000, playbackRate: 1, observedAtUnixMs: at } });
      telemetry(1, seconds, { generation: 1, sampleRate: RATE, sampleIndex, mediaDeltaSeconds: 0, uncertaintyMs: 40 });
      await sleep(30);
      backing.send({ type: 'backing-song-clock', generation: 1, sampleRate: RATE, sampleIndex, observedAtUnixMs: at });
      await sleep(220);
    };
    const chimes = () => phone.messages.filter(m => m.type === 'play-calibration-probe').length;

    for (let i = 0; i < 4; i++) await tick();
    phone.send({ type: 'start-take' });
    const started = await phone.waitFor(m => m.type === 'take-command-accepted' && m.command === 'start');
    assert.equal(chimes(), 0, 'the Take began first');
    let live = await status();
    for (let i = 0; i < 100 && live.confirmedCalibrationRevision === 0; i++) { await tick(); live = await status(); }
    assert.equal(live.confirmedCalibrationRevision, 1, JSON.stringify(live));
    assert.notEqual(live.activeMicLagMs, null);
    const lagMs = live.activeMicLagMs;
    assert.equal(chimes(), 0, 'no chime in the Take');

    phone.send({ type: 'stop-take', takeId: started.takeId });
    await phone.waitFor(m => m.type === 'take-command-accepted' && m.command === 'stop');
    for (let i = 0; i < 12; i++) await tick();
    live = await status();
    assert.notEqual(live.activeMicLagMs, null, 'the end of the Take does not withdraw it');
    assert.ok(Math.abs(live.activeMicLagMs - lagMs) < 30, `${lagMs} -> ${live.activeMicLagMs}`);
    assert.equal(chimes(), 0, 'nothing left for the chime to measure');
  } finally {
    clearInterval(pump);
    for (const client of clients) client.close();
    await server.stop();
    rmSync(takes, { recursive: true, force: true });
  }
});
