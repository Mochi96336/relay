import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');

function runtime() {
  const document = {
    documentElement: { lang: '' },
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const localStorage = {
    getItem: () => null,
    setItem: () => undefined,
  };
  const navigator = { languages: ['en'], language: 'en' };
  const window = { dispatchEvent: () => true } as any;
  class CustomEvent {
    constructor(public type: string, public init: any) {}
  }

  runInNewContext(source, { window, document, localStorage, navigator, CustomEvent });
  return window.relayI18n;
}

test('registered feature messages use the base provider lookup and locale fallback', () => {
  const i18n = runtime();
  assert.equal(typeof i18n.registerMessages, 'function');

  assert.equal(i18n.registerMessages({
    en: { 'feature.greeting': 'Hello {name}' },
    'zh-Hant': { 'feature.greeting': '你好，{name}' },
  }), true);

  assert.equal(i18n.has('feature.greeting'), true);
  assert.equal(i18n.t('feature.greeting', { name: 'Mochi' }), 'Hello Mochi');
  assert.equal(i18n.setLocale('zh-Hant', { persist: false }), true);
  assert.equal(i18n.t('feature.greeting', { name: 'Mochi' }), '你好，Mochi');
});

test('message registration cannot silently take ownership from an existing provider key', () => {
  const i18n = runtime();

  assert.equal(i18n.registerMessages({ en: { 'mic.take': 'Take Mic' } }), false,
    'registering the identical existing value is an idempotent no-op');
  assert.throws(
    () => i18n.registerMessages({ en: { 'mic.take': 'Different copy' } }),
    /Relay i18n key already registered: en:mic\.take/,
  );
  assert.equal(i18n.t('mic.take'), 'Take Mic');
});

test('a conflicting message bundle is rejected atomically', () => {
  const i18n = runtime();

  assert.throws(
    () => i18n.registerMessages({
      en: { 'feature.partial': 'Must not stick' },
      'zh-Hant': { 'mic.take': '不同文案' },
    }),
    /Relay i18n key already registered: zh-Hant:mic\.take/,
  );

  assert.equal(i18n.has('feature.partial'), false,
    'a later conflict must not leave earlier locale additions registered');
  assert.equal(i18n.t('mic.take'), 'Take Mic');
});

test('malformed registration input is rejected before any staged message commits', () => {
  for (const { bundle, error } of [
    {
      bundle: {
        en: { 'feature.partial': 'Must not stick' },
        unsupported: { 'feature.title': 'Title' },
      },
      error: /Relay i18n locale is not supported: unsupported/,
    },
    {
      bundle: {
        en: { 'feature.partial': 'Must not stick' },
        'zh-Hant': 'not-a-table',
      },
      error: /Relay i18n locale table must be an object: zh-Hant/,
    },
    {
      bundle: {
        en: { 'feature.partial': 'Must not stick' },
        'zh-Hant': { 'feature.title': 123 },
      },
      error: /Relay i18n template must be a string: zh-Hant:feature\.title/,
    },
  ] as Array<{ bundle: unknown; error: RegExp }>) {
    const i18n = runtime();
    assert.throws(() => i18n.registerMessages(bundle), error);
    assert.equal(i18n.has('feature.partial'), false,
      'validation failure must leave earlier staged additions uncommitted');
  }

  const i18n = runtime();
  assert.throws(
    () => i18n.registerMessages(null),
    /Relay i18n registration bundle must be an object/,
  );
  assert.throws(
    () => i18n.registerMessages([]),
    /Relay i18n registration bundle must be an object/,
  );
});

test('normalized locale aliases cannot race to own the same staged key', () => {
  const i18n = runtime();

  assert.throws(
    () => i18n.registerMessages({
      en: { 'feature.alias': 'First owner' },
      'en-US': { 'feature.alias': 'Second owner' },
    }),
    /Relay i18n key already registered: en:feature\.alias/,
  );
  assert.equal(i18n.has('feature.alias'), false,
    'conflicting aliases must not commit either staged value');

  assert.equal(i18n.registerMessages({
    en: { 'feature.alias': 'Same owner' },
    'en-US': { 'feature.alias': 'Same owner' },
  }), true,
    'identical aliases collapse to one staged registration');
  assert.equal(i18n.t('feature.alias'), 'Same owner');
});

/**
 * The button's status line is the only place a refusal is explained, so a
 * reason without copy silently degrades every locale to one generic sentence.
 * Bind the copy to the policy's own union rather than to a hand-kept list.
 */
test('every calibration refusal reason has copy in every locale', async () => {
  const policy = await readFile(new URL('../src/calibration-start-policy.ts', import.meta.url), 'utf8');
  const block = policy.slice(
    policy.indexOf('export type CalibrationStartBlockReason'),
    policy.indexOf(';', policy.indexOf('export type CalibrationStartBlockReason')),
  );
  const reasons = [...block.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  assert.ok(reasons.length >= 6, `expected the policy union, got ${reasons.join(',')}`);

  const source = await readFile(new URL('../public/i18n.js', import.meta.url), 'utf8');
  for (const locale of ['en', 'zh-Hant']) {
    for (const reason of reasons) {
      assert.match(
        source,
        new RegExp(`'timing\\.blocked\\.${reason}'`),
        `${reason} has no status copy; the user would be told only that it will not work`,
      );
    }
  }
  // Both locale tables carry every key, so the count is a multiple of the union.
  const painted = [...source.matchAll(/'timing\.blocked\.[a-z-]+'/g)].length;
  assert.equal(painted, reasons.length * 2, 'both locales must define the same reasons');
});

test('in <head> the copy waits for mount(), then translates the initial copy once', () => {
  type Node = { dataset: Record<string, string>; textContent: string };
  const initial: Node = { dataset: { i18nInitial: 'people.connecting' }, textContent: 'Connecting…' };
  const stat: Node = { dataset: { i18n: 'mic.take' }, textContent: 'Take Mic' };
  const listeners: Array<() => void> = [];
  const document = {
    readyState: 'loading',
    body: null,
    documentElement: { lang: '' },
    querySelectorAll: (selector: string) => (
      selector === '[data-i18n-initial]' ? [initial] : selector === '[data-i18n]' ? [stat] : []),
    querySelector: () => null,
    addEventListener: (type: string, listener: () => void) => { if (type === 'DOMContentLoaded') listeners.push(listener); },
  };
  const window = { dispatchEvent: () => true } as any;
  runInNewContext(source, {
    window,
    document,
    localStorage: { getItem: () => 'zh-Hant', setItem: () => undefined },
    navigator: { languages: ['en'], language: 'en' },
    CustomEvent: class {},
  });

  assert.equal(document.documentElement.lang, 'zh-Hant', 'the language is set before the body exists');
  assert.equal(stat.textContent, 'Take Mic', 'nothing to translate yet in <head>');
  window.relayI18n.mount();
  assert.equal(stat.textContent, '拿 Mic');
  assert.equal(initial.textContent, '連線中…');

  initial.textContent = 'written by the runtime';
  window.relayI18n.applyStatic();
  window.relayI18n.mount();
  for (const listener of listeners) listener();
  assert.equal(initial.textContent, 'written by the runtime', 'initial copy is translated once, never again');
});

test('the room page loads its copy first and applies it before the first paint', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));
  const script = head.indexOf('<script src="/i18n.js"></script>');
  assert.ok(script > 0, 'i18n.js is a blocking script in <head>');
  for (const later of ['rel="stylesheet"', 'rel="modulepreload"']) {
    assert.ok(head.indexOf(later) > script, `i18n.js is fetched before any ${later}`);
  }
  const mount = html.indexOf('<script>window.relayI18n.mount();</script>');
  assert.ok(mount > html.indexOf('</main>'), 'mount runs after the markup');
  assert.ok(mount < html.indexOf('<script type="module"'), 'and before any runtime');
  assert.equal(html.split('<script src="/i18n.js"></script>').length, 2, 'loaded once');

  for (const [, key] of html.matchAll(/data-i18n-initial="([^"]+)"/g)) {
    for (const locale of ['en', 'zh-Hant']) {
      assert.match(source, new RegExp(`'${key.replaceAll('.', '\\.')}':`), `${key} (${locale}) is in the base pack`);
    }
    assert.equal((source.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g')) ?? []).length, 2,
      `${key} has both languages in the base pack`);
  }
});
