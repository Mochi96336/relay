import assert from 'node:assert/strict';
import test from 'node:test';

import { DuetBalanceGain, DuetBalanceMonitor, duetBalanceCorrectionDb } from '../src/duet-balance.js';

test('judged on 10 seconds both sing, raised 8 dB apart, held between, cleared within 5', () => {
  const m = new DuetBalanceMonitor();
  for (let i = 0; i < 9; i += 1) assert.equal(m.observeWindow(-20, -29), false);
  assert.equal(m.verdict, null, 'not before 10 counted windows');
  assert.equal(m.observeWindow(-20, -29), true);
  assert.equal(m.verdict, 'secondary-quieter');
  assert.equal(m.status().differenceDb, 9);

  // A break, both quiet, and a breath of either say nothing either way.
  for (let i = 0; i < 20; i += 1) m.observeWindow(-80, -80);
  for (let i = 0; i < 4; i += 1) m.observeWindow(-20, -70);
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

test('the correction takes half of the gap beyond 2 dB, at most 6, from the louder voice', () => {
  assert.equal(duetBalanceCorrectionDb(0), 0);
  assert.equal(duetBalanceCorrectionDb(2), 0);
  assert.equal(duetBalanceCorrectionDb(-2), 0);
  assert.equal(duetBalanceCorrectionDb(8), 3, 'A 8 dB louder: A down 3');
  assert.equal(duetBalanceCorrectionDb(-12), -5, 'B 12 dB louder: B down 5');
  assert.equal(duetBalanceCorrectionDb(30), 6);
  assert.equal(duetBalanceCorrectionDb(Number.NaN), 0);
});

test('with autoBalance the advice judges the gap left after the correction', () => {
  const m = new DuetBalanceMonitor({ autoBalance: true });
  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -32);
  assert.equal(m.correctionDb, 5);
  assert.equal(m.verdict, null, '12 dB apart is 7 dB after the correction: no advice');
  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -36);
  assert.equal(m.correctionDb, 6);
  assert.equal(m.verdict, 'secondary-quieter', '16 dB apart is still 10 dB after it');
  assert.deepEqual({ ...m.status() }, {
    verdict: 'secondary-quieter', differenceDb: 16, correctionDb: 6, duetCorrectionDb: 6, windows: 10, windowsNeeded: 10,
  });
  // A break, both quiet, holds the correction however long.
  for (let i = 0; i < 30; i += 1) m.observeWindow(-80, -80);
  assert.equal(m.correctionDb, 6);
  // A breath of B's holds it; a stretch A sings alone lets it go.
  for (let i = 0; i < 4; i += 1) m.observeWindow(-20, -80);
  assert.equal(m.correctionDb, 6, 'four seconds alone is still a breath');
  m.observeWindow(-20, -80);
  assert.equal(m.correctionDb, 0, 'five seconds alone is a solo: A back at unity');
  for (let i = 0; i < 60; i += 1) m.observeWindow(-20, -80);
  assert.equal(m.correctionDb, 0);
  assert.equal(m.status().duetCorrectionDb, 6, 'the duet correction is remembered');
  m.observeWindow(-20, -36);
  assert.equal(m.correctionDb, 6, 'both singing again brings it straight back (the gain eases it in)');
  // B alone releases it just the same.
  for (let i = 0; i < 5; i += 1) m.observeWindow(-80, -30);
  assert.equal(m.correctionDb, 0);
  m.reset();
  assert.equal(m.correctionDb, 0);

  const off = new DuetBalanceMonitor();
  for (let i = 0; i < 10; i += 1) off.observeWindow(-20, -32);
  assert.equal(off.correctionDb, 0);
  assert.equal(off.verdict, 'secondary-quieter');
});

test('the gains ease at 1 dB/s, cut only the louder voice, and return to unity without B', () => {
  const rate = 1_000;
  const g = new DuetBalanceGain(rate);
  g.setCorrectionDb(-4);
  for (let i = 0; i < rate * 2; i += 1) g.next(true);
  assert.equal(g.primary, 1);
  assert.ok(Math.abs(g.status().secondaryCutDb - 2) < 0.05, `2 s at 1 dB/s: ${g.status().secondaryCutDb}`);
  for (let i = 0; i < rate * 3; i += 1) g.next(true);
  assert.equal(g.status().secondaryCutDb, 4, 'holds at the target');
  g.setCorrectionDb(3);
  for (let i = 0; i < rate * 5; i += 1) g.next(true);
  assert.deepEqual(g.status(), { targetDb: 3, primaryCutDb: 3, secondaryCutDb: 0 });
  for (let i = 0; i < rate * 4; i += 1) g.next(false);
  assert.equal(g.primary, 1, 'A alone ends up untouched');
  g.setCorrectionDb(40);
  assert.equal(g.targetDb, 6);
});

test('a singer who turned up past the other is not told to turn up further', () => {
  const m = new DuetBalanceMonitor();
  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -40);
  assert.equal(m.verdict, 'secondary-quieter');
  for (let i = 0; i < 60; i += 1) m.observeWindow(-20, -14);
  assert.equal(m.status().differenceDb, -6);
  assert.equal(m.verdict, null, 'B 6 dB louder: neither past the limit, and not quieter');

  // The other way round as well.
  for (let i = 0; i < 10; i += 1) m.observeWindow(-40, -20);
  assert.equal(m.verdict, 'secondary-louder');
  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -26);
  assert.equal(m.verdict, null);

  // Within the band on the same side, it still holds.
  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -30);
  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -26.5);
  assert.equal(m.verdict, 'secondary-quieter');
});

test('with autoBalance, B turned up past A is not told to turn up', () => {
  const m = new DuetBalanceMonitor({ autoBalance: true });
  // As reported: B 30 dB under, then 12 dB over.
  for (let i = 0; i < 10; i += 1) m.observeWindow(-10, -40);
  assert.equal(m.verdict, 'secondary-quieter');
  for (let i = 0; i < 30; i += 1) m.observeWindow(-22, -10);
  assert.equal(m.correctionDb, -5, 'B 12 dB louder: B down 5');
  assert.equal(m.verdict, null);
});

test('a solo long enough to release the correction clears the advice; the duet brings it back', () => {
  const m = new DuetBalanceMonitor({ autoBalance: true });
  for (let i = 0; i < 10; i += 1) m.observeWindow(-20, -40);
  assert.equal(m.verdict, 'secondary-quieter');
  for (let i = 0; i < 4; i += 1) assert.equal(m.observeWindow(-20, -80), false);
  assert.equal(m.verdict, 'secondary-quieter', 'four seconds alone is a breath');
  assert.equal(m.observeWindow(-20, -80), true, 'the change is reported');
  assert.equal(m.verdict, null);
  assert.equal(m.correctionDb, 0);
  for (let i = 0; i < 60; i += 1) assert.equal(m.observeWindow(-20, -80), false);
  assert.equal(m.observeWindow(-20, -40), true);
  assert.equal(m.verdict, 'secondary-quieter', 'both singing again judges the counted windows at once');

  const off = new DuetBalanceMonitor();
  for (let i = 0; i < 10; i += 1) off.observeWindow(-20, -40);
  for (let i = 0; i < 5; i += 1) off.observeWindow(-20, -80);
  assert.equal(off.verdict, null, 'without autoBalance too');
});
