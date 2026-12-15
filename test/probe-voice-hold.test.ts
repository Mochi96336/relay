import assert from 'node:assert/strict';
import test from 'node:test';

import { PROBE_VOICE_HOLD_MS, ProbeVoiceHold, inPause, rmsDbfs } from '../src/probe-voice-hold.js';
import { RelayClient, sleep, startRelay } from './helpers/harness.js';
import { playRoomSong, registerPlayback } from './support/client-commands.js';

const RATE = 48_000;
/** 400 ms of a steady tone at `dbfs` RMS. */
const at = (dbfs: number) => Int16Array.from({ length: 19_200 }, (_, i) => (
  Math.round(Math.SQRT2 * 32_768 * 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * 220 * i) / RATE))));
/** 4 s of Mic audio, oldest first, one level per 400 ms. */
const heard = (...levels: number[]) => {
  const all = new Int16Array(levels.length * 19_200);
  levels.forEach((dbfs, index) => all.set(at(dbfs), index * 19_200));
  return all;
};
const voice = () => at(-30);
const pause = () => at(-65);

test('a probe goes out in a pause and waits for one while the singer speaks', () => {
  assert.ok(Math.abs(rmsDbfs(voice()) + 30) < 0.1);
  assert.equal(rmsDbfs(new Int16Array(10)), -Infinity);
  const hold = new ProbeVoiceHold();
  assert.equal(hold.holds(pause, 0), false);
  hold.reset();
  assert.equal(hold.holds(voice, 1_000), true);
  assert.equal(hold.holds(voice, 3_000), true);
  assert.equal(hold.holds(pause, 3_250), false);
  assert.equal(hold.waitedMs(3_250), 2_250);
});

test('a Mic with a high noise floor still has pauses, and speech over it is none', () => {
  const floor = -50;
  assert.equal(inPause(heard(floor, floor, floor, floor, floor, floor, floor, floor, floor, floor)), true, 'steady noise is not a voice');
  assert.equal(inPause(heard(-25, -28, floor, -24, -30, -26, -25, -27, -29, floor)), true);
  assert.equal(inPause(heard(-25, floor, -28, -24, -30, -26, -25, -27, -29, -43)), false, 'the tail of a word');
  assert.equal(inPause(heard(-25, -25, -25, -25, -25, -25, -25, -25, -25, -25)), false, 'a held note is not a floor');
});

test('the wait is bounded, and each probe has its own', () => {
  const hold = new ProbeVoiceHold();
  hold.holds(voice, 0);
  assert.equal(hold.holds(voice, PROBE_VOICE_HOLD_MS - 1), true);
  assert.equal(hold.holds(voice, PROBE_VOICE_HOLD_MS), false, 'a noisy room has no pause to offer');
  hold.reset();
  assert.equal(hold.holds(voice, PROBE_VOICE_HOLD_MS), true);
  assert.equal(new ProbeVoiceHold(0).holds(voice, 0), false, 'the wait can be turned off');
});

const frame = (dbfs: number) => {
  const samples = at(dbfs).subarray(0, RATE / 50);
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
};

/** A Robot room whose singer's level the test changes while it streams. */
async function talkingRoom() {
  const server = await startRelay({
    RELAY_AUTO_CALIBRATE: '0',
    RELAY_CALIBRATION_PROBE: '1',
    RELAY_CALIBRATION_PROBE_VOICE_HOLD_MS: '6000',
  });
  const backing = await RelayClient.connectBacking(server, { robot: true });
  const singer = await RelayClient.connectAs(server, 'singer', 'Singer');
  singer.send({ type: 'register', role: 'publisher', sampleRate: RATE });
  await singer.waitForType('registered');
  const robot = await RelayClient.connectInfrastructure(server);
  robot.send({ type: 'robot-source-hello' });
  const state = { dbfs: -25 };
  const started = Date.now();
  let sent = 0;
  const audio = setInterval(() => {
    for (; sent < (Date.now() - started) / 20 + 25; sent += 1) {
      backing.sendPcm(frame(-30));
      singer.sendPcm(frame(state.dbfs));
    }
  }, 20);
  return {
    server, singer, state,
    probes: () => singer.messages.filter((m) => m.type === 'play-calibration-probe' && m.target === 'mic').length,
    async close() {
      clearInterval(audio);
      for (const client of [backing, singer, robot]) client.close();
      await server.stop();
    },
  };
}

test('the server sends no chime into a voice, and sends it once the singer pauses', async () => {
  const room = await talkingRoom();
  try {
    await sleep(2_500);
    assert.equal(room.probes(), 0);
    room.state.dbfs = -70;
    await room.singer.waitFor((m) => m.type === 'play-calibration-probe' && m.target === 'mic', 2_000);
  } finally {
    await room.close();
  }
});

test('a playing Song ends the wait: content calibration waits for the probe', async () => {
  const room = await talkingRoom();
  try {
    await sleep(1_000);
    assert.equal(room.probes(), 0);
    await registerPlayback(room.singer, 'talking-room');
    await playRoomSong(room.singer);
    await room.singer.waitFor((m) => m.type === 'play-calibration-probe' && m.target === 'mic', 2_000);
  } finally {
    await room.close();
  }
});
