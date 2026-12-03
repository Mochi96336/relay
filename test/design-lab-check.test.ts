import assert from 'node:assert/strict';
import test from 'node:test';

import {
  composite, contrastMinimum, contrastRatio, isCapsule, parseColor,
} from '../public/design-lab/lab-check.js';

test('check mode reads the colours the browser computes', () => {
  assert.deepEqual(parseColor('rgb(240, 237, 229)'), { r: 240, g: 237, b: 229, a: 1 });
  assert.deepEqual(parseColor('rgba(20, 21, 24, 0.98)'), { r: 20, g: 21, b: 24, a: 0.98 });
  assert.deepEqual(parseColor(' #f0ede5'), { r: 240, g: 237, b: 229, a: 1 });
  assert.equal(parseColor('color(srgb 1 1 1)'), null, 'unknown forms are skipped, not guessed');
});

test('contrast is measured against what is behind the text, at WCAG AA', () => {
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const black = { r: 0, g: 0, b: 0, a: 1 };
  assert.equal(contrastRatio(white, black), 21);
  assert.deepEqual(composite({ ...white, a: 0.5 }, black), { r: 127.5, g: 127.5, b: 127.5, a: 1 });
  assert.equal(contrastMinimum(13, 400), 4.5);
  assert.equal(contrastMinimum(19, 700), 3, 'bold large text');
  assert.equal(contrastMinimum(24, 400), 3);
});

test('a capsule is a shaped control rounded all the way; text actions and avatars are not', () => {
  assert.ok(isCapsule({ width: 89, height: 32, radius: 999, shaped: true }), '+ Second Mic');
  assert.ok(isCapsule({ width: 50, height: 50, radius: 999, shaped: true, text: true }), 'a word in a circle');
  assert.ok(!isCapsule({ width: 124, height: 44, radius: 10, shaped: true }), 'Take Mic: control corner');
  assert.ok(!isCapsule({ width: 89, height: 44, radius: 999, shaped: false }), 'text action, no fill or border');
  assert.ok(!isCapsule({ width: 26, height: 26, radius: 999, shaped: true }), 'avatar');
});
