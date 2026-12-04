import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('playback view carries canonical Mic ownership into the Song surface', async () => {
  const source = await readFile(new URL('../public/youtube-sync.js', import.meta.url), 'utf8');

  assert.match(source, /relay-session-status/);
  assert.match(source, /latestMicOwnerId === participantId/);
  assert.match(source, /isMicOwner:/);
  assert.match(source, /latestMicOwnerKnown && latestMicOwnerId === null/);
  assert.match(source, /isMicFree:/);
  assert.match(source, /relay-request-session-status/);
  assert.match(source, /message\.type === 'session-status'/,
    'the playback socket must consume Mic ownership directly');
  assert.match(source, /type: 'session-status-request'/,
    'the playback socket must request a replay after every reconnect');
  assert.match(source, /reduceSessionOwnership\(latestSessionOwnership, message\)/,
    'cross-socket Mic snapshots must not rewind the visible permission');
});

test('a recoverable Mic owner keeps the music snapshot and Change Song action', async () => {
  const source = await readFile(new URL('../public/song-surface.js', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../public/song-surface.css', import.meta.url), 'utf8');

  assert.match(source, /canChangeRoomSong/);
  assert.match(source, /isMicFree: detail\.isMicFree === true/);
  assert.match(source, /setHidden\(changeButton, !canChange \|\| !videoId/);
  assert.match(source, /role === 'empty' && Boolean\(videoId\)/,
    'a stale or disconnected holder must not erase the room Song surface');
  assert.match(source, /if \(!canEditCurrentSong\) return/,
    'the painted Change Song permission must also gate its click handler');
  assert.match(source, /nextRole === 'empty' && !videoId && canChange/,
    'first Song selection must use the same canonical Mic permission');
  assert.match(source, /const waitingForSong = role === 'empty' && !videoId && !canChange;/,
    'with no song and no way to load one, the card stays instead of an empty player frame');
  assert.match(styles, /#song-observer:not\(\[hidden\]\):not\(\[data-song="none"\]\)\) #room-sound-mic-hint/,
    'an empty card is not what is silent: the hint stays with the live Mic');
  assert.match(source, /setHidden\(form, !canChange/,
    'a non-owner must not see an actionable empty-room Song form');
  assert.match(source, /!canChange && !handoffInProgress/,
    'a transient handoff must preserve an authorized Change Song edit');
  assert.match(styles, /data-playback-role="observer"\]\[data-song-editing="true"\]/,
    'only the explicit authorized editing state may reopen an observer form');
  assert.doesNotMatch(styles, /data-playback-role="observer"\]\[data-playback-health=/,
    'leader health alone must not expose a change form to every observer');
});

test('the Song surface repaint never rewrites unchanged text', async () => {
  const source = await readFile(new URL('../public/song-surface.js', import.meta.url), 'utf8');

  // The server sweeps the room every 250ms and broadcasts the timeline and room
  // snapshots as a pair, so this surface repaints about eight times a second.
  // Assigning textContent replaces the text node even when the string is
  // identical, and Chrome cancels a click whose pressed node was removed before
  // mouseup: a desktop press that straddled one repaint produced mousedown and
  // mouseup but no click, so Change Song needed a second press. Measured in
  // headless Chrome, a 200ms press landed 0/12 clicks before this guard and
  // 12/12 after.
  assert.match(source, /function setText\(node, value\) \{\s+if \(node\.textContent !== value\) node\.textContent = value;/,
    'repainted text must be compared before it is written');
  assert.match(source, /setText\(changeButton, editing \? t\('song\.cancel'\) : t\('song\.change'\)\)/,
    'the Change Song label is the click target and must not be rebuilt per sweep');
  assert.doesNotMatch(source, /changeButton\.textContent =/,
    'an unconditional label write drops real desktop clicks');
  for (const node of ['deviceNote', 'headingTitle', 'observerState', 'observerAuthor', 'observerTimeline', 'observerPlaybackState']) {
    assert.doesNotMatch(source, new RegExp(`${node}\\.textContent =`),
      `${node} repaints on every sweep and must go through setText`);
  }
});

test('playback views write to the Song surface only what changed', async () => {
  const source = await readFile(new URL('../public/song-surface.js', import.meta.url), 'utf8');
  const follower = await readFile(new URL('../public/choir-follower.js', import.meta.url), 'utf8');
  // A playback view arrives several times a second; rewriting the same values
  // was about 20 DOM writes per view.
  const from = source.indexOf('function renderDeviceNote(');
  const to = source.indexOf("changeButton.addEventListener('click'");
  assert.ok(from >= 0 && to > from);
  const renderers = source.slice(from, to);
  assert.doesNotMatch(renderers, /^\s*[\w.]+\.hidden = /m, 'hidden goes through setHidden');
  assert.doesNotMatch(renderers, /^\s*[\w.]+\.dataset\.\w+ = /m, 'data attributes go through setData');
  assert.doesNotMatch(renderers, /^\s*\w+\.(setAttribute\(|alt = )/m, 'attributes go through setAttr');
  assert.doesNotMatch(renderers, /^\s*observerArtwork\.removeAttribute\('src'\)/m);
  assert.match(source, /function setHidden\(node, value\) \{\s*if \(node\.hidden !== value\) node\.hidden = value;/);
  assert.match(source, /function setData\(node, key, value\) \{\s*if \(node\.dataset\[key\] !== value\) node\.dataset\[key\] = value;/);
  assert.match(source, /function setAttr\(node, name, value\) \{\s*if \(node\.getAttribute\(name\) !== value\) node\.setAttribute\(name, value\);/);

  const show = follower.slice(follower.indexOf('function showFollower('), follower.indexOf('if (!visible) {', follower.indexOf('function showFollower(')));
  assert.doesNotMatch(show, /^\s*if \(\w+\) \w+\.(hidden|dataset\.\w+) = /m, 'the follower writes only what changed');
});
