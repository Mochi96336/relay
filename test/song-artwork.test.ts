import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the song card shows the 16:9 thumbnail, not the letterboxed 4:3 one', () => {
  const surface = readFileSync(new URL('../public/song-surface.js', import.meta.url), 'utf8');
  assert.match(surface, /i\.ytimg\.com\/vi\/\$\{encodeURIComponent\(videoId\)\}\/mqdefault\.jpg/);
  assert.doesNotMatch(surface, /\/hqdefault\.jpg/);
});
