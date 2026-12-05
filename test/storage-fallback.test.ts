import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/storage-fallback.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function blockedWindow() {
  const window: Record<string, unknown> = {};
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, {
      configurable: true,
      get() { throw new Error('SecurityError: access is denied for this document'); },
    });
  }
  window.window = window;
  return window;
}

test('blocked storage is replaced by one in memory, for this page', () => {
  const window = blockedWindow();
  vm.runInNewContext(source, window);
  const storage = window.localStorage as Storage;
  assert.equal(storage.getItem('relay.locale'), null);
  storage.setItem('relay.locale', 'zh-Hant');
  assert.equal(storage.getItem('relay.locale'), 'zh-Hant');
  assert.equal(storage.length, 1);
  storage.removeItem('relay.locale');
  assert.equal(storage.getItem('relay.locale'), null);
  (window.sessionStorage as Storage).setItem('a', '1');
  assert.equal((window.sessionStorage as Storage).getItem('a'), '1');
  assert.equal(storage.getItem('a'), null, 'the two stay apart');
});

test('a working storage is left alone', () => {
  const items = new Map<string, string>();
  const real = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  };
  const window: Record<string, unknown> = { localStorage: real, sessionStorage: real };
  window.window = window;
  vm.runInNewContext(source, window);
  assert.equal(window.localStorage, real);
  assert.equal(items.size, 0, 'the probe is removed');
});

test('it runs before every script that reads storage', () => {
  const fallback = html.indexOf('<script src="/storage-fallback.js"></script>');
  assert.ok(fallback >= 0);
  const firstOther = html.search(/<script(?! src="\/storage-fallback\.js")/);
  assert.ok(fallback < firstOther, 'first script on the page');
  assert.ok(fallback < html.indexOf('rel="modulepreload"'), 'before any module is fetched');
});
