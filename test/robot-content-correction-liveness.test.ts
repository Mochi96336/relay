import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  RelayClient,
  pulseTrain,
  sleep,
  startRelay,
  toInt16,
  type RelayServer,
} from './helpers/harness.js';
import { playingRoomSong } from './support/client-commands.js';

const RATE = 48_000;
const FRAME_SAMPLES = Math.round(RATE * 0.02);
const PATH_LAG_MS = 250;
const PLAYER_AHEAD_MS = 450; // Largest usable residual; larger reports are convergence.
// How long the song from before a seek keeps arriving: the boot probe found the
// Robot's backing 200 ms behind its player at most (112 of 113 runs in 2026-12),
// and the sender may hold another 200 ms.
const OLD_BACKING_MS = 600;
const SONG_SAMPLES = RATE * 60;

const source = readFileSync(new URL('../public/source.js', import.meta.url), 'utf8');

const PROBE_FAST = {
  RELAY_CALIBRATION_PROBE: '1',
  RELAY_CALIBRATION_PROBE_RETRY_MS: '100',
  RELAY_CALIBRATION_PROBE_REPLY_TIMEOUT_MS: '100',
  RELAY_CALIBRATION_PROBE_MAX_ATTEMPTS: '2',
  RELAY_CALIBRATION_PROBE_ANALYSIS_TIMEOUT_MS: '1500',
  RELAY_AUTO_CALIBRATE: '1',
  RELAY_AUTO_CALIBRATION_RETRY_MS: '100',
  RELAY_CALIBRATION_AGREEMENT: '1',
  RELAY_CALIBRATION_TIMEOUT_MS: '30000',
};

/**
 * A Robot room as a singer has it: the Song playing, both captures arriving in
 * real time, and the Robot's page reporting its player four times a second. The
 * backing lags the Mic by PATH_LAG_MS plus how far ahead the player is, and
 * follows a seek of the player OLD_BACKING_MS later.
 */
async function liveRobotRoom(server: RelayServer) {
  const backing = await RelayClient.connectBacking(server, { robot: true });
  const publisher = await RelayClient.connectAs(server, 'singer', 'Singer');
  publisher.send({ type: 'register', role: 'publisher', sampleRate: RATE });
  await publisher.waitForType('registered');
  const robot = await RelayClient.connectInfrastructure(server);
  robot.send({ type: 'robot-source-hello' });
  const monitor = await RelayClient.connectMonitor(server);
  const songReport = await playingRoomSong(publisher, { transportId: 'robot-room-playback' });

  const player = { aheadMs: PLAYER_AHEAD_MS, reporting: true };
  let arrivingAheadMs = player.aheadMs;
  const timers: NodeJS.Timeout[] = [];
  const master = pulseTrain(SONG_SAMPLES + RATE, RATE, 73);
  const mic = toInt16(master.subarray(0, SONG_SAMPLES), 0.45, 0.004, 137);
  const startedAt = Date.now();
  let cursor = 0;
  let reportedAt = 0;
  const live = setInterval(() => {
    if (Date.now() - reportedAt >= 250) {
      reportedAt = Date.now();
      publisher.send(songReport());
      if (player.reporting) robot.send({ type: 'robot-player-offset', offsetMs: player.aheadMs });
    }
    const due = Math.min(SONG_SAMPLES, ((Date.now() - startedAt) * RATE) / 1_000);
    for (; cursor + FRAME_SAMPLES <= due; cursor += FRAME_SAMPLES) {
      const from = cursor + Math.round((RATE * (PATH_LAG_MS + arrivingAheadMs)) / 1_000);
      backing.sendPcm(toInt16(master.subarray(from, from + FRAME_SAMPLES), 0.9));
      publisher.sendPcm(mic.subarray(cursor * 2, (cursor + FRAME_SAMPLES) * 2));
    }
  }, 40);

  return {
    robot,
    monitor,
    /** The page seeks its player, and says nothing until the player has settled. */
    correct(aheadMs: number, settleMs: number) {
      player.aheadMs = aheadMs;
      player.reporting = false;
      robot.send({ type: 'source-seeked' });
      timers.push(
        setTimeout(() => { arrivingAheadMs = aheadMs; }, OLD_BACKING_MS),
        setTimeout(() => { player.reporting = true; }, settleMs),
      );
    },
    close() {
      clearInterval(live);
      for (const timer of timers) clearTimeout(timer);
      for (const client of [monitor, robot, publisher, backing]) client.close();
    },
  };
}

async function waitForTimingStatus(
  monitor: RelayClient,
  predicate: (status: Record<string, any>) => boolean,
  timeoutMs: number,
) {
  const from = monitor.messages.length;
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, any> | undefined;
  while (Date.now() < deadline) {
    monitor.send({ type: 'timing-calibration-status-request' });
    await sleep(50);
    const statuses = monitor.messages.slice(from).filter((message) => message.type === 'timing-calibration-status');
    last = statuses.at(-1);
    const match = statuses.find(predicate);
    if (match) return match;
  }
  throw new Error(`Timed out waiting for timing status. Last=${JSON.stringify(last ?? null)}`);
}

function waitForContentLag(monitor: RelayClient, expectedMs: number) {
  return waitForTimingStatus(
    monitor,
    (status) => status.activeCalibrationKind === 'content'
      && status.timingMode === 'acoustic-calibration'
      && Math.abs(Number(status.activeMicLagMs) - expectedMs) <= 60,
    30_000,
  );
}

function productionCorrectionCadence() {
  const settleMatch = source.match(/const ROBOT_DELTA_SETTLE_MS = ([0-9_]+);/);
  assert.ok(settleMatch, 'production Source must declare Robot delta settle suppression');
  return { settleMs: Number(settleMatch[1].replaceAll('_', '')) };
}

/**
 * Source runs in the browser, so the server-side harness cannot observe its
 * seek decision directly. These assertions read the shipped decision instead -
 * deliberately as a shape check, because the alternative is no coverage of the
 * client half of the convergence contract at all.
 */
test('production Source converges gross media drift without outrunning its own offset reporting', () => {
  const { settleMs } = productionCorrectionCadence();
  assert.equal(settleMs, 1_000);

  const start = source.indexOf('const shouldSeek = armed');
  const end = source.indexOf(';', start);
  assert.ok(start >= 0 && end > start, 'Source must keep an explicit seek decision');
  const shouldSeek = source.slice(start, end + 1);

  assert.match(shouldSeek, /Math\.abs\(errorSeconds\) > 0\.45/);
  assert.doesNotMatch(
    shouldSeek,
    /calibrat/i,
    'bootstrap convergence must not require the calibration it is trying to make possible',
  );
  // A seek suppresses offset reporting for the whole settle window, so seeking
  // again before it expires guarantees the server never sees the fresh delta it
  // needs to map the song again. The settle window is therefore the floor between
  // corrections, not a shorter cadence that can outrun it.
  assert.match(
    shouldSeek,
    /now >= robotDeltaSuppressedUntil/,
    'the seek floor must be the settle window that gates offset reporting',
  );
  assert.match(
    shouldSeek,
    /offsetReportedSinceSeek/,
    'while the offset path is open, a correction must be answered before the next one',
  );
});

test('production Source follows the room playback rate instead of seeking against it', () => {
  // The room clock advances at the Song's rate. A follower pinned at 1x while
  // the room plays at 2x accumulates error at one second per second, which
  // turns every correction stale before the next tick - a seek loop no cadence
  // rule can bound, produced by an ordinary product action.
  assert.match(
    source,
    /player\.setPlaybackRate\(desiredRate\)/,
    'Source must apply the room playback rate to its own player',
  );
  assert.match(
    source,
    /const desiredRate = Number\(timeline\.playbackRate\)/,
    'the applied rate must come from the room timeline, not a local assumption',
  );
});

test('a correction withdraws the content lag at once, and content measures the song again after the last one', async () => {
  const { settleMs } = productionCorrectionCadence();
  const server = await startRelay(PROBE_FAST);
  const room = await liveRobotRoom(server);
  try {
    // The Robot plays 450 ms ahead of the room, and content finds 250 + 450 ms.
    await waitForContentLag(room.monitor, PATH_LAG_MS + PLAYER_AHEAD_MS);

    // Three corrections as fast as the page makes them: it reports its player
    // once between two seeks. Backing from before each seek still arrives.
    room.correct(300, settleMs);
    const withdrawn = await waitForTimingStatus(
      room.monitor, (status) => status.timingMode === 'network-estimate', 3_000,
    );
    assert.equal(withdrawn.activeMicLagMs, null);
    assert.equal(withdrawn.robotDeltaFresh, false);
    const withdrawnAt = room.monitor.messages.length;
    for (const aheadMs of [150, 0]) {
      await sleep(settleMs + 300);
      room.correct(aheadMs, settleMs);
    }
    const measured = await waitForContentLag(room.monitor, PATH_LAG_MS);
    assert.ok(
      Math.abs(Number(measured.micLagMs) - PATH_LAG_MS) <= 60,
      `the new measurement must stand on the new mapping, got ${measured.micLagMs} ms`,
    );

    const applied = room.monitor.messages.slice(withdrawnAt)
      .filter((message) => message.type === 'timing-calibration-status' && message.activeMicLagMs !== null)
      .map((message) => Math.round(Number(message.activeMicLagMs)));
    assert.ok(
      applied.length > 0 && applied.every((lagMs) => Math.abs(lagMs - PATH_LAG_MS) <= 60),
      `a lag from before the corrections was applied again: ${[...new Set(applied)]}`,
    );
  } finally {
    room.close();
    await server.stop();
  }
});
