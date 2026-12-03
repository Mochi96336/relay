import assert from 'node:assert/strict';
import test from 'node:test';

import { DuetBalanceMonitor } from '../src/duet-balance.js';

test('judged on 10 seconds both sing, raised 8 dB apart, held between, cleared within 5', () => {
  const m = new DuetBalanceMonitor();
  for (let i = 0; i < 9; i += 1) assert.equal(m.observeWindow(-20, -29), false);
  assert.equal(m.verdict, null, 'not before 10 counted windows');
  assert.equal(m.observeWindow(-20, -29), true);
  assert.equal(m.verdict, 'secondary-quieter');
  assert.equal(m.status().differenceDb, 9);

  // Resting windows say nothing either way.
  for (let i = 0; i < 20; i += 1) m.observeWindow(-20, -70);
  for (let i = 0; i < 20; i += 1) m.observeWindow(-70, -20);
  assert.equal(m.verdict, 'secondary-quieter');

  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -26.5);
  assert.equal(m.verdict, 'secondary-quieter', '6.5 dB apart holds it');
  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -24);
  assert.equal(m.verdict, null, '4 dB apart clears it');
  for (let i = 0; i < 10; i += 1) m.observeWindow(-30, -20);
  assert.equal(m.verdict, 'secondary-louder');
});

test('a single phrase one singer leads does not move the median', () => {
  const m = new DuetBalanceMonitor();
  for (let i = 0; i < 7; i += 1) m.observeWindow(-20, -22);
  for (let i = 0; i < 3; i += 1) m.observeWindow(-20, -40);
  assert.equal(m.verdict, null);
  m.reset();
  assert.equal(m.status().windows, 0);
});
