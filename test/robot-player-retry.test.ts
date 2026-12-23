import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_RETRIES, RobotPlayerRetry } from '../public/robot-player-retry.js';

test('an HTML5 player error loads the song again once a second has passed', () => {
  const retry = new RobotPlayerRetry();
  assert.equal(retry.take(0), false);
  retry.noteError(5, 1_000);
  assert.equal(retry.failed, true);
  assert.equal(retry.take(1_999), false);
  assert.equal(retry.take(2_000), true);
  assert.equal(retry.take(2_001), false, 'one load per attempt');
  retry.noteState(-1, 2_100);
  assert.equal(retry.failed, true, 'unstarted is not an answer');
  retry.noteState(3, 2_500);
  assert.equal(retry.failed, false);
  assert.equal(retry.take(60_000), false);
});

test('a load that is never answered is tried again, less often, and not for ever', () => {
  const retry = new RobotPlayerRetry();
  retry.noteError(5, 0);
  const at: number[] = [];
  for (let now = 0; now <= 20 * 60_000; now += 250) if (retry.take(now)) at.push(now);
  assert.deepEqual(at.slice(0, 5), [1_000, 9_000, 24_000, 54_000, 84_000]);
  assert.equal(at.length, MAX_RETRIES);
});

test('only a song that really played again starts the attempts over', () => {
  const retry = new RobotPlayerRetry();
  retry.noteError(5, 0);
  assert.equal(retry.take(1_000), true);
  retry.noteState(1, 1_500);
  retry.noteError(5, 3_000);
  assert.equal(retry.take(4_000), false, 'it broke again at once: wait longer');
  assert.equal(retry.take(11_000), true);

  retry.noteState(1, 12_000);
  retry.noteState(1, 15_000);
  retry.noteError(5, 37_000);
  assert.equal(retry.take(38_000), true, 'it played 25 s: a new failure');
});

test('a video that cannot be played is not loaded again, and a new song starts clean', () => {
  const retry = new RobotPlayerRetry();
  for (const code of [2, 100, 101, 150]) {
    retry.noteError(code, 0);
    assert.equal(retry.failed, false, `code ${code}`);
    assert.equal(retry.take(60_000), false, `code ${code}`);
  }
  retry.noteError(5, 0);
  retry.reset();
  assert.equal(retry.take(60_000), false);
});
