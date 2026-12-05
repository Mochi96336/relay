import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const script = readFileSync(new URL('../public/song-lyrics.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/song-surface.css', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../public/live-p0-layout.css', import.meta.url), 'utf8');

test('lyrics scrolled past fade at the top as well as the bottom', () => {
  assert.match(script, /panel\.dataset\.moreAbove = String\(panel\.scrollTop > 1\);/);
  assert.match(css, /#song-lyrics\[data-more-above="true"\] \{\s*mask-image: linear-gradient\(transparent, #000 12px\);/);
  assert.match(css, /#song-lyrics\[data-more-above="true"\]\[data-more-below="true"\] \{\s*mask-image: linear-gradient\(transparent, #000 12px, #000 calc\(100% - 12px\), transparent\);/,
    'both edges together, or the later rule would drop the top fade');
});

test('a listener changing the song edits below the card, not against it', () => {
  assert.match(css, /\.song-observer:not\(\[hidden\]\) ~ \.youtube-form \{\s*margin-top: var\(--space-related\);/);
});

test('cramped lyrics move beside the room only when the column is short and the window has room', () => {
  assert.match(script, /const side = lookupState === 'available' && column < roomy \? sideBox\(minHeight\) : null;/);
  assert.match(script, /const fits = column >= minHeight \|\| side !== null;/,
    'the side box counts as space, or the singer on a computer gets no Lyrics at all');
  assert.match(script, /document\.documentElement\.clientWidth - room\.right/,
    'measured without the scrollbar, or the right margin shrinks by its width');
  assert.match(script, /if \(width < SIDE_MIN_WIDTH\) return null;/);
  assert.match(script, /const top = stage\.top \+ parseFloat\(stageStyle\.borderTopWidth\) \+ parseFloat\(stageStyle\.paddingTop\);/,
    'measured from the song section, not the heading row, which has no box while Change song is open');
  assert.doesNotMatch(script, /heading\.getBoundingClientRect\(\)/);
  assert.match(layout, /#song-lyrics-slot\[data-side="true"\] \{\s*overflow: visible;/,
    'the slot clips, so lyrics placed outside it would vanish');
});

test('a lookup that gave up on a passing error asks again once the phone or the page comes back', () => {
  const load = script.slice(script.indexOf('async function load('), script.indexOf('function selectSong()'));
  // An answer (404 and the like) is final; network errors, 409 and 5xx are not.
  assert.match(load, /if \(!response\.ok\) \{\s*lookupState = 'failed';\s*failedTransiently = false;/);
  assert.match(load, /lookupState = retriesLeft > 0 \? 'retrying' : 'failed';\s*failedTransiently = retriesLeft <= 0;/);

  const retry = script.slice(script.indexOf('function retryAfterRecovery()'), script.indexOf("window.addEventListener('relay:playback-view'"));
  assert.match(retry, /if \(!\(lookupState === 'failed' && failedTransiently\) && !missingExpired\(\)\) return;/);
  assert.match(retry, /void load\(videoId\);/);
  assert.match(retry, /window\.addEventListener\('online', retryAfterRecovery\);/);
  assert.match(retry, /document\.addEventListener\('visibilitychange', retryAfterRecovery\);/);

  const select = script.slice(script.indexOf('function selectSong()'));
  assert.match(select, /videoId = next;\s*failedTransiently = false;/, 'a new song starts with a clean slate');
});

test('an answer of no lyrics is asked again once the Relay no longer keeps it', () => {
  const server = readFileSync(new URL('../src/song-lyrics.ts', import.meta.url), 'utf8');
  assert.match(server, /const missingTtlMs = 5 \* 60_000;/, 'the page waits as long as the Relay keeps the answer');
  assert.match(script, /const MISSING_KEPT_MS = 5 \* 60_000;/);
  assert.match(script, /lookupState = result\.lyrics\?\.text \? 'available' : 'missing';\s*missingAtMs = Date\.now\(\);/);
  assert.match(script, /function missingExpired\(\) \{\s*return lookupState === 'missing' && Date\.now\(\) - missingAtMs > MISSING_KEPT_MS;/);

  // The room says the same song often: only the expired answer is asked again
  // there, never a lookup that failed, or a failing service is asked every update.
  const select = script.slice(script.indexOf('function selectSong()'), script.indexOf('function missingExpired()'));
  assert.match(select, /if \(next === videoId\) \{[^}]*if \(missingExpired\(\)\) retryAfterRecovery\(\);\s*return;\s*\}/);
});
