import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { CalibrationAuthorityJournal } from '../src/calibration-authority-journal.js';

test('a calibration applied, withdrawn or re-labelled is journaled at once', () => {
  const j = new CalibrationAuthorityJournal();
  const content = (appliedMs: number | null, applicability: 'apply' | 'hold' | 'revoke' = 'apply') =>
    ({ kind: 'content' as const, applicability, appliedMs, provisional: false });
  assert.equal(j.note({ kind: 'none', applicability: 'revoke', appliedMs: null, provisional: false }, 0), 'start');
  assert.equal(j.note({ kind: 'none', applicability: 'revoke', appliedMs: null, provisional: false }, 500), null);
  // 2026-11-03: applied, withdrawn 12 s later, applied again 7 s after that.
  assert.equal(j.note(content(-54), 1000), 'authority');
  assert.equal(j.note(content(-54, 'hold'), 1001), 'authority', 'a hold is a different decision');
  assert.equal(j.note(content(-54), 1002), 'authority');
  assert.equal(j.note(content(null, 'revoke'), 13_000), 'authority');
  assert.equal(j.note(content(null), 13_001), 'authority', 'applicable again before the mixer has it');
  assert.equal(j.note(content(-54), 20_000), 'authority');
  assert.equal(j.note({ kind: 'boot-probe', applicability: 'apply', appliedMs: -54, provisional: false }, 20_001), 'authority');
});

test('a provisional result confirmed where it stood is journaled once', () => {
  const j = new CalibrationAuthorityJournal();
  const content = (appliedMs: number | null, provisional: boolean) =>
    ({ kind: 'content' as const, applicability: appliedMs === null ? 'revoke' as const : 'apply' as const, appliedMs, provisional });
  j.note(content(null, false), 0);
  assert.equal(j.note(content(103, true), 1000), 'authority');
  assert.equal(j.note(content(103, true), 1250), null);
  assert.equal(j.note(content(105, false), 1500), 'confirmed', 'it moved nothing, and is still worth a line');
  assert.equal(j.note(content(105, false), 1750), null);
  // 2026-12-12 18:40: applied provisionally, and withdrawn six seconds later.
  j.note(content(103, true), 60_000);
  assert.equal(j.note(content(null, false), 66_000), 'authority', 'a withdrawal is not a confirmation');
});

test('movement alone is journaled past 20 ms, at most once a second', () => {
  const j = new CalibrationAuthorityJournal();
  const boot = (appliedMs: number) => ({ kind: 'boot-probe' as const, applicability: 'apply' as const, appliedMs, provisional: false });
  assert.equal(j.note(boot(95), 0), 'start');
  assert.equal(j.note(boot(80), 5000), null, 'under the move threshold');
  assert.equal(j.note(boot(-334), 400), null, 'within a second of the last line');
  assert.equal(j.note(boot(-334), 1000), 'move');
  assert.equal(j.note(boot(-317), 9000), null);
  j.reset();
  assert.equal(j.note(boot(-317), 9001), 'start');
});

test('the server journals the decision with its inputs on the timing tick', () => {
  const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
  const start = server.indexOf('function noteCalibrationAuthority(');
  const body = server.slice(start, server.indexOf('\n}\n', start));
  // One call returns the decision and its inputs, so the line cannot pair a
  // decision with inputs sampled at another moment.
  assert.match(body, /const \{ applicability, evidence \} = calibrationAlignment\.applicabilityDecision\(\);/);
  assert.match(body, /console\.warn\('\[mic-calibration\]'/);
  assert.match(body, /error: calibration\.status\(\)\.error/);
  assert.match(body, /\.\.\.evidence/);
  assert.match(body, /if \(!session\.active \|\| !participants\.micOwnerId\) \{\s*calibrationAuthorityJournal\.reset\(\);/);
  assert.match(server, /noteCalibrationAuthority\(nowMs\);\s*logMicReadHeadEvents\(\);/);
});
