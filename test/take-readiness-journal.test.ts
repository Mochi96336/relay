import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TakeReadinessJournal } from '../src/take-readiness-journal.js';
import { RelayClient, sleep, startRelay } from './helpers/harness.js';

test('readiness is journaled when it changes, with how long the last answer stood', () => {
  const journal = new TakeReadinessJournal();
  assert.deepEqual(journal.note('mix-not-active', 1000),
    { canStart: false, reason: 'mix-not-active', previousReason: null, previousMs: null });
  assert.equal(journal.note('mix-not-active', 5000), null);
  assert.deepEqual(journal.note(null, 9000.4),
    { canStart: true, reason: null, previousReason: 'mix-not-active', previousMs: 8000 });
  assert.equal(journal.note(null, 9500), null);
  assert.deepEqual(journal.note('take-active', 10_000.4),
    { canStart: false, reason: 'take-active', previousReason: null, previousMs: 1000 });
});

test('a refused recording leaves its reason and who asked in the journal', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-journal-'));
  const server = await startRelay({ RELAY_TAKE_DIR: directory });
  const client = await RelayClient.connectAs(server, 'journal-listener', 'Listener');
  try {
    client.send({ type: 'start-take' });
    const rejected = await client.waitForType('take-command-rejected');
    const lines = (name: string) => server.stderr().split('\n').filter((line) => line.startsWith(`[${name}] `))
      .map((line) => JSON.parse(line.slice(name.length + 3)));
    const [command] = lines('take-command');
    assert.equal(command.command, 'start');
    assert.equal(command.accepted, false);
    assert.equal(command.reason, rejected.reason);
    assert.equal(command.participant.nickname, 'Listener');
    // The first readiness comes with the room's first status refresh.
    for (let i = 0; i < 100 && lines('take-readiness').length === 0; i++) await sleep(20);
    const [readiness] = lines('take-readiness');
    assert.equal(readiness.canStart, false);
    assert.equal(readiness.reason, rejected.reason);
  } finally {
    client.close();
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
