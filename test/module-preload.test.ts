import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { listedPreloads, modulePreloadPaths, moduleScripts } from '../scripts/module-preload.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('the Live page names every module it loads at startup, so they arrive together', () => {
  const listed = listedPreloads(html);
  assert.ok(listed, 'public/index.html has its module-preload block');
  assert.deepEqual(listed, modulePreloadPaths(root),
    'the modulepreload list is stale: run `node scripts/module-preload.mjs --write`');
});

test('the preload list reaches the deep and the lazily imported modules, not the page scripts', () => {
  const listed = new Set(listedPreloads(html));
  // Reached only through other modules: the reason the list exists.
  for (const deep of ['/relay-socket.js', '/ws-url.js', '/shared/playback-policy.js']) assert.ok(listed.has(deep), deep);
  // Imported by a literal path at startup (live-ia.js).
  for (const lazy of ['/calibration-ui.js', '/mic-presence.js', '/people-ui.js']) assert.ok(listed.has(lazy), lazy);
  for (const script of moduleScripts(html)) assert.ok(!listed.has(script), `${script} is already a script tag`);
});
