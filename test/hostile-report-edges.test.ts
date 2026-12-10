import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
const choir = readFileSync(new URL('../src/choir-runtime.ts', import.meta.url), 'utf8');

/**
 * Found by fuzzing the protocol (2026-12-06): `Number()` of an object throws,
 * and the message guard (#817) then drops the message. A handler that had
 * already cleared state before the throw left it half done.
 */
test('a Robot seek report is read before any state is cleared', () => {
  const start = server.indexOf('  sourceSeeked: (socket, payload) => {');
  const handler = server.slice(start, server.indexOf('sourceSeekClassified({', start));
  const parsed = handler.indexOf('const toMediaTime = Number(payload.toMediaTime);');
  assert.ok(start > 0 && parsed > 0);
  for (const clearing of [
    "sampleSongFallback.clear('backing');",
    'robotSongObservation = null;',
    'robotContentTransitionRuntime.clearPendingBoundary();',
  ]) {
    assert.ok(handler.indexOf(clearing) > parsed, `${clearing} comes after the report is read`);
  }
});

test('B\'s page report is journaled only as far as it is compared', () => {
  const start = choir.indexOf("case 'choir-secondary-page': {");
  const handler = choir.slice(start, choir.indexOf('default: {', start));
  assert.match(handler, /const report = json\.slice\(0, 600\);/);
  assert.match(handler, /page: json\.length <= 600 \? payload\.page \?\? null : `\$\{report\}…`/);
});
