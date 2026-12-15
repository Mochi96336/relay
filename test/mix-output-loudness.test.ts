import assert from 'node:assert/strict';
import test from 'node:test';

import { MixOutputLoudness } from '../src/mix-output-loudness.js';

const RATE = 48_000;
const peakOf = (values: number[]) => values.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0);
const BLOCK = RATE / 10;

function stage() {
  return new MixOutputLoudness(RATE, { targetLufs: -18, maxBoostDb: 10, maxCutDb: 6, rateDbPerSecond: 1 });
}

/** A 997 Hz mix at `amplitude`, with the voice reported at `voiceLufs` every 100 ms. */
function run(s: MixOutputLoudness, seconds: number, amplitude: number, voiceLufs: number, duck = 1, start = 0) {
  const out: number[] = [];
  for (let i = 0; i < seconds * RATE; i += 1) {
    if ((start + i) % BLOCK === 0) s.observeVoice(voiceLufs);
    out.push(s.process(amplitude * Math.sin((2 * Math.PI * 997 * (start + i)) / RATE), duck));
  }
  return out;
}

test('a quiet sung mix rises toward the target at its rate, no further than the boost, without passing the ceiling', () => {
  const s = stage();
  run(s, 1, 0.05, -55); // the voice's floor
  run(s, 4, 0.05, -25, 1, RATE);
  const early = s.status().gainDb;
  assert.ok(early > 0 && early <= 4.05, `no faster than 1 dB/s (${early} in 4 s)`);
  const out = run(s, 15, 0.05, -25, 1, 5 * RATE);
  // A 0.05 sine reads about -29.7 LUFS: 11.7 dB under the target, past the 10 dB bound.
  assert.equal(s.status().gainDb, 10);
  const peak = peakOf(out.slice(-RATE));
  assert.ok(Math.abs(peak - 0.05 * 10 ** 0.5) < 0.002, `+10 dB (${peak})`);

  const hot = stage();
  run(hot, 1, 0.05, -55);
  const loud = run(hot, 20, 0.5, -25, 1, RATE);
  assert.ok(peakOf(loud) <= 0.9, 'a loud mix is cut, and never past the limiter ceiling');
  assert.equal(hot.status().gainDb, -6);
});

test('it holds while nobody sings, and leaves with the duck when the singer does', () => {
  const s = stage();
  run(s, 1, 0.05, -55);
  run(s, 10, 0.05, -25, 1, RATE);
  const held = s.status().gainDb;
  assert.ok(held > 5);
  run(s, 5, 0.01, -55, 1, 11 * RATE); // an instrumental under a held Mic
  // At most one 100 ms block of the move in progress: the voice's and the mix's blocks need not line up.
  assert.ok(Math.abs(s.status().gainDb - held) <= 0.15, `not singing: no swell back into the song (${held} -> ${s.status().gainDb})`);
  run(s, 1, 0.05, -25, 0.5, 16 * RATE);
  assert.ok(Math.abs(s.status().gainDb - held / 2) < 0.6, 'scaled by the duck on its way out');
});

test('with no singer over the song, the output is the input three milliseconds late', () => {
  const s = stage();
  const input = Array.from({ length: RATE }, (_, i) => 0.7 * Math.sin((2 * Math.PI * 440 * i) / RATE));
  const output = input.map((x) => s.process(x, 0));
  const delay = s.latencySamples;
  assert.equal(delay, 144);
  for (let i = delay; i < input.length; i += 1) assert.equal(output[i], input[i - delay]);
});

test('a singer leaving takes the boost and the floor with them; the next starts from 0 dB', () => {
  const s = stage();
  run(s, 1, 0.05, -55);
  run(s, 15, 0.05, -25, 1, RATE);
  assert.equal(s.status().gainDb, 10);
  run(s, 1, 0.3, -70, 0, 16 * RATE); // the Mic is down: the song alone
  assert.equal(s.status().wantedDb, 0);
  const first = run(s, 0.1, 0.3, -20, 1, 17 * RATE);
  assert.ok(Math.abs(s.status().gainDb) <= 0.1, `the next singer's first 100 ms (${s.status().gainDb} dB)`);
  assert.ok(Math.abs(peakOf(first.slice(200)) - 0.3) < 0.01, 'their first line comes out as summed');
});

test('a restarted mix clock lets none of the old mix out of the delay', () => {
  const level = stage();
  for (let i = 0; i < RATE; i += 1) level.process(0.5 * Math.sin(i / 7), 1);
  level.reset();
  let leaked = 0;
  for (let i = 0; i < level.latencySamples * 2; i += 1) leaked = Math.max(leaked, Math.abs(level.process(0, 1)));
  assert.equal(leaked, 0);
  assert.equal(level.status().gainDb, 0);
});

test('a singer who never leaves a quiet moment keeps the level moving', () => {
  const s = stage();
  run(s, 1, 0.2, -45);
  for (let at = 1; at < 61; at += 4) {
    run(s, 3.5, 0.2, -17, 1, at * RATE);
    run(s, 0.5, 0.2, -23, 1, (at + 3.5) * RATE); // a breath over the singer's own speaker
  }
  const before = s.status().gainDb;
  run(s, 10, 0.1, -17, 1, 61 * RATE); // a quieter verse, 6 dB down
  assert.ok(s.status().gainDb - before > 5, `${before} -> ${s.status().gainDb}`);
});
