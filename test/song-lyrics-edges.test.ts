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
