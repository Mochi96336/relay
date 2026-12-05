import assert from 'node:assert/strict';
import test from 'node:test';

type Listener = (event: { data: unknown }) => void;

class FakeSocket {
  sent: string[] = [];
  private listeners = new Set<Listener>();
  addEventListener(_type: 'message', listener: Listener) { this.listeners.add(listener); }
  removeEventListener(_type: 'message', listener: Listener) { this.listeners.delete(listener); }
  send(data: string) { this.sent.push(data); }
  receive(message: unknown) {
    for (const listener of [...this.listeners]) listener({ data: JSON.stringify(message) });
  }
  get listening() { return this.listeners.size; }
}

let instance = 0;

/** A fresh copy of the helper, as one page load serving `build` would run it. */
async function loadPage(build: string | null) {
  const announced: CustomEvent[] = [];
  Object.assign(globalThis, {
    document: {
      querySelector: (selector: string) => (selector === 'meta[name="relay-build"]' && build
        ? { getAttribute: (name: string) => (name === 'content' ? build : null) }
        : null),
    },
    window: {
      relayParticipantId: 'participant-a',
      relayParticipantCapability: 'capability-a',
      relayNickname: 'Alice',
      dispatchEvent: (event: CustomEvent) => announced.push(event),
    },
  });
  const url = new URL('../public/participant-auth.js', import.meta.url);
  url.search = `?page=${++instance}`;
  const helper = await import(url.href);
  return { helper, announced };
}

test('a page reports the build it was served with and stays quiet when Relay matches', async () => {
  const { helper, announced } = await loadPage('aaaaaaaaaaaa');
  const socket = new FakeSocket();
  assert.equal(helper.sendParticipantAuthentication(socket), true);
  assert.deepEqual(JSON.parse(socket.sent[0]!), {
    type: 'participant-authenticate',
    participantId: 'participant-a',
    capability: 'capability-a',
    nickname: 'Alice',
    build: 'aaaaaaaaaaaa',
  });

  socket.receive({ type: 'session-status' });
  assert.equal(socket.listening, 1, 'other messages do not end the watch');
  socket.receive({ type: 'participant-authenticated', participantId: 'participant-a', build: 'aaaaaaaaaaaa' });
  assert.equal(socket.listening, 0, 'one acknowledgement answers the question');
  assert.equal(announced.length, 0);
});

test('a page left open across an update announces it once, however many sockets reconnect', async () => {
  const { helper, announced } = await loadPage('aaaaaaaaaaaa');
  const sockets = [new FakeSocket(), new FakeSocket(), new FakeSocket()];
  for (const socket of sockets) helper.sendParticipantAuthentication(socket);
  for (const socket of sockets) {
    socket.receive({ type: 'participant-authenticated', participantId: 'participant-a', build: 'bbbbbbbbbbbb' });
  }
  assert.equal(announced.length, 1);
  assert.equal(announced[0]!.type, 'relay-page-outdated');
  assert.deepEqual(announced[0]!.detail, { pageBuild: 'aaaaaaaaaaaa', relayBuild: 'bbbbbbbbbbbb' });

  const later = new FakeSocket();
  helper.sendParticipantAuthentication(later);
  later.receive({ type: 'participant-authenticated', participantId: 'participant-a', build: 'bbbbbbbbbbbb' });
  assert.equal(announced.length, 1, 'the same build is not announced again on a reconnect');
});

test('a Relay rolled back to the page build takes the announcement back', async () => {
  const { helper, announced } = await loadPage('aaaaaaaaaaaa');
  const page = (globalThis as any).window;
  for (const build of ['aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'aaaaaaaaaaaa']) {
    const socket = new FakeSocket();
    helper.sendParticipantAuthentication(socket);
    socket.receive({ type: 'participant-authenticated', participantId: 'participant-a', build });
  }
  assert.deepEqual(announced.map((event) => event.type), ['relay-page-outdated', 'relay-page-current']);
  assert.equal(page.relayPageOutdated, null, 'a notice loading later shows nothing');

  // Updated again, past the page: announced again.
  const socket = new FakeSocket();
  helper.sendParticipantAuthentication(socket);
  socket.receive({ type: 'participant-authenticated', participantId: 'participant-a', build: 'cccccccccccc' });
  assert.equal(announced.at(-1)!.type, 'relay-page-outdated');
  assert.deepEqual(page.relayPageOutdated, { pageBuild: 'aaaaaaaaaaaa', relayBuild: 'cccccccccccc' });
});

test('the notice hides when the Relay is back on the page build', async () => {
  const listeners = new Map<string, () => void>();
  const notice = { hidden: false };
  Object.assign(globalThis, {
    window: { addEventListener: (type: string, listener: () => void) => listeners.set(type, listener) },
    document: {
      body: { dataset: {} },
      querySelector: (selector: string) => (selector === '#update-notice' ? notice : null),
    },
  });
  const url = new URL('../public/update-notice.js', import.meta.url);
  url.search = `?page=${++instance}`;
  await import(url.href);
  listeners.get('relay-page-current')!();
  assert.equal(notice.hidden, true);
});

test('a Relay that sends no build, or a page served without one, compares nothing', async () => {
  const { helper, announced } = await loadPage('aaaaaaaaaaaa');
  const socket = new FakeSocket();
  helper.sendParticipantAuthentication(socket);
  socket.receive({ type: 'participant-authenticated', participantId: 'participant-a' });
  assert.equal(announced.length, 0);

  const unbuilt = await loadPage(null);
  const plain = new FakeSocket();
  unbuilt.helper.sendParticipantAuthentication(plain);
  assert.equal('build' in JSON.parse(plain.sent[0]!), false);
  assert.equal(plain.listening, 0);
});

test('an update announced before the notice loaded is still shown', async () => {
  const { helper, announced } = await loadPage('aaaaaaaaaaaa');
  const socket = new FakeSocket();
  helper.sendParticipantAuthentication(socket);
  socket.receive({ type: 'participant-authenticated', build: 'bbbbbbbbbbbb' });
  assert.equal(announced.length, 1);
  const page = (globalThis as any).window;
  assert.deepEqual(page.relayPageOutdated, { pageBuild: 'aaaaaaaaaaaa', relayBuild: 'bbbbbbbbbbbb' },
    'kept for a listener that loads after the one announcement');

  // update-notice.js, loading late, reads it.
  const notice = { hidden: true };
  const localFileNote = { hidden: true };
  Object.assign(page, { addEventListener() {} });
  Object.assign(globalThis, {
    document: {
      body: { dataset: { localFile: 'on' } },
      querySelector: (selector: string) => ({
        '#update-notice': notice,
        '#update-notice-reload': null,
        '#update-notice-local-file': localFileNote,
      } as Record<string, unknown>)[selector] ?? null,
    },
  });
  const url = new URL('../public/update-notice.js', import.meta.url);
  url.search = `?page=${++instance}`;
  await import(url.href);
  assert.equal(notice.hidden, false);
  assert.equal(localFileNote.hidden, false, 'with a local file open, the notice says the file closes');
});

test('the notice says a reload closes the local file, in both languages', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const i18n = await readFile(new URL('../public/i18n.js', import.meta.url), 'utf8');
  const notice = html.slice(html.indexOf('<div id="update-notice"'), html.indexOf('</div>', html.indexOf('<div id="update-notice"')));
  assert.match(notice, /<span id="update-notice-local-file" data-i18n="update\.localFile" hidden>/);
  assert.equal(i18n.match(/'update\.localFile': /g)?.length, 2);
});
