import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { roomSongHoldsLocalFile } from '../public/local-file-mix.js';

const ui = await readFile(new URL('../public/local-file-ui.js', import.meta.url), 'utf8');

test('while the room song plays, the local file cannot start again and says why', () => {
  assert.match(ui, /const heldByRoom = roomSongPlaying && !playing;/);
  // The transport (media-transport.js) disables Play when it is not playable.
  assert.match(ui, /playable: ready && !heldByRoom,/);
  assert.match(ui, /heldByRoom \? t\('localFile\.blockedSong'\)/);
  assert.match(ui, /onToggle: \(\) => \{[\s\S]*?if \(roomSongPlaying\) return;\s*syncVocalGain\(\);\s*void localFileMix\.play\(\);/,
    'a click that slips past the disabled button still cannot start it');
});

test('the room song holds the local file by YouTube\'s numeric state, as the room reports it', () => {
  // youtube-sync.js forwards room-song-status as received: state is a number.
  assert.equal(roomSongHoldsLocalFile({ state: 1 }), true, 'playing');
  assert.equal(roomSongHoldsLocalFile({ state: 3 }), true, 'buffering while playing');
  for (const state of [5, 2, 0, -1, null, undefined]) {
    assert.equal(roomSongHoldsLocalFile({ state }), false, `state ${state}`);
  }
  assert.equal(roomSongHoldsLocalFile(null), false);
  assert.equal(roomSongHoldsLocalFile({ state: 'playing' }), false, 'no word form exists');
  const handler = ui.slice(ui.indexOf("window.addEventListener('relay:playback-view'"));
  assert.match(handler, /const next = roomSongHoldsLocalFile\(event\.detail\?\.room\);/);
});

test('a file chosen after the room song started (picker left open) is refused with the reason', () => {
  const change = ui.slice(ui.indexOf("fileInput.addEventListener('change'"), ui.indexOf("closeButton.addEventListener"));
  assert.match(change, /const blocked = openBlockedReason\(\);\s*if \(blocked\) \{\s*showDuetNotice\(blocked\);\s*return;\s*\}\s*clearDuetNotice\(\);\s*transientNote = null;\s*localFileMix\.open\(file\);/);
});

test('the menu and the picker refuse by one rule: an open file may be replaced while the room song plays', () => {
  const rule = ui.slice(ui.indexOf('function openBlockedReason()'), ui.indexOf('function render()'));
  assert.match(rule, /if \(roomHasDuet\) return 'localFile\.blockedDuet';/);
  assert.match(rule, /if \(roomSongPlaying && !localFileMix\.active\) return 'localFile\.blockedSong';/);
  const menu = ui.slice(ui.indexOf('function renderMenu()'), ui.indexOf('function renderOwner('));
  assert.match(menu, /const blocked = openBlockedReason\(\);/);
  const change = ui.slice(ui.indexOf("fileInput.addEventListener('change'"), ui.indexOf("closeButton.addEventListener"));
  assert.doesNotMatch(change, /if \(roomSongPlaying\)|if \(roomHasDuet\)/, 'no second rule in the picker');
});

test('a file that opens ends the earlier refusal, so closing it does not bring the refusal back', () => {
  const clear = ui.slice(ui.indexOf('function clearDuetNotice()'), ui.indexOf('function openBlockedReason()'));
  assert.match(clear, /duetNoticeKey = null;/);
  assert.match(clear, /clearTimeout\(duetNoticeTimer\);/);
});

test('every room playing view pauses the local file, including a play still pending', () => {
  const handler = ui.slice(ui.indexOf("window.addEventListener('relay:playback-view'"));
  assert.match(handler, /if \(next && localFileMix\.active\) localFileMix\.pause\(\);/);
  assert.doesNotMatch(handler, /if \(next && !roomSongPlaying && localFileMix\.playing\) \{\s*localFileMix\.pause\(\)/,
    'not only on the transition into playing');
});

test('the note always ends with what the singer can do now', () => {
  assert.match(ui, /const nextStep = !ready \? needsMic : heldByRoom \? t\('localFile\.blockedSong'\) : '';/);
  // A sibling tab holding this identity's Mic hides Take Mic here.
  assert.match(ui, /const needsMic = siblingHoldsMic \? t\('localFile\.micInOtherTab'\) : t\('localFile\.needsMic'\);/);
  assert.match(ui, /note\.textContent = \[transientNote && t\(transientNote\), nextStep\]\.filter\(Boolean\)\.join\(' '\);/);
  assert.doesNotMatch(ui, /transientNote = t\(/, 'the note keeps a key, so a language switch re-translates it');
  const micState = ui.slice(ui.indexOf("window.addEventListener('relay-microphone-local-state'"));
  assert.match(micState, /if \(!micActive\) transientNote = null;/, 'a released Mic drops the last session note');
});

test('each mix slider is named by its own label, not by the value beside it', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  // A label with no `for` names its first labelable descendant: the <output>.
  assert.match(html, /<label class="adjust-control" for="local-file-music">[\s\S]*?<input id="local-file-music"/);
  assert.match(html, /<label class="adjust-control" for="local-file-offset">[\s\S]*?<input id="local-file-offset"/);
});
