import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const script = readFileSync(new URL('../public/song-lyrics.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/song-surface.css', import.meta.url), 'utf8');

test('lyrics scrolled past fade at the top as well as the bottom', () => {
  assert.match(script, /panel\.dataset\.moreAbove = String\(panel\.scrollTop > 1\);/);
  assert.match(css, /#song-lyrics\[data-more-above="true"\] \{\s*mask-image: linear-gradient\(transparent, #000 12px\);/);
  assert.match(css, /#song-lyrics\[data-more-above="true"\]\[data-more-below="true"\] \{\s*mask-image: linear-gradient\(transparent, #000 12px, #000 calc\(100% - 12px\), transparent\);/,
    'both edges together, or the later rule would drop the top fade');
});

test('a listener changing the song edits below the card, not against it', () => {
  assert.match(css, /\.song-observer:not\(\[hidden\]\) ~ \.youtube-form \{\s*margin-top: var\(--space-related\);/);
});
