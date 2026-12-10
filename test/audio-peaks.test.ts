import assert from 'node:assert/strict';
import test from 'node:test';

import { WAVE_LINE, binPeaks, peakLevel, wavePath } from '../public/audio-peaks.js';

test('peaks are the loudest sample of each slice over every channel', () => {
  const left = Float32Array.from([0, 0.1, -0.5, 0.2, 0, 0, 0, 0]);
  const right = Float32Array.from([0, 0, 0, 0, 0, -0.9, 0, 0.3]);
  assert.deepEqual(binPeaks([left, right], 2).map((peak) => Number(peak.toFixed(3))), [0.5, 0.9]);
  assert.deepEqual(binPeaks([new Float32Array(0)], 3), [0, 0, 0]);
});

test('bar heights follow a 42 dB scale, so a quiet voice still has a shape', () => {
  assert.equal(peakLevel(0), 0);
  assert.equal(peakLevel(1), 1);
  assert.equal(Number(peakLevel(10 ** (-21 / 20)).toFixed(3)), 0.5);
  assert.equal(peakLevel(10 ** (-60 / 20)), 0);
});

test('the waveform draws one bar per slot from any number of peaks, and a line without them', () => {
  assert.equal(wavePath(null, 80), WAVE_LINE);
  assert.equal(wavePath([], 80), WAVE_LINE);
  const path = wavePath(new Array(240).fill(0.5), 60);
  assert.equal(path.match(/M/g)?.length, 60);
  // Silence still draws a dot on the middle line.
  assert.match(wavePath([0, 0], 2), /^M80\.0 19\.3V20\.8/);
  // Each bar takes the loudest of the peaks it covers.
  const [quiet, loud] = wavePath([0.01, 0.01, 1, 0.01], 2).split('M').filter(Boolean);
  assert.ok(Number(loud.split(' ')[1].split('V')[0]) < Number(quiet.split(' ')[1].split('V')[0]));
});
