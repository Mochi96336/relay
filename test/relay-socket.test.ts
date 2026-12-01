import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../public/ws-url.js', import.meta.url), 'utf8').replace(/^export /gm, '')
  + readFileSync(new URL('../public/relay-socket.js', import.meta.url), 'utf8')
    .replace(/^import .*;\s*$/gm, '')
    .replace(/^export /gm, '')
  + '\nglobalThis.openRelaySocket = openRelaySocket;\nglobalThis.timeoutMs = DIRECT_OPEN_TIMEOUT_MS;\n';

const DIRECT = 'wss://media.relay.example:4433/ws?compress=1';
const TUNNEL = 'wss://relay.example/ws?compress=1';

/** A fresh page: its own fake sockets, timers and failure memory. */
function page({ direct = true } = {}) {
  type Listener = () => void;
  class FakeSocket {
    readonly listeners = new Map<string, Listener[]>();
    closed = false;
    constructor(readonly url: string) { sockets.push(this); }
    addEventListener(type: string, listener: Listener) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    emit(type: string) { for (const listener of this.listeners.get(type) ?? []) listener(); }
    close() {
      this.closed = true;
      this.emit('error');
      this.emit('close');
    }
  }
  const sockets: FakeSocket[] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const context: Record<string, any> = {
    URL,
    URLSearchParams,
    WebSocket: FakeSocket,
    location: { protocol: 'https:', host: 'relay.example', search: '' },
    document: {
      querySelector: (selector: string) => direct && selector === 'meta[name="relay-direct-socket"]'
        ? { getAttribute: () => 'wss://media.relay.example:4433/ws' }
        : null,
    },
    setTimeout: (run: () => void) => { timers.set(nextTimer, run); return nextTimer++; },
    clearTimeout: (id: number) => { timers.delete(id); },
  };
  runInNewContext(source, context);
  return {
    open: () => context.openRelaySocket() as FakeSocket,
    elapse: () => { const due = [...timers.values()]; timers.clear(); for (const run of due) run(); },
    timers,
    timeoutMs: context.timeoutMs as number,
  };
}

test('a page Relay offers no direct door uses its own host, with no deadline', () => {
  const p = page({ direct: false });
  assert.equal(p.open().url, TUNNEL);
  assert.equal(p.timers.size, 0);
});

test('status sockets go through the direct door and keep doing so once it opens', () => {
  const p = page();
  const first = p.open();
  assert.equal(first.url, DIRECT);
  first.emit('open');
  assert.equal(p.timers.size, 0, 'an open socket has no deadline left');
  first.close();
  assert.equal(p.open().url, DIRECT, 'a socket that had opened and later closed says nothing against the door');
});

test('a direct socket not open by the deadline is closed, and the page stays on the tunnel', () => {
  const p = page();
  assert.equal(p.timeoutMs, 2_500);
  const first = p.open();
  p.elapse();
  assert.equal(first.closed, true, 'the caller sees a close and reconnects');
  assert.equal(p.open().url, TUNNEL);
  assert.equal(p.open().url, TUNNEL);
});

test('a direct socket that fails before opening moves the page to the tunnel', () => {
  const p = page();
  p.open().emit('error');
  assert.equal(p.open().url, TUNNEL);
});

test('a socket the page closes itself before it opens says nothing about the network', () => {
  const p = page();
  p.open().close();
  assert.equal(p.open().url, DIRECT);
});
