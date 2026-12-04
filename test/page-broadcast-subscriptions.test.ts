import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { RelayClient, sleep, startRelay } from './helpers/harness.js';
import { playRoomSong, registerPlayback } from './support/client-commands.js';
import { functionCode, parseTypeScriptSource } from './support/source-contract.js';

const RATE = 48_000;

/** Waits until Relay has handled everything this client sent so far. */
async function settled(client: RelayClient) {
  const from = client.messages.length;
  client.send({ type: 'product-status-request' });
  await client.waitFor(
    (message) => message.type === 'product-status' && client.messages.indexOf(message) >= from,
  );
  return client.messages.length;
}

function typesSince(client: RelayClient, from: number) {
  return new Set(client.messages.slice(from).map((message) => String(message.type)));
}

async function playingRoom(server: Awaited<ReturnType<typeof startRelay>>) {
  const backing = await RelayClient.connectBacking(server);
  const publisher = await RelayClient.connectAs(server, 'singer', 'Singer');
  publisher.send({ type: 'register', role: 'publisher', sampleRate: RATE });
  await publisher.waitForType('registered');
  await registerPlayback(publisher, 'page-playback');
  await playRoomSong(publisher);
  const silence = Buffer.alloc(1_920);
  for (let frame = 0; frame < 25; frame += 1) {
    backing.sendPcm(silence);
    publisher.sendPcm(silence);
    await sleep(20);
  }
  await sleep(300);
  return [backing, publisher];
}

test('a page socket that subscribes gets only the broadcasts it named', async () => {
  const server = await startRelay();
  const clients: RelayClient[] = [];
  try {
    const subscribed = await RelayClient.connect(server);
    const reset = await RelayClient.connect(server);
    const everything = await RelayClient.connect(server);
    clients.push(subscribed, reset, everything);
    subscribed.send({ type: 'broadcast-subscribe', types: ['source-status'] });
    reset.send({ type: 'broadcast-subscribe', types: ['source-status'] });
    reset.send({ type: 'broadcast-subscribe', types: 'source-status' });
    const subscribedFrom = await settled(subscribed);
    const resetFrom = await settled(reset);
    const everythingFrom = await settled(everything);

    clients.push(...await playingRoom(server));

    const everythingTypes = typesSince(everything, everythingFrom);
    for (const type of ['source-status', 'youtube-timeline-status']) {
      assert.ok(everythingTypes.has(type), `a socket that never subscribed still gets ${type}`);
    }
    const resetTypes = typesSince(reset, resetFrom);
    assert.ok(
      resetTypes.has('youtube-timeline-status'),
      'a malformed subscription goes back to every broadcast',
    );
    assert.deepEqual(
      [...typesSince(subscribed, subscribedFrom)],
      ['source-status'],
      'only the named broadcast reaches a subscribed socket',
    );

    // Replies addressed to the socket are not broadcasts and still arrive.
    const beforeReply = subscribed.messages.length;
    subscribed.send({ type: 'youtube-timeline-request' });
    await subscribed.waitFor(
      (message) => message.type === 'youtube-timeline-status'
        && subscribed.messages.indexOf(message) >= beforeReply,
    );
  } finally {
    for (const client of clients) client.close();
    await server.stop();
  }
});

type Handler = { file: string; start: string; end: string };

type PageSubscription = {
  page: string;
  constant: string;
  handlerStart: string;
  /** null reads one complete named function, independent of its neighbours. */
  handlerEnd: string | null;
  /** Other readers on the same socket, such as a transport the page binds to it. */
  otherHandlers?: Handler[];
};

async function pageSource(file: string) {
  return (await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
}

function handledTypes(source: string, start: string, end: string | null, label: string) {
  let section: string;
  if (end === null) {
    section = functionCode(parseTypeScriptSource(new URL(`../public/${label}`, import.meta.url), source), start);
  } else {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `${label} keeps its socket message handler`);
    section = source.slice(from, to);
  }
  const types = new Set(
    [...section.matchAll(/message\??\.type [!=]== '([^']+)'/g)].map((match) => match[1]),
  );
  assert.ok(types.size > 0, `${label}: the handler's message types were not found`);
  return types;
}

const PAGES: PageSubscription[] = [
  {
    page: 'presence.js',
    constant: 'PRESENCE_BROADCAST_TYPES',
    handlerStart: 'function handleMessage(message) {',
    handlerEnd: 'function scheduleReconnect() {',
  },
  {
    page: 'live-status.js',
    constant: 'LIVE_STATUS_BROADCAST_TYPES',
    handlerStart: "next.addEventListener('message'",
    handlerEnd: "next.addEventListener('close'",
  },
  {
    page: 'timing-authority.js',
    constant: 'TIMING_AUTHORITY_BROADCAST_TYPES',
    handlerStart: 'function acceptSourceStatus(message) {',
    handlerEnd: 'function connect() {',
  },
  {
    page: 'youtube-sync.js',
    constant: 'YOUTUBE_SYNC_BROADCAST_TYPES',
    handlerStart: 'function handleServerMessage(message) {',
    handlerEnd: '// Every message type handleServerMessage reads',
  },
  {
    page: 'app.js',
    constant: 'PUBLISHER_BROADCAST_TYPES',
    handlerStart: 'handleServerMessage',
    handlerEnd: null,
    otherHandlers: [{
      file: 'audio-transport.js',
      start: 'observePublisherSocketMessage(socket, epoch, event) {',
      end: 'sendControlJson(payload) {',
    }],
  },
  {
    page: 'calibration-system-details.js',
    constant: 'CALIBRATION_DETAILS_BROADCAST_TYPES',
    handlerStart: "next.addEventListener('message'",
    handlerEnd: "next.addEventListener('close'",
  },
  {
    page: 'recorder.js',
    constant: 'RECORDER_BROADCAST_TYPES',
    handlerStart: "next.addEventListener('message'",
    handlerEnd: "next.addEventListener('close'",
  },
];

for (const { page, constant, handlerStart, handlerEnd, otherHandlers = [] } of PAGES) {
  test(`${page} subscribes to every message type its socket handlers read`, async () => {
    const source = await pageSource(page);
    const declared = source.match(new RegExp(`const ${constant} = \\[([^\\]]*)\\];`));
    assert.ok(declared, `${page} must declare ${constant}`);
    const named = new Set([...declared[1].matchAll(/'([^']+)'/g)].map((match) => match[1]));

    const handled = handledTypes(source, handlerStart, handlerEnd, page);
    for (const other of otherHandlers) {
      for (const type of handledTypes(await pageSource(other.file), other.start, other.end, other.file)) {
        handled.add(type);
      }
    }
    for (const type of handled) {
      assert.ok(named.has(type), `${page} reads ${type} but never subscribes to it`);
    }
    assert.match(
      source,
      new RegExp(`type: 'broadcast-subscribe', types: ${constant}`),
      `${page} sends its subscription on every new socket`,
    );
  });
}

test('system-details.js subscribes to exactly the snapshots its diagnostics read from the socket', async () => {
  const source = await pageSource('system-details.js');
  const declared = source.match(/const DIAGNOSTICS_BROADCAST_TYPES = \[([^\]]*)\];/);
  assert.ok(declared, 'system-details.js must declare DIAGNOSTICS_BROADCAST_TYPES');
  const named = new Set([...declared[1].matchAll(/'([^']+)'/g)].map((match) => match[1]));
  // Snapshots the page fills itself (readiness over HTTP, playback-client from
  // page events) never come from the socket.
  const local = new Set([...source.matchAll(/snapshots\.set\('([^']+)'/g)].map((match) => match[1]));
  const read = new Set([...source.matchAll(/snapshots\.get\('([^']+)'\)/g)].map((match) => match[1]));
  const fromSocket = [...read].filter((type) => !local.has(type) || type === 'product-status').sort();
  assert.deepEqual([...named].sort(), fromSocket);
  assert.match(source, /type: 'broadcast-subscribe', types: DIAGNOSTICS_BROADCAST_TYPES/,
    'system-details.js sends its subscription on every new socket');
});
