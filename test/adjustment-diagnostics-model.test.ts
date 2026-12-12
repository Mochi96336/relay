import assert from 'node:assert/strict';
import test from 'node:test';

import { describeAdjustments, describePastAdjustments } from '../public/adjustment-diagnostics-model.js';
import { diagnosticsTranslator } from '../public/diagnostics-copy.js';
import { describeDuetMic } from '../public/duet-diagnostics-model.js';

/** A number and its unit stay on one line; here they read as with an ordinary space. */
const plain = (text: string) => text.replaceAll('\u00a0', ' ');
const en = diagnosticsTranslator('en');
const zh = diagnosticsTranslator('zh-Hant');
const range = (lowDb: number, usualDb: number, highDb: number) => ({ lowDb, usualDb, highDb });
const record = {
  startedAtMs: 1, endedAtMs: 2, withSong: true, sungSeconds: 120, heavyLimitShare: 0.04,
  ranges: {
    voiceTrim: range(-6.1, -2.9, 0), voiceDynamics: range(-3.7, 0.4, 4.3), voiceLimiter: range(-5.1, 0, 0),
    song: range(4.2, 4.2, 4.2), output: range(1, 6, 6),
  },
};
const statusz = (adjustments: unknown) => ({ statusz: { audio: { adjustments } } });

test('each stage shows its gain now, what it is for and what it did over the song, in signal order', () => {
  const nowDb = { voiceTrim: -3.2, voiceDynamics: -1, voiceLimiter: 0, song: 4.2, output: 6 };
  const facts = statusz({ current: { ...record, endedAtMs: null, nowDb }, recent: [] });
  const rows = describeAdjustments(facts, en);
  assert.deepEqual(rows.map(({ label, value }) => [label, value]), [
    ['Hot voice', '-3.2 dB'], ['Voice dynamics', '-1 dB'], ['Voice limiter', '0 dB'], ['Song', '+4.2 dB'], ['Whole mix', '+6 dB'],
  ]);
  assert.match(plain(rows[0].note), /This song: -6\.1 to 0, mostly -2\.9 dB\.$/);
  assert.match(plain(rows[2].note), /Over 3 dB for 4% of the singing\.$/);
  assert.match(plain(rows[3].note), /This song: \+4\.2 dB throughout\.$/);
  assert.equal(plain(describeAdjustments(facts, zh)[0].note), '唱得超過 -8 dBFS 時，先降到這裡再進限幅。這首歌：-6.1 到 0，多半 -2.9 dB。');
});

test('a stage that is off has no row, and a voice not yet sung has no range', () => {
  const nowDb = { voiceTrim: 0, voiceDynamics: null, voiceLimiter: 0, song: null, output: 0 };
  const none = { voiceTrim: null, voiceDynamics: null, voiceLimiter: null, song: null, output: null };
  const rows = describeAdjustments(statusz({ current: { ...record, withSong: false, ranges: none, nowDb }, recent: [] }), en);
  assert.deepEqual(rows.map(({ label }) => label), ['Hot voice', 'Voice limiter', 'Whole mix']);
  for (const { note } of rows) assert.doesNotMatch(note, /This (song|turn)|undefined|null/);
});

test('nobody singing and no answer yet are told apart', () => {
  assert.equal(describeAdjustments(statusz({ current: null, recent: [] }), en)[0].value, 'Nobody is singing');
  assert.equal(describeAdjustments({}, en)[0].value, '—');
  assert.deepEqual(describePastAdjustments({}, en), []);
});

test('an earlier song is one line: when, what its slow gains were, and how hard the fast ones worked', () => {
  const facts = statusz({ current: null, recent: [record] });
  const [row] = describePastAdjustments(facts, en, (ms) => `18:0${ms}`);
  assert.equal(row.label, '18:01–18:02');
  assert.equal(plain(row.value), 'Hot voice -2.9 · Song +4.2 · Whole mix +6 dB');
  assert.equal(plain(row.note), 'Voice dynamics -3.7 to +4.3 dB. Voice limiter down to -5.1 dB, over 3 dB for 4% of the singing.');
  assert.match(describePastAdjustments(facts, zh)[0].label, /^\d\d:\d\d–\d\d:\d\d$/);
});

test('the second Mic shows what its own voice stages do', () => {
  const block = describeDuetMic({
    product: { room: { duet: { secondaryNickname: 'B', state: 'singing' } } },
    statusz: { audio: { duetSecondary: {
      gainDb: 24, sampleRate: 48_000, gapSamples: 0, starvedSamples: 0,
      adjustmentGains: { voiceTrim: -4, voiceDynamics: null, voiceLimiter: -0.5 },
    } } },
  }, en)!;
  const shown = block.rows.filter(({ key }) => key.startsWith('adjust-')).map(({ label, value }) => [label, value]);
  assert.deepEqual(shown, [['Hot voice', '-4 dB'], ['Voice limiter', '-0.5 dB']]);
});
