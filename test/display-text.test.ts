import assert from 'node:assert/strict';
import test from 'node:test';
import { displayInitial, limitDisplayText, normalizeDisplayText, normalizeNickname } from '../shared/display-text.js';
import { normalizeNickname as serverNormalizeNickname } from '../src/participant-session.js';

const a = (n: number) => 'a'.repeat(n);

test('a name with nothing visible in it is no name', () => {
  assert.equal(normalizeNickname('\u200b\u200b'), null, 'two zero-width spaces');
  assert.equal(normalizeNickname('\ufe0f'), null, 'a lone variation selector');
  assert.equal(normalizeNickname('\u202e'), null, 'a lone override');
  assert.equal(normalizeNickname('   '), null);
  assert.equal(normalizeNickname(42), null);
  assert.equal(normalizeNickname('🎤'), '🎤', 'an emoji is visible');
  assert.equal(normalizeNickname('  小明  '), '小明');
  assert.equal(serverNormalizeNickname, normalizeNickname, 'the server and the page share one rule');
});

test('the 32-character limit never cuts through a character', () => {
  assert.equal(normalizeNickname(`${a(31)}🇹🇼`), `${a(31)}🇹🇼`, 'a flag is one character');
  assert.equal(normalizeNickname(`${a(32)}🇹🇼`), a(32), 'and is left out whole');
  assert.equal(normalizeNickname(`${a(30)}👨\u200d👩\u200d👧x`), `${a(30)}👨\u200d👩\u200d👧x`);
  assert.equal(normalizeNickname(`${a(31)}👨\u200d👩\u200d👧`), `${a(31)}👨\u200d👩\u200d👧`);
  assert.equal(normalizeNickname(`${a(31)} b`), a(31), 'no trailing space where the cut fell');
  // 64 UTF-16 units at most, as the field's maxlength: 16 flags.
  assert.equal(normalizeNickname('🇹🇼'.repeat(20)), '🇹🇼'.repeat(16));
  // A pile of combining marks cannot make one character arbitrarily long.
  assert.ok(normalizeNickname(`x${'\u0301'.repeat(500)}`) === null || normalizeNickname(`x${'\u0301'.repeat(500)}`)!.length <= 64);
});

test('direction overrides are dropped, so a name cannot reverse the sentence around it', () => {
  assert.equal(normalizeNickname('Mochi\u202e目標'), 'Mochi目標');
  assert.equal(normalizeNickname('Ann\u2067evil\u2069'), 'Annevil');
  assert.equal(normalizeNickname('a\u200fב'), 'a\u200fב', 'a direction mark stays');
});

test('a local file title is cut on whole characters, never half a surrogate', () => {
  const title = normalizeDisplayText(`${a(79)}🎵.mp3`, 80, 160)!;
  assert.equal(title, `${a(79)}🎵`);
  assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])/.test(title), false);
  assert.equal(normalizeDisplayText('one\u0000two\nthree', 80, 160), 'one two three');
});

test('typing is limited without trimming what is being typed', () => {
  assert.equal(limitDisplayText(`${a(31)} `, 32, 64), `${a(31)} `);
  assert.equal(limitDisplayText(`${a(31)}🇹🇼🇹🇼`, 32, 64), `${a(31)}🇹🇼`);
});

test('an avatar shows a whole first character', () => {
  assert.equal(displayInitial('🇹🇼 Taiwan'), '🇹🇼');
  assert.equal(displayInitial('👨\u200d👩\u200d👧'), '👨\u200d👩\u200d👧');
  assert.equal(displayInitial('👍🏽'), '👍🏽');
  assert.equal(displayInitial('❤\ufe0f'), '❤\ufe0f');
  assert.equal(displayInitial('1\ufe0f\u20e3'), '1\ufe0f\u20e3');
  assert.equal(displayInitial('ßa'), 'ß', 'not SS');
  assert.equal(displayInitial('mochi'), 'M');
  assert.equal(displayInitial(' '), null);
});
