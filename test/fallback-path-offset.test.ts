import assert from 'node:assert/strict';
import test from 'node:test';

import { FallbackPathOffset } from '../src/fallback-path-offset.js';
import { RelayClient, pulseTrain, sleep, startRelay, toInt16 } from './helpers/harness.js';
import { joinSampleSongRoom, sampleSongVideoId } from './support/sample-song-room.js';

const PATH = { sessionGeneration: 1, micGeneration: 5, backingGeneration: 9, micSourceRate: 48_000, backingSourceRate: 48_000 };

/** Refreshes every 250 ms, as song clocks arrive, from `fromMs` for `seconds`. */
function singFor(offset: FallbackPathOffset, seconds: number, fromMs: number, at: {
  videoId?: string; context?: typeof PATH;
  candidateMs: number | null | ((index: number) => number | null); calibratedMs: number | null;
}) {
  let learned = 0;
  const refreshes = Math.round(seconds * 4) + 1;
  for (let index = 0; index < refreshes; index++) {
    const candidateMs = typeof at.candidateMs === 'function' ? at.candidateMs(index) : at.candidateMs;
    if (offset.observe({
      context: at.context ?? PATH, videoId: at.videoId ?? 'song-a', candidateMs, calibratedAdvanceMs: at.calibratedMs,
    }, fromMs + index * 250)) learned++;
  }
  return learned;
}

test('what a calibration adds to sample/song is learned once it has held for three seconds', () => {
  const offset = new FallbackPathOffset();
  assert.equal(singFor(offset, 2.5, 0, { candidateMs: -180, calibratedMs: -40 }), 0);
  assert.equal(offset.ms, null);
  // The steady alternation of sample/song does not keep it from settling.
  assert.equal(singFor(offset, 4, 10_000, { candidateMs: index => index % 2 ? -180 : -204, calibratedMs: -40 }), 1);
  assert.ok(offset.ms! >= 140 && offset.ms! <= 164, String(offset.ms));
});

test('the difference outlives the calibration, and the next song learns its own', () => {
  const offset = new FallbackPathOffset();
  singFor(offset, 3, 0, { candidateMs: -180, calibratedMs: -40 });
  assert.equal(offset.ms, 140);
  // The song drifts on; that drift is not the path's.
  singFor(offset, 10, 4000, { candidateMs: index => -180 - index * 4, calibratedMs: -40 });
  assert.equal(offset.ms, 140);
  // Song change: no calibration for eight seconds, the difference is kept.
  singFor(offset, 8, 15_000, { videoId: 'song-b', candidateMs: -300, calibratedMs: null });
  assert.equal(offset.ms, 140);
  singFor(offset, 3, 24_000, { videoId: 'song-b', candidateMs: -300, calibratedMs: -140 });
  assert.equal(offset.ms, 160);
});

test('an estimate that jumps about, lapses or is far out teaches nothing', () => {
  const offset = new FallbackPathOffset();
  // 2026-12-02 04:32: a Robot reloading over and over.
  singFor(offset, 6, 0, { candidateMs: index => -125 - index * 10, calibratedMs: -187 });
  assert.equal(offset.ms, null);
  singFor(offset, 6, 10_000, { candidateMs: index => index % 8 === 7 ? null : -180, calibratedMs: -40 });
  assert.equal(offset.ms, null);
  singFor(offset, 6, 20_000, { candidateMs: 900, calibratedMs: -234 });
  assert.equal(offset.ms, null);
  // Once it steadies, the first steady three seconds count.
  singFor(offset, 6, 30_000, { candidateMs: index => index < 8 ? -100 - index * 20 : -240, calibratedMs: -40 });
  assert.equal(offset.ms, 200);
});

test('another capture is another path', () => {
  const offset = new FallbackPathOffset();
  singFor(offset, 3, 0, { candidateMs: -180, calibratedMs: -40 });
  singFor(offset, 0, 4000, { candidateMs: -180, calibratedMs: null, context: { ...PATH, micGeneration: 6 } });
  assert.equal(offset.ms, null);
  singFor(offset, 3, 5000, { candidateMs: -180, calibratedMs: -40, context: { ...PATH, micGeneration: 6 } });
  assert.equal(offset.ms, 140, 'the same song can be learned again on the new path');
});

test('a withdrawn calibration leaves the voice where it had put it, not at the bare estimate', async () => {
  const RATE = 48_000;
  const PIECE = RATE / 20;
  const LEAD = RATE;
  // What the Mic really lags the backing by, and what the song clocks say.
  const LAG_MS = 400;
  const CLOCK_MS = 200;
  const server = await startRelay({
    RELAY_CALIBRATION_PROBE: '0', RELAY_CALIBRATION_VALIDATION: '0', RELAY_AUTO_CALIBRATE: '1',
    RELAY_AUTO_CALIBRATION_RETRY_MS: '100', RELAY_CALIBRATION_AGREEMENT: '1',
  });
  const clients: RelayClient[] = [];
  let pump: NodeJS.Timeout | undefined;
  try {
    const { phone, backing, robot, telemetry, status } = await joinSampleSongRoom(server, clients);
    const lag = RATE * LAG_MS / 1000;
    const master = pulseTrain(RATE * 45, RATE, 11);
    // PCM keeps a second ahead of the clock on its own timer, so a busy machine
    // catches up instead of reading as a Mic that stopped.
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
    const tick = async (robotOffsetMs: number) => {
      const sampleIndex = sent, seconds = sent / RATE, at = Date.now();
      robot.send({ type: 'robot-player-offset', offsetMs: robotOffsetMs, songObservation: {
        videoId: sampleSongVideoId, state: 1, mediaSeconds: seconds + CLOCK_MS / 1000, playbackRate: 1, observedAtUnixMs: at } });
      telemetry(1, seconds, { generation: 1, sampleRate: RATE, sampleIndex, mediaDeltaSeconds: 0, uncertaintyMs: 40 });
      await sleep(30);
      backing.send({ type: 'backing-song-clock', generation: 1, sampleRate: RATE, sampleIndex, observedAtUnixMs: at });
      await sleep(220);
    };
    let live = await status();
    for (let i = 0; i < 120 && live.sampleSongFallback.pathOffsetMs === null; i++) { await tick(CLOCK_MS); live = await status(); }
    // Where each side's first PCM landed moves both answers alike, by over
    // 100 ms on a busy machine; the difference between them it does not move.
    assert.notEqual(live.activeMicLagMs, null, JSON.stringify(live));
    assert.ok(Math.abs(live.sampleSongFallback.pathOffsetMs - (LAG_MS - CLOCK_MS)) < 25, JSON.stringify(live.sampleSongFallback));
    // Let the silent fallback settle under the calibration, then lose the Robot's mapping.
    for (let i = 0; i < 6; i++) await tick(CLOCK_MS);
    const held = await status();
    assert.notEqual(held.activeMicLagMs, null);
    await tick(10_000_000);
    const lost = await status();
    assert.equal(lost.activeMicLagMs, null, JSON.stringify(lost));
    assert.ok(Math.abs(lost.requestedMicAdvanceMs - held.activeMicLagMs) < 50,
      `asked for ${lost.requestedMicAdvanceMs}, calibrated ${held.activeMicLagMs}`);
    assert.ok(lost.requestedMicAdvanceMs - lost.sampleSongFallback.candidateMs > 120,
      `bare estimate ${lost.sampleSongFallback.candidateMs}`);
  } finally {
    clearInterval(pump);
    for (const client of clients) client.close();
    await server.stop();
  }
});
