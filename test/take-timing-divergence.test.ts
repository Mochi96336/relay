import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  RelayClient,
  pulseTrain,
  sleep,
  startRelay,
  toInt16,
  waitForNewMessage,
  type RelayServer,
} from './helpers/harness.js';
import { registerPlayback } from './support/client-commands.js';

/** Recording witnesses the same live timing error as Listen, including quiet
 * waits and frontier constraints. Passive corrections continue during the Take;
 * missing mapping evidence cannot invent a new measured divergence. */

const RATE = 48_000;
const FRAME_SAMPLES = Math.round(RATE * 0.02);
const PATH_LAG_MS = 120;
const INITIAL_DELTA_MS = 150;
const REFERENCE_LAG_MS = PATH_LAG_MS + INITIAL_DELTA_MS;
/** Inside the residual fence, but 300 ms beyond the initial alignment. */
const DRIFTED_DELTA_MS = 450;
const MASTER_SECONDS = 60;
const VIDEO = 'dQw4w9WgXcQ';

const FAST = {
  // Afford both 270 and 570 ms so this case exercises the normal quiet wait,
  // rather than a buffer clamp that independently explains the timing error.
  RELAY_LIVE_PREBUFFER_MS: '1000',
  // Turning the audible boot probe off leaves the Robot route itself intact, so
  // this room goes straight to content authority. That is also the behavioural
  // half of docs/ARCHITECTURE_BOUNDARIES.md section 7: a strategy flag may not
  // decide whether the room is on a Robot route.
  RELAY_CALIBRATION_PROBE: '0',
  RELAY_AUTO_CALIBRATE: '1',
  RELAY_AUTO_CALIBRATION_RETRY_MS: '100',
  RELAY_CALIBRATION_AGREEMENT: '1',
  RELAY_CALIBRATION_TIMEOUT_MS: '30000',
  // Let the smoothing median follow a sustained drift inside the test rather
  // than over the production two-second window.
  RELAY_ROBOT_OFFSET_WINDOW_MS: '300',
  // Deliberately not the default: the Take policy must take its tolerance from
  // the mixer's own re-apply threshold, which deployments tune. The Pi runs 150.
  RELAY_CALIBRATION_DELTA_REAPPLY_MS: '150',
};

const playing = {
  type: 'youtube-telemetry',
  videoId: VIDEO,
  state: 1,
  currentTime: 42,
  duration: 200,
  playbackRate: 1,
};

type Room = {
  backing: RelayClient;
  singer: RelayClient;
  robot: RelayClient;
  monitor: RelayClient;
  close: () => void;
};

/**
 * The real product path: a participant owns playback, drives the Song through
 * room-song commands, and only then publishes microphone audio. Telemetry from
 * a participant that skipped the command handshake is refused, so a shortcut
 * here would silently test a room that never reaches content authority.
 */
async function robotRoom(server: RelayServer): Promise<Room> {
  const backing = await RelayClient.connectBacking(server, { robot: true });

  const singer = await RelayClient.connectAs(server, 'singer-1', 'Singer');

  const robot = await RelayClient.connectInfrastructure(server);
  robot.send({ type: 'robot-source-hello' });

  const monitor = await RelayClient.connectMonitor(server);

  await registerPlayback(singer, 'singer-playback');

  singer.send({
    type: 'room-song-command',
    commandId: 'load-singer-take',
    expectedRevision: 0,
    action: 'load',
    videoId: VIDEO,
    positionSeconds: playing.currentTime,
  });
  await singer.waitFor((m) => m.type === 'room-song-command-apply' && m.commandId === 'load-singer-take');
  singer.send({ ...playing, state: 5 });
  await singer.waitFor((m) => m.type === 'room-song-command-complete' && m.commandId === 'load-singer-take');

  singer.send({
    type: 'room-song-command',
    commandId: 'play-singer-take',
    expectedRevision: 1,
    action: 'play',
  });
  await singer.waitFor((m) => m.type === 'room-song-command-apply' && m.commandId === 'play-singer-take');
  singer.send(playing);
  await singer.waitFor((m) => m.type === 'room-song-command-complete' && m.commandId === 'play-singer-take');

  singer.send({ type: 'register', role: 'publisher', sampleRate: RATE });
  await singer.waitFor((m) => m.type === 'registered' && m.role === 'publisher');

  return {
    backing,
    singer,
    robot,
    monitor,
    close() {
      monitor.close();
      robot.close();
      singer.close();
      backing.close();
    },
  };
}

/**
 * Streams both captures, the Robot heartbeat and Source telemetry at roughly
 * real time.
 *
 * Bursting the measurement window and stopping leaves both streams outside the
 * liveness horizon and lets the room timeline age out; automatic content
 * calibration then correctly refuses to measure audio nobody is producing.
 *
 * Paced by the wall clock, not by timer ticks: a 20 ms interval fires every
 * ~31 ms on Windows, and one frame per tick streamed the room at two thirds of
 * real time until calibration reported the backing silent.
 */
function startRoomStream(room: Room, master: Float64Array, mic: Buffer) {
  const state = { deltaMs: INITIAL_DELTA_MS, cursor: 0, tick: 0 };
  const startedAt = Date.now();
  const timer = setInterval(() => {
    const dueSamples = Math.floor(((Date.now() - startedAt) * RATE) / 1_000);
    while (state.cursor + FRAME_SAMPLES <= dueSamples) {
      const start = state.cursor;
      const end = start + FRAME_SAMPLES;
      const advanceSamples = Math.round((RATE * (PATH_LAG_MS + state.deltaMs)) / 1_000);
      room.backing.sendPcm(toInt16(master.subarray(start + advanceSamples, end + advanceSamples), 0.9));
      room.singer.sendPcm(mic.subarray(start * 2, end * 2));
      state.cursor = end;

      state.tick += 1;
      if (state.tick % 5 === 0) {
        room.robot.send({ type: 'robot-player-offset', offsetMs: state.deltaMs });
      }
      if (state.tick % 25 === 0) {
        room.singer.send({
          ...playing,
          currentTime: playing.currentTime + (Date.now() - startedAt) / 1_000,
        });
      }
    }
  }, 20);
  return {
    driftTo(deltaMs: number) { state.deltaMs = deltaMs; },
    stop() { clearInterval(timer); },
  };
}

async function waitForContentAuthority(monitor: RelayClient, expectedMs: number, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  const from = monitor.messages.length;
  let last: Record<string, any> | undefined;
  while (Date.now() < deadline) {
    monitor.send({ type: 'timing-calibration-status-request' });
    await sleep(50);
    const statuses = monitor.messages
      .slice(from)
      .filter((message) => message.type === 'timing-calibration-status');
    last = statuses.at(-1) ?? last;
    const match = statuses.find((status) => status.calibrationKind === 'content'
      && status.timingMode === 'acoustic-calibration'
      && Math.abs(Number(status.activeMicLagMs) - expectedMs) <= 60
      && status.micReadHead?.renderedCalibration?.kind === 'content'
      && status.micReadHead?.settled?.authority?.kind === 'content');
    if (match) return match;
  }
  throw new Error(`Timed out waiting for content authority. Last=${JSON.stringify(last ?? null)}`);
}

async function verifyTakeTimingQuality(driftedDeltaMs: number, withinResidualRange: boolean) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-divergence-'));
  const server = await startRelay({ ...FAST, RELAY_TAKE_DIR: directory });
  const room = await robotRoom(server);
  let stream: { driftTo: (ms: number) => void; stop: () => void } | null = null;
  try {
    const advanceSamples = Math.round((RATE * (PATH_LAG_MS + driftedDeltaMs)) / 1_000);
    const totalSamples = RATE * MASTER_SECONDS;
    const master = pulseTrain(totalSamples + advanceSamples + RATE, RATE, 73);
    const mic = toInt16(master.subarray(0, totalSamples), 0.45, 0.004, 137);

    room.robot.send({ type: 'robot-player-offset', offsetMs: INITIAL_DELTA_MS });
    stream = startRoomStream(room, master, mic);

    const confirmed = await waitForContentAuthority(room.monitor, REFERENCE_LAG_MS, 45_000);
    const appliedAtStart = Number(confirmed.activeMicLagMs);

    room.singer.send({ type: 'start-take' });
    const accepted = await room.singer.waitFor((message) => (
      message.type === 'take-command-accepted' && message.command === 'start'
    ), 10_000);
    const takeId = String(accepted.takeId);

    // The shared live read head follows mapping changes through its normal
    // policy. The recording preserves any timing error heard along the way.
    stream.driftTo(driftedDeltaMs);
    await sleep(2_500);
    const statusFrom = room.monitor.messages.length;
    room.monitor.send({ type: 'timing-calibration-status-request' });
    const live = await waitForNewMessage(room.monitor, statusFrom, message => message.type === 'timing-calibration-status');

    room.singer.send({ type: 'stop-take', takeId });
    const ready = await room.singer.waitFor((message) => (
      message.type === 'take-status'
      && message.lifecycle === 'ready'
      && message.take?.takeId === takeId
    ), 15_000);

    const quality = ready.take.quality;
    const codes = quality.issues.map((issue: { code: string }) => issue.code);

    assert.equal(
      Number(quality.evidence.calibrationStaleMs),
      0,
      'a preserved mapping must not be reported as a stale calibration',
    );
    if (withinResidualRange) {
      assert.ok(
        quality.evidence.timingDivergedMs > 0,
        `expected recorded divergence, got ${JSON.stringify(quality.evidence)}`,
      );
      assert.equal(
        quality.evidence.timingDivergenceToleranceMs,
        150,
        'the Take policy must apply the mixer configured threshold, not a constant of its own',
      );
      assert.ok(
        quality.evidence.peakTimingDivergenceMs >= 150,
        `expected a peak past the mixer own re-apply threshold, got ${quality.evidence.peakTimingDivergenceMs}`,
      );
      assert.ok(
        codes.includes('timing-diverged'),
        `expected a timing-diverged issue, got ${codes.join(',')}`,
      );
      // The drift is charged at its real size rather than as a flag.
      assert.ok(quality.evidence.peakTimingDivergenceMs > 150, 'include any real frontier/quiet-wait error');
      assert.ok(Number(live.activeMicLagMs) > appliedAtStart, 'recording cannot freeze accepted live correction');

      // None of the signals a reader would expect to catch this actually fire:
      // the measurement stayed valid, the Robot kept reporting, and the mixer
      // never fell back. That is precisely why the divergence needs its own
      // evidence rather than being inferable from what was already recorded.
      assert.equal(Number(quality.evidence.robotDeltaMissingMs), 0);
    } else {
      assert.ok(quality.evidence.robotDeltaMissingMs > 0, 'convergence must lose residual authority');
      assert.ok(codes.includes('robot-delta-missing'));
      assert.equal(live.desiredCalibratedMicLagMs, null, 'unavailable live mapping has no measurable target');
      // Earlier frames may already have experienced a real divergence before
      // residual authority was withdrawn. Do not erase that recorded history.
    }
    assert.notEqual(quality.verdict, 'clean');
    if (withinResidualRange) assert.equal(Number(quality.evidence.networkEstimateMs), 0);
    // With missing mapping, the shared live mixer may legitimately revoke
    // acoustic authority and fall back during the same recording.
    assert.equal(quality.evidence.events['robot-source-replaced'], 0);
    assert.equal(quality.evidence.events['backing-capture-restarted'], 0);

    // Starting authority was measured before drift or convergence began.
    assert.ok(Number.isFinite(appliedAtStart));
  } finally {
    stream?.stop();
    room.close();
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
}

test('a Take records live timing divergence while its read head continues correcting',
  () => verifyTakeTimingQuality(DRIFTED_DELTA_MS, true));

test('a Take whose Robot leaves the residual range records missing authority instead of a false drift measurement',
  () => verifyTakeTimingQuality(550, false));
