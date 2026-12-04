import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const youtube = readFileSync(new URL('../public/youtube.js', import.meta.url), 'utf8');
const surfaceCss = readFileSync(new URL('../public/song-surface.css', import.meta.url), 'utf8');

function parseVideoId(): (value: string) => string | null {
  const start = youtube.indexOf('function parseVideoId(rawValue)');
  const end = youtube.indexOf('\nfunction loadYouTubeApi', start);
  assert.ok(start >= 0 && end > start);
  return new Function(`${youtube.slice(start, end)}\nreturn parseVideoId;`)();
}

test('a YouTube link pasted without https:// loads like the same link with it', () => {
  const parse = parseVideoId();
  for (const link of [
    'youtu.be/dQw4w9WgXcQ',
    'www.youtube.com/watch?v=dQw4w9WgXcQ',
    'youtube.com/watch?v=dQw4w9WgXcQ&t=30',
    'm.youtube.com/watch?v=dQw4w9WgXcQ',
    'music.youtube.com/watch?v=dQw4w9WgXcQ',
    'youtube.com/shorts/dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ?si=abc',
    ' dQw4w9WgXcQ ',
  ]) {
    assert.equal(parse(link), 'dQw4w9WgXcQ', link);
  }
  for (const notAVideo of ['hello', 'example.com/watch?v=dQw4w9WgXcQ', 'youtu.be/', 'youtube.com/watch?v=short', '']) {
    assert.equal(parse(notAVideo), null, notAVideo);
  }
});

test('a link that is not a video is said in every layout that shows the field', () => {
  // The empty room and a listener's Change song hide #youtube-note; the
  // complaint about the link overrides that while it has words.
  assert.match(surfaceCss, /\.song-stage\[data-song-link-invalid="true"\] #youtube-note:not\(:empty\) \{\s*display: block;/);
  const hideEmpty = surfaceCss.indexOf('.song-stage[data-playback-role="empty"] #youtube-note');
  const show = surfaceCss.indexOf('[data-song-link-invalid="true"] #youtube-note');
  assert.ok(hideEmpty > 0 && show > hideEmpty, 'the override comes after the layouts that hide the note');

  const load = youtube.slice(youtube.indexOf('function loadVideo()'), youtube.indexOf('function trackedRoomCommandId'));
  assert.match(load, /songStage\.dataset\.songLinkInvalid = 'true'/);
  assert.match(load, /setAttribute\('aria-invalid', 'true'\)/);
  assert.match(load, /t\('song\.invalidVideo'\)[^\n]*t\('song\.invalidVideoHelp'\)/,
    'the note itself names the problem: the state line is hidden in most layouts');
  assert.doesNotMatch(load, /stateNode\.textContent/);
});

test('Cancel takes the complaint about the link away with the field', () => {
  assert.match(youtube, /attributeOldValue: true, attributeFilter: \['data-song-editing'\]/);
  assert.match(youtube, /record\.oldValue === 'true'\)\) clearInvalidLink\(\)/);
  const clear = youtube.slice(youtube.indexOf('function clearInvalidLink()'), youtube.indexOf('function loadVideo()'));
  assert.match(clear, /playerProblem === invalidLinkProblem\) playerProblem = null/);
  assert.match(clear, /delete songStage\.dataset\.songLinkInvalid/);
  assert.match(clear, /quietNote\(\)/);
  // A playing song does not wipe it while the field is still open.
  assert.match(youtube, /snapshot\.state === 1 && playerProblem !== invalidLinkProblem\) playerProblem = null/);
});
