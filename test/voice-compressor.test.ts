import assert from 'node:assert/strict';
import test from 'node:test';

import { VOICE_COMPRESSOR_MAX_REDUCTION_DB, VoiceCompressor, compressorReductionDb } from '../src/voice-compressor.js';

const RATE = 48_000;

test('3:1 over the threshold, a soft knee around it, and a cap', () => {
  assert.equal(compressorReductionDb(-3), 0);
  assert.equal(compressorReductionDb(-10), 0);
  assert.ok(compressorReductionDb(0) > 0 && compressorReductionDb(0) < 1, 'inside the knee');
  assert.ok(Math.abs(compressorReductionDb(6) - 4) < 1e-9, '6 dB over keeps 2');
  assert.equal(compressorReductionDb(30), VOICE_COMPRESSOR_MAX_REDUCTION_DB);
  let last = 0;
  for (let over = -4; over <= 20; over += 0.25) {
    const reduction = compressorReductionDb(over);
    assert.ok(reduction >= last, 'never less reduction for a louder voice');
    assert.ok(over - reduction >= -4 - 1e-9 || reduction === 0, 'never a quieter output for a louder voice');
    last = reduction;
  }
});

/** Phrases of a 220 Hz tone, loud and soft in turn, with near-silence between. */
function phrases(seconds: number) {
  const out = new Float64Array(seconds * RATE);
  for (let i = 0; i < out.length; i += 1) {
    const t = i / RATE;
    const phrase = Math.floor(t / 1.5);
    const inPhrase = t % 1.5 < 1.2;
    const level = inPhrase ? (phrase % 2 === 0 ? -12 : -24) : -75;
    out[i] = 10 ** (level / 20) * Math.SQRT2 * Math.sin(2 * Math.PI * 220 * t);
  }
  return out;
}

function phraseLevels(signal: Float64Array, from: number) {
  const levels = { loud: [] as number[], soft: [] as number[], gap: [] as number[] };
  for (let start = Math.ceil(from / 1.5) * 1.5; start + 1.5 <= signal.length / RATE; start += 1.5) {
    const energy = (a: number, b: number) => {
      let sum = 0;
      for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i += 1) sum += signal[i] ** 2;
      return 10 * Math.log10(sum / ((b - a) * RATE));
    };
    const key = Math.floor(start / 1.5) % 2 === 0 ? 'loud' : 'soft';
    levels[key].push(energy(start + 0.3, start + 1.1));
    levels.gap.push(energy(start + 1.3, start + 1.45));
  }
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  return { loud: mean(levels.loud), soft: mean(levels.soft), gap: mean(levels.gap) };
}

test('loud and soft phrases come closer while the voice keeps its loudness and its gaps stay quiet', () => {
  const input = phrases(60);
  const compressor = new VoiceCompressor(RATE);
  const output = input.map((x) => x * compressor.gainFor(x));
  const before = phraseLevels(input, 20);
  const after = phraseLevels(output, 20);
  const spreadBefore = before.loud - before.soft;
  const spreadAfter = after.loud - after.soft;
  assert.ok(Math.abs(spreadBefore - 12) < 0.1);
  assert.ok(spreadAfter < 8.5, `12 dB of phrase dynamics narrowed (${spreadAfter.toFixed(1)})`);
  assert.ok(after.soft > before.soft + 1.5, `soft lines come up (${(after.soft - before.soft).toFixed(1)})`);
  assert.ok(after.loud < before.loud, 'loud lines come down');
  const loudness = (l: typeof before) => 10 * Math.log10((10 ** (l.loud / 10) + 10 ** (l.soft / 10)) / 2);
  assert.ok(Math.abs(loudness(after) - loudness(before)) < 1, `loudness kept (${(loudness(after) - loudness(before)).toFixed(2)})`);
  const silence = (signal: Float64Array) => {
    let sum = 0;
    for (let i = signal.length - RATE; i < signal.length; i += 1) sum += signal[i] ** 2;
    return 10 * Math.log10(sum / RATE);
  };
  const tail = new Float64Array(3 * RATE).map((_, i) => 10 ** (-75 / 20) * Math.SQRT2 * Math.sin((2 * Math.PI * 220 * i) / RATE));
  const quiet = tail.map((x) => x * compressor.gainFor(x));
  assert.ok(Math.abs(silence(quiet) - silence(tail)) < 0.5, `a silence after singing is not lifted (${(silence(quiet) - silence(tail)).toFixed(2)})`);
  assert.ok(compressor.status().singingDbfs! > -16, 'the singing level is the singing, not the gaps');
});

test('it compresses from the first lines, without waiting to be let in', () => {
  const compressor = new VoiceCompressor(RATE);
  const input = phrases(6);
  let moved = 0;
  for (const x of input) if (Math.abs(20 * Math.log10(compressor.gainFor(x))) > 1) moved += 1;
  assert.ok(moved > RATE, `the gain moved within 6 s (${(moved / RATE).toFixed(1)} s of it over 1 dB)`);
});

test('off, it is exactly unity; a new capture learns its voice again', () => {
  const compressor = new VoiceCompressor(RATE);
  for (const x of phrases(10)) compressor.gainFor(x);
  assert.notEqual(compressor.status().singingDbfs, null);
  compressor.setEnabled(false);
  assert.equal(compressor.gainFor(0.5), 1);
  assert.equal(compressor.status().singingDbfs, null, 'forgotten when switched off');
  compressor.setEnabled(true);
  assert.equal(compressor.gainFor(0.01), 1, 'nothing to compress against before it has heard singing');
  for (const x of phrases(10)) compressor.gainFor(x);
  compressor.reset();
  assert.equal(compressor.status().singingDbfs, null);
});

test('a voice too hot for its limiter is brought down to the ceiling, whatever the Mic gain', () => {
  const levelAfter = (gainDb: number) => {
    const compressor = new VoiceCompressor(RATE);
    const input = phrases(45).map((x) => x * 10 ** (gainDb / 20));
    return { ...phraseLevels(input.map((x) => x * compressor.gainFor(x)), 20), trimDb: compressor.trimDb };
  };
  const right = levelAfter(0);
  assert.equal(right.trimDb, 0, 'a voice under the ceiling is left alone');
  const hot = levelAfter(12), hotter = levelAfter(24);
  assert.ok(hot.trimDb > 0);
  assert.ok(Math.abs(hotter.trimDb - hot.trimDb - 12) < 0.1, 'every dB past the ceiling comes off');
  assert.ok(Math.abs(hotter.loud - hot.loud) < 0.1, 'the voice reaches the limiter at one level');
  assert.ok(Math.abs(hotter.gap - hot.gap) < 0.1, 'and the noise between its lines is no higher');
  assert.ok(hot.loud > right.loud, 'still louder than the voice under the ceiling');
});

test('a Mic gain moved mid-song moves the trim with it at once', () => {
  const compressor = new VoiceCompressor(RATE);
  for (const x of phrases(45)) compressor.gainFor(x * 10 ** (20 / 20));
  const before = compressor.trimDb;
  assert.ok(before > 10);
  compressor.micGainChanged(-5);
  assert.ok(Math.abs(compressor.trimDb - (before - 5)) < 1e-9, String(compressor.trimDb));
  compressor.micGainChanged(-30);
  assert.equal(compressor.trimDb, 0, 'turned down under the ceiling, nothing is taken off');
});
