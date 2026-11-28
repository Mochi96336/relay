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
  compressor.setAllowed(true);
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

test('until a voice is shown clean it is exactly unity, still learning; then it fades in', () => {
  const compressor = new VoiceCompressor(RATE);
  const input = phrases(20);
  for (const x of input) assert.equal(compressor.gainFor(x), 1);
  assert.notEqual(compressor.status().singingDbfs, null, 'it learned the voice meanwhile');
  compressor.setAllowed(true);
  for (let i = 0; i < RATE; i += 1) compressor.gainFor(input[i]);
  assert.ok(Math.abs(compressor.status().amount - 0.5) < 0.01, 'half way after 1 s of a 2 s fade');
  for (let i = 0; i < 2 * RATE; i += 1) compressor.gainFor(input[i]);
  assert.equal(compressor.status().amount, 1);
  compressor.setAllowed(false);
  for (let i = 0; i < 2 * RATE; i += 1) compressor.gainFor(input[i]);
  assert.equal(compressor.gainFor(0.5), 1, 'back to unity once the song is heard in the voice');
});

test('off, it is exactly unity; a new capture learns its voice again', () => {
  const compressor = new VoiceCompressor(RATE);
  compressor.setAllowed(true);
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
