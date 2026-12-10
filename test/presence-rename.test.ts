import assert from 'node:assert/strict';
import * as displayText from '../shared/display-text.js';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const presence = readFileSync(new URL('../public/presence.js', import.meta.url), 'utf8');

type Listener = (event: any) => void;

/** The nickname field, blurring the moment it hides while focused, as a browser may. */
class FakeField {
  value = '';
  focused = false;
  private hiddenValue = true;
  private listeners = new Map<string, Listener[]>();

  get hidden() { return this.hiddenValue; }
  set hidden(next: boolean) {
    this.hiddenValue = next;
    if (next && this.focused) this.blur();
  }

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: any = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener({ preventDefault() {}, ...event });
  }

  focus() { this.focused = true; }
  select() {}
  blur() {
    if (!this.focused) return;
    this.focused = false;
    this.emit('blur');
  }
}

/** presence.js's rename functions and listeners, run on fake elements. */
function renameEditor(initial: string) {
  const fnsStart = presence.indexOf('  function beginRename()');
  const fnsEnd = presence.indexOf('  function takeoverFailed');
  const listenersStart = presence.indexOf("  identityButton.addEventListener('click', beginRename);");
  const listenersEnd = presence.indexOf('  publishMicActionState();', listenersStart);
  assert.ok(fnsStart > 0 && fnsEnd > fnsStart && listenersStart > 0 && listenersEnd > listenersStart);

  const input = new FakeField();
  const button = new FakeField();
  button.hidden = false;
  const stored = new Map<string, string>();
  const sent: string[] = [];
  const editor = new Function(
    'identityInput', 'identityButton', 'localStorage', 'window', 'sendPendingRename', 'initial', 'displayText',
    `const NICKNAME_KEY = 'nickname';
     const PENDING_NICKNAME_KEY = 'pending';
     const { limitDisplayText, NICKNAME_MAX_GRAPHEMES, NICKNAME_MAX_UNITS } = displayText;
     const normalizeNickname = (value) => value.trim().slice(0, 32);
     let nickname = initial;
     let pendingNickname = null;
     ${presence.slice(fnsStart, fnsEnd)}
     ${presence.slice(listenersStart, listenersEnd)}
     return { nickname: () => nickname };`,
  )(
    input,
    button,
    { setItem: (key: string, value: string) => stored.set(key, value) },
    {},
    () => sent.push('rename'),
    initial,
    displayText,
  );
  return { input, button, stored, sent, nickname: editor.nickname as () => string };
}

test('Escape leaves the name as it was, even though hiding the field blurs it', () => {
  const editor = renameEditor('Ann');
  editor.button.emit('click');
  editor.input.value = 'Bob';
  editor.input.emit('keydown', { key: 'Escape' });

  assert.equal(editor.nickname(), 'Ann');
  assert.equal((editor.button as any).textContent, undefined, 'the name button is not rewritten');
  assert.equal(editor.stored.size, 0, 'nothing is written to localStorage');
  assert.deepEqual(editor.sent, []);
  assert.equal(editor.input.hidden, true);
  assert.equal(editor.input.value, 'Ann');
});

test('Enter that confirms an input method composition does not commit the name', () => {
  const editor = renameEditor('Ann');
  editor.button.emit('click');
  editor.input.value = 'ㄅ';
  editor.input.emit('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  assert.equal(editor.input.hidden, false, 'the field stays open');
  assert.equal(editor.nickname(), 'Ann');

  editor.input.value = '寶';
  editor.input.emit('keydown', { key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(editor.nickname(), '寶');
  assert.equal(editor.stored.get('nickname'), '寶');
  assert.deepEqual(editor.sent, ['rename'], 'committed once, not again by the blur of hiding');
});

test('leaving the field commits the name', () => {
  const editor = renameEditor('Ann');
  editor.button.emit('click');
  editor.input.value = 'Cy';
  editor.input.blur();
  assert.equal(editor.nickname(), 'Cy');
  assert.equal(editor.input.hidden, true);
});

test('the field holds 32 characters as Relay counts them, emoji included', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="identity-input"[^>]*maxlength="64"/, 'room for 32 characters of two UTF-16 units');
  assert.match(presence, /import \{[^}]*\bnormalizeNickname\b[^}]*\} from '\.\.\/shared\/display-text\.js'/,
    'the page counts a name as the server does');

  const editor = renameEditor('Ann');
  editor.button.emit('click');
  const name = '一'.repeat(24) + '🎤'.repeat(8);
  editor.input.value = name;
  editor.input.emit('input', { isComposing: false });
  assert.equal(editor.input.value, name, '24 characters and 8 emoji are 32, all kept');

  editor.input.value = name + '🎤';
  editor.input.emit('input', { isComposing: true });
  assert.equal(editor.input.value, name + '🎤', 'not cut inside a composition');
  editor.input.emit('compositionend');
  assert.equal(editor.input.value, name, 'cut back to 32 when it ends, never through an emoji');

  // A flag is one character of two code points: never cut in half.
  editor.input.value = 'a'.repeat(31) + '🇹🇼🇹🇼';
  editor.input.emit('input', { isComposing: false });
  assert.equal(editor.input.value, 'a'.repeat(31) + '🇹🇼');
});

/** sendPendingRename and adoptSharedRename over one person's shared storage. */
function tab(shared: Map<string, string>, initial: { nickname: string; pending: string | null }) {
  const start = presence.indexOf('  function adoptSharedRename()');
  const end = presence.indexOf('  function reconcileSessionState()');
  assert.ok(start > 0 && end > start);
  const sent: string[] = [];
  const button = { textContent: initial.nickname };
  const window: Record<string, unknown> = {};
  const run = new Function(
    'localStorage', 'window', 'document', 'identityInput', 'identityButton', 'send', 'initial',
    `const NICKNAME_KEY = 'nickname';
     const PENDING_NICKNAME_KEY = 'pending';
     const normalizeNickname = (value) => (typeof value === 'string' && value.trim()) || null;
     let nickname = initial.nickname;
     let pendingNickname = initial.pending;
     ${presence.slice(start, end)}
     return { sendPendingRename, state: () => ({ nickname, pendingNickname }) };`,
  )(
    {
      getItem: (key: string) => shared.get(key) ?? null,
      setItem: (key: string, value: string) => shared.set(key, value),
      removeItem: (key: string) => shared.delete(key),
    },
    window,
    { activeElement: null },
    {},
    button,
    (message: { nickname: string }) => { sent.push(message.nickname); return true; },
    initial,
  );
  return { ...run, sent, button };
}

test('a tab back from offline does not send a name another tab has since replaced', () => {
  const shared = new Map<string, string>();
  // A, offline, renames: pending in shared storage.
  shared.set('nickname', 'Earlier');
  shared.set('pending', 'Earlier');
  const a = tab(shared, { nickname: 'Earlier', pending: 'Earlier' });
  // B, online, renames after it, and the room confirms: nothing pending left.
  shared.set('nickname', 'Latest');
  shared.delete('pending');

  assert.equal(a.sendPendingRename(), false);
  assert.deepEqual(a.sent, []);
  assert.deepEqual(a.state(), { nickname: 'Latest', pendingNickname: null });
  assert.equal(a.button.textContent, 'Latest');
});

test('a later pending name from another tab is the one sent', () => {
  const shared = new Map<string, string>([['nickname', 'Later'], ['pending', 'Later']]);
  const a = tab(shared, { nickname: 'Earlier', pending: 'Earlier' });
  assert.equal(a.sendPendingRename(), true);
  assert.deepEqual(a.sent, ['Later']);

  const own = tab(new Map([['nickname', 'Mine'], ['pending', 'Mine']]), { nickname: 'Mine', pending: 'Mine' });
  own.sendPendingRename();
  assert.deepEqual(own.sent, ['Mine'], 'its own pending name is still sent');
});
