import assert from 'node:assert/strict';
import test from 'node:test';

import { FRAME, lateMicRoom, RATE, repaired, type Stall } from './support/late-mic-room.js';

const SECONDS = 9;
const LIVE = {
  voiceCompressor: true,
  voiceReverb: true,
  mixOutputLoudness: { targetLufs: -18, maxBoostDb: 6, maxCutDb: 6, rateDbPerSecond: 1 },
};

/** A sung line: harmonics, a slow swell and vibrato, never the same for two periods. */
function sung(seconds = SECONDS, dbfs = -14) {
  const out = new Int16Array(seconds * RATE);
  let phase = 0;
  for (let i = 0; i < out.length; i += 1) {
    const t = i / RATE;
    phase += (2 * Math.PI * (220 + 6 * Math.sin(2 * Math.PI * 5 * t))) / RATE;
    const level = 10 ** (dbfs / 20) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 0.7 * t));
    out[i] = Math.round(32767 * level * (0.7 * Math.sin(phase) + 0.3 * Math.sin(2 * phase + 1)));
  }
  return out;
}

function song(seconds = SECONDS + 1, dbfs = -20) {
  const out = new Int16Array(seconds * RATE);
  for (let i = 0; i < out.length; i += 1) out[i] = Math.round(32767 * 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * 997 * i) / RATE));
  return out;
}

const at = (ms: number) => Math.round((ms * RATE) / 1000);
/** RMS of the difference against RMS of the reference, dB. */
function errorDb(got: Int16Array, want: Int16Array, fromMs: number, toMs: number) {
  let error = 0;
  let power = 0;
  for (let i = at(fromMs); i < at(toMs); i += 1) {
    error += (got[i] - want[i]) ** 2;
    power += want[i] ** 2;
  }
  return 10 * Math.log10(error / power);
}
function maxStep(pcm: Int16Array, fromMs: number, toMs: number) {
  let step = 0;
  for (let i = at(fromMs) + 1; i < at(toMs); i += 1) step = Math.max(step, Math.abs(pcm[i] - pcm[i - 1]));
  return step;
}
const zeroMs = (pcm: Int16Array, fromMs: number, toMs: number) => {
  let zeros = 0;
  for (let i = at(fromMs); i < at(toMs); i += 1) if (pcm[i] === 0) zeros += 1;
  return (zeros * 1000) / RATE;
};

const voice = sung();
const backing = song();

for (const [name, options] of [['plain', {}], ['with every live stage', LIVE]] as const) {
  test(`a stall whose audio all came late is recorded as if it had not happened (${name})`, async () => {
    const whole = lateMicRoom({ voice, song: backing, options });
    const stalls: Stall[] = [{ atMs: 4_000, forMs: 2_000 }];
    const room = lateMicRoom({ voice, song: backing, options, stalls });
    assert.ok(room.starvedSamples > at(1_000), 'the room really missed it');
    assert.equal(room.runs.length, 1);
    const { mix, voice: stem, repairs } = await repaired(room);
    assert.equal(repairs[0].missingSamples, repairs[0].repairedSamples);
    assert.equal(zeroMs(room.voice, 4_100, 5_300) > 1_100, true);

    // The hole in the mix is where the Mic was read 600 ms behind live.
    const before = errorDb(room.voice, whole.voice, 4_000, 5_420);
    const after = errorDb(stem, whole.voice, 4_000, 5_420);
    assert.ok(before > -3, `fixture: ${before} dB`);
    assert.ok(after < -50, `the voice stem is the unstalled one (${after} dB)`);
    // The unstalled room's output gain kept moving through the stall; within a dB.
    const mixAfter = errorDb(mix, whole.mix, 4_000, 5_420);
    assert.ok(mixAfter < -20, `and so is the mix (${mixAfter} dB)`);
    const allowed = maxStep(whole.mix, 3_000, 7_000) * 1.1;
    assert.ok(maxStep(mix, 3_000, 7_000) <= allowed, 'without a click at either end');
  });
}

test('the room hears the same with and without the recorder', () => {
  const stalls: Stall[] = [{ atMs: 3_000, forMs: 1_500 }, { atMs: 6_000, forMs: 900 }];
  const watched = lateMicRoom({ voice, song: backing, options: LIVE, stalls });
  const plain = lateMicRoom({ voice, song: backing, options: { ...LIVE, onLateVoice: undefined }, stalls });
  assert.deepEqual(watched.mix, plain.mix);
  assert.deepEqual(watched.voice, plain.voice);
});

test('nothing late, nothing kept', () => {
  assert.equal(lateMicRoom({ voice, song: backing, options: LIVE }).runs.length, 0);
});

test('audio the phone gave up on stays silent, and what followed it is put back', async () => {
  const stalls: Stall[] = [{ atMs: 4_000, forMs: 2_000, lostMs: 700 }];
  const whole = lateMicRoom({ voice, song: backing });
  const room = lateMicRoom({ voice, song: backing, stalls });
  const { voice: stem, mix, repairs } = await repaired(room);
  const missingMs = (repairs[0].missingSamples * 1000) / RATE;
  const repairedMs = (repairs[0].repairedSamples * 1000) / RATE;
  assert.ok(Math.abs(missingMs - repairedMs - 700) <= 25, `${missingMs} missing, ${repairedMs} repaired`);
  assert.ok(zeroMs(stem, 4_010, 4_690) > 670);
  assert.ok(errorDb(stem, whole.voice, 4_730, 5_420) < -40);
  assert.ok(maxStep(mix, 3_000, 7_000) <= maxStep(whole.mix, 3_000, 7_000) * 1.1, 'its edges are ramped');
});

test('audio that never came leaves the recording as the room heard it', async () => {
  const room = lateMicRoom({ voice, song: backing, options: LIVE, stalls: [{ atMs: 4_000, forMs: 1_500, lostMs: 1_500 }] });
  const { mix, voice: stem, repairs } = await repaired(room);
  assert.ok(repairs.every(({ audio, repairedSamples }) => audio === null && repairedSamples === 0));
  assert.deepEqual(mix, room.mix);
  assert.deepEqual(stem, room.voice);
});

test('late audio is taken even when it is older than the timeline keeps', async () => {
  const whole = lateMicRoom({ voice, song: backing });
  const room = lateMicRoom({ voice, song: backing, options: { retentionMs: 700 }, stalls: [{ atMs: 2_000, forMs: 4_300 }] });
  const { voice: stem, repairs } = await repaired(room);
  assert.equal(repairs[0].repairedSamples, repairs[0].missingSamples);
  assert.ok(errorDb(stem, whole.voice, 2_000, 5_700) < -40);
});

test('a timeline fold during the hole moves the run with it', async () => {
  const whole = lateMicRoom({ voice, song: backing });
  let folded = false;
  const room = lateMicRoom({
    voice, song: backing, stalls: [{ atMs: 4_000, forMs: 2_000 }],
    onTick(session, nowMs) {
      if (nowMs < 5_000 || folded) return;
      folded = true;
      // The timeline and its read head move together, as a fold moves them.
      (session as unknown as { micTrack: { rebaseCaptureTimeline(shift: number): void } })
        .micTrack.rebaseCaptureTimeline(4_800);
      session.lateVoice!.rebase(4_800);
    },
  });
  const { voice: stem, repairs } = await repaired(room);
  assert.ok(repairs[0].repairedSamples > at(900));
  assert.ok(errorDb(stem, whole.voice, 4_010, 4_900) < -40);
});

test('voice the read head went back for and played late is not recorded twice', async () => {
  const room = lateMicRoom({ voice, song: backing, stalls: [{ atMs: 4_000, forMs: 1_500 }] });
  const run = room.runs[0];
  // As if, soon after, the read head had returned to the middle of the hole.
  const middle = run.data.position[Math.floor(run.missingSamples / 2)];
  run.heardAgainFrom = middle;
  const [repair] = (await repaired(room)).repairs;
  assert.ok(Math.abs(repair.repairedSamples - run.missingSamples / 2) <= FRAME);
  assert.equal(repair.repairedSamples + repair.heardLateSamples, repair.missingSamples);
});

test('a phone gone for good keeps a bounded run', () => {
  const room = lateMicRoom({ voice: sung(12), song: song(13), stalls: [{ atMs: 1_000, forMs: 60_000 }] });
  assert.equal(room.runs.length, 1);
  assert.ok(room.runs[0].length <= 8 * RATE);
});
