import assert from 'node:assert/strict';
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
    'identityInput', 'identityButton', 'localStorage', 'window', 'sendPendingRename', 'initial',
    `const NICKNAME_KEY = 'nickname';
     const PENDING_NICKNAME_KEY = 'pending';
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
