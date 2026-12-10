import assert from 'node:assert/strict';
import test from 'node:test';

import { SHAPE_FLOOR_DB, WAVE_LINE, binLoudness, shapeLevels, wavePath } from '../public/audio-shape.js';

test('a slice\'s loudness is its RMS in dBFS over every channel, silence on the floor', () => {
  const left = Float32Array.from([0.5, -0.5, 0.5, -0.5, 0, 0, 0, 0]);
  const right = Float32Array.from([0.5, -0.5, 0.5, -0.5, 0, 0, 0, 0]);
  const [loud, silent] = binLoudness([left, right], 2);
  assert.equal(Number(loud.toFixed(1)), -6);
  assert.equal(silent, SHAPE_FLOOR_DB);
  assert.deepEqual(binLoudness([new Float32Array(0)], 3), [SHAPE_FLOOR_DB, SHAPE_FLOOR_DB, SHAPE_FLOOR_DB]);
});

test('bar heights follow the recording\'s own range, not a fixed scale', () => {
  // A song that only moves between -18 and -10 dBFS still spans the bars.
  const song = Array.from({ length: 100 }, (_, i) => -18 + (8 * i) / 99);
  const levels = shapeLevels(song);
  assert.ok(levels[0] <= 0.16, `quiet end ${levels[0]}`);
  assert.equal(levels[99], 1);
  // The same shape louder or quieter draws the same bars.
  assert.deepEqual(shapeLevels(song.map((db) => db - 12)).map((v) => v.toFixed(3)), levels.map((v) => v.toFixed(3)));
  // A true gap far below the quiet end shrinks toward a dot but never vanishes.
  const withGap = shapeLevels([...song, SHAPE_FLOOR_DB, SHAPE_FLOOR_DB]);
  assert.equal(withGap.at(-1), 0.06);
  // A flat recording is not blown up: 6 dB is the least range drawn.
  const flat = shapeLevels(Array.from({ length: 50 }, (_, i) => -12 + (i % 2) * 0.5));
  assert.ok(Math.max(...flat) - Math.min(...flat) < 0.1);
  assert.deepEqual(shapeLevels(null), []);
});

test('the waveform draws one bar per slot, each the mean of its levels, and a line without them', () => {
  assert.equal(wavePath(null, 80), WAVE_LINE);
  assert.equal(wavePath([], 80), WAVE_LINE);
  assert.equal(wavePath(new Array(240).fill(0.5), 60).match(/M/g)?.length, 60);
  // Silence still draws a dot on the middle line.
  assert.match(wavePath([0, 0], 2), /^M80\.0 19\.3V20\.8/);
  // A mean, not the loudest: one loud slice among quiet ones stays short.
  const [mixed, loud] = wavePath([0.1, 0.1, 0.1, 1, 1, 1, 1, 1], 2).split('M').filter(Boolean);
  const top = (bar: string) => Number(bar.split(' ')[1].split('V')[0]);
  assert.ok(top(mixed) > top(loud));
  assert.equal(top(mixed), Number((20 - 0.325 * 18).toFixed(1)));
});
