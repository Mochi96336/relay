import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

// Menus closing on an outside press and System's focus: live-ia-runtime.test.ts.

test('the language group is named in the page language', () => {
  assert.match(html, /<div class="locale-options" role="group" aria-label="Language" data-i18n-aria-label="language\.label">/);
});
