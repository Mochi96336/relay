import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { RelayClient, sleep, startRelay } from './helpers/harness.js';
import { loadRoomSong, registerPlayback } from './support/client-commands.js';

const RATE = 48_000;
const FRAME_SAMPLES = 960;
const STALL_MS = 900;

/** A tone well off zero everywhere, so a zero in the stem is a hole. */
function tone(frame: number, hz: number) {
  const pcm = Buffer.alloc(FRAME_SAMPLES * 2);
  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    pcm.writeInt16LE(Math.round(6_000 + 4_000 * Math.sin((2 * Math.PI * hz * (frame * FRAME_SAMPLES + i)) / RATE)), i * 2);
  }
  return pcm;
}

function longestSilenceMs(wav: Buffer) {
  let run = 0;
  let longest = 0;
  for (let offset = 44; offset < wav.length; offset += 2) {
    run = Math.abs(wav.readInt16LE(offset)) <= 1 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return (longest * 1000) / RATE;
}

/** Records a Take whose Mic stalls once, its audio arriving afterwards; the longest hole in its voice stem. */
async function stalledTake(env: Record<string, string>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-late-voice-'));
  const server = await startRelay({
    RELAY_AUTO_CALIBRATE: '0', RELAY_CALIBRATION_PROBE: '0', RELAY_LIVE_PREBUFFER_MS: '100',
    RELAY_TAKE_DIR: directory, RELAY_TAKE_MIN_FREE_GIB: '0', RELAY_TAKE_STEM_MIN_FREE_GIB: '0', RELAY_MIC_LOW_CUT_HZ: '0', ...env,
  });
  try {
    const control = await RelayClient.connectAs(server, 'participant-a', 'A');
    await registerPlayback(control, 'late-voice');
    await loadRoomSong(control, { positionSeconds: 0, commandId: 'load-late-voice' });
    control.send({ type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: 1 });
    await control.waitFor((message) => message.type === 'registered' && message.role === 'publisher');
    const backing = await RelayClient.connectInfrastructure(server, '');
    backing.send({ type: 'register', role: 'backing', sampleRate: RATE });
    await backing.waitFor((message) => message.type === 'registered' && message.role === 'backing');

    const startedAt = performance.now();
    let song = 0;
    let voice = 0;
    let stalled = false;
    /** Both sources in real time; a stalled Mic holds its packets back. */
    const sing = async (ms: number) => {
      const until = performance.now() + ms;
      while (performance.now() < until) {
        const due = Math.floor((performance.now() - startedAt) / 20);
        for (; song < due; song += 1) backing.sendPcm(tone(song, 997));
        if (!stalled) for (; voice < due; voice += 1) control.sendPcm(tone(voice, 440));
        await sleep(10);
      }
    };
    await sing(500);
    control.send({ type: 'start-take' });
    const { takeId } = await control.waitFor((message) => message.type === 'take-command-accepted' && message.command === 'start');
    await sing(600);
    stalled = true;
    await sing(STALL_MS);
    stalled = false;
    await sing(500);
    control.send({ type: 'stop-take', takeId });
    const stopping = sing(400);
    const status = await control.waitFor((message) => (
      message.type === 'take-status'
      && message.history.some((entry: { takeId: string; tracks: unknown }) => entry.takeId === takeId && entry.tracks)
    ));
    await stopping;
    const entry = status.history.find((item: { takeId: string }) => item.takeId === takeId);
    const fetched = async (url: string) => Buffer.from(await (await fetch(server.httpUrl(url))).arrayBuffer());
    const stem = await fetched(entry.tracks.voice);
    const take = await fetched(entry.artifact.url);
    backing.close();
    control.close();
    return { holeMs: longestSilenceMs(stem), sameLength: stem.length === take.length };
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
}

test('a Take gets back the voice that reached Relay after the room had passed it', async () => {
  const [on, off] = await Promise.all([stalledTake({}), stalledTake({ RELAY_TAKE_LATE_VOICE: '0' })]);
  assert.ok(off.holeMs > STALL_MS / 2, `turned off, the hole is recorded (${off.holeMs} ms)`);
  assert.ok(on.holeMs < 60, `the late voice fills it (${on.holeMs} ms left)`);
  assert.ok(on.sameLength && off.sameLength);
});
