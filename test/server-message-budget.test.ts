import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import {
  SOCKET_MESSAGE_BURST,
  SOCKET_MESSAGES_PER_SECOND,
  SocketMessageBudget,
} from '../src/socket-message-budget.js';
import { startRelay, RelayClient, sleep } from './helpers/harness.js';

test('a socket may burst, then keeps the steady rate, and is refused past it', () => {
  const budget = new SocketMessageBudget(0);
  for (let i = 0; i < SOCKET_MESSAGE_BURST; i += 1) assert.equal(budget.take(0), true);
  assert.equal(budget.take(0), false, 'the burst is spent');

  // At the steady rate it never runs out.
  const budgetAtRate = new SocketMessageBudget(0);
  const stepMs = 1000 / SOCKET_MESSAGES_PER_SECOND;
  for (let i = 0; i < 10 * SOCKET_MESSAGES_PER_SECOND; i += 1) {
    assert.equal(budgetAtRate.take(i * stepMs), true);
  }

  // A page's real traffic (a few a second) is far below it, and a quiet
  // second refills what a burst after a stall used.
  const refilled = new SocketMessageBudget(0);
  for (let i = 0; i < SOCKET_MESSAGE_BURST; i += 1) refilled.take(0);
  assert.equal(refilled.take(1_000), true);
});

test('a socket flooding status requests is cut off, and the room keeps its audio', async () => {
  const relay = await startRelay();
  const clients: RelayClient[] = [];
  let raw: WebSocket | null = null;
  try {
    const singer = await RelayClient.connectAs(relay, 'singer', 'Singer');
    clients.push(singer);
    singer.send({ type: 'register', role: 'publisher', sampleRate: 48_000 });
    await singer.waitForType('registered');

    // A page asking for status at an ordinary pace is never cut.
    const page = await RelayClient.connect(relay);
    clients.push(page);
    for (let i = 0; i < 20; i += 1) page.send({ type: 'product-status-request' });

    // No authentication: any socket can send these.
    const flooder = new WebSocket(relay.wsUrl());
    raw = flooder;
    await new Promise((resolve, reject) => { flooder.once('open', resolve); flooder.once('error', reject); });
    const closed = new Promise<number>((resolve) => flooder.once('close', (code) => resolve(code)));
    const request = JSON.stringify({ type: 'product-status-request' });
    for (let i = 0; i < 5_000; i += 1) flooder.send(request);
    const code = await Promise.race([closed, sleep(5_000).then(() => -1)]);
    assert.notEqual(code, -1, 'the flooding socket is closed');

    const statusz = await fetch(relay.httpUrl('/statusz'));
    assert.equal(statusz.status, 200);
    assert.equal((await statusz.json()).source.micConnected, true, 'the room kept its Mic');

    // The well-behaved sockets still work.
    page.send({ type: 'session-status-request' });
    await page.waitForType('session-status');
    singer.send({ type: 'set-mix', micGainDb: 6 });
    await singer.waitFor((message) => message.type === 'mix-settings' && message.micGainDb === 6);

    await sleep(100);
    const lines = relay.stderr().match(/\[message-budget\][^\n]*/g) ?? [];
    assert.equal(lines.length, 1, 'one line for the cut socket');
    assert.match(lines[0], /\{"participant":null,"role":"unknown","suppressed":0\}/);
  } finally {
    raw?.terminate();
    for (const client of clients) client.close();
    await relay.stop();
  }
});
