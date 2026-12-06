import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TakeController } from '../src/take-controller.js';
import {
  type RemovedTake,
  prepareTakeStorage,
  pruneTakeArtifacts,
  takeStorageBudget,
  type TakeStoragePolicy,
} from '../src/take-storage.js';

const TAKE_1 = '11111111-1111-4111-8111-111111111111';
const TAKE_2 = '22222222-2222-4222-8222-222222222222';
const TAKE_3 = '33333333-3333-4333-8333-333333333333';
const TAKE_4 = '44444444-4444-4444-8444-444444444444';

const policy: TakeStoragePolicy = {
  maxBytes: 150,
  maxAgeMs: 10_000,
  minFreeBytes: 0,
};

async function setMtime(filePath: string, mtimeMs: number) {
  const when = new Date(mtimeMs);
  await utimes(filePath, when, when);
}

test('Take storage preparation removes partials and prunes WAV/metadata as one artifact', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-storage-'));
  const nowMs = Date.now();
  try {
    await writeFile(path.join(directory, `${TAKE_1}.wav.part`), 'partial');
    await writeFile(path.join(directory, `${TAKE_1}.json.part`), 'partial metadata');
    await writeFile(path.join(directory, 'notes.wav.part'), 'leave me alone');
    await writeFile(path.join(directory, `${TAKE_4}.json`), '{}');

    for (const [takeId, ageMs] of [
      [TAKE_1, 30_000],
      [TAKE_2, 5_000],
      [TAKE_3, 1_000],
    ] as const) {
      const filePath = path.join(directory, `${takeId}.wav`);
      await writeFile(filePath, Buffer.alloc(100));
      await writeFile(path.join(directory, `${takeId}.json`), '{}');
      await setMtime(filePath, nowMs - ageMs);
    }

    const prepared = prepareTakeStorage(directory, policy, nowMs);
    assert.equal(prepared.removedPartialFiles, 2);
    assert.equal(prepared.removedArtifactFiles, 2);
    assert.equal(prepared.removedMetadataFiles, 3);
    assert.deepEqual(
      prepared.removedTakes.map(({ takeId, reason, sizeBytes }) => ({ takeId, reason, sizeBytes }))
        .sort((a, b) => a.takeId.localeCompare(b.takeId)),
      [
        { takeId: TAKE_1, reason: 'age', sizeBytes: 100 },
        { takeId: TAKE_2, reason: 'budget', sizeBytes: 100 },
      ],
      'which Takes went, and which limit each passed',
    );
    assert.ok(prepared.maxTakeDataBytes > 0);

    const names = await readdir(directory);
    assert.equal(names.includes(`${TAKE_1}.wav.part`), false);
    assert.equal(names.includes(`${TAKE_1}.json.part`), false);
    assert.equal(names.includes('notes.wav.part'), true);
    assert.equal(names.includes(`${TAKE_1}.wav`), false);
    assert.equal(names.includes(`${TAKE_1}.json`), false);
    assert.equal(names.includes(`${TAKE_2}.wav`), false);
    assert.equal(names.includes(`${TAKE_2}.json`), false);
    assert.equal(names.includes(`${TAKE_3}.wav`), true);
    assert.equal(names.includes(`${TAKE_3}.json`), true);
    assert.equal(names.includes(`${TAKE_4}.json`), false, 'orphan metadata should be removed');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('asynchronous retention never removes the currently preserved Take or its metadata', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-retention-'));
  try {
    for (const takeId of [TAKE_1, TAKE_2]) {
      await writeFile(path.join(directory, `${takeId}.wav`), Buffer.alloc(100));
      await writeFile(path.join(directory, `${takeId}.json`), '{}');
    }

    const result = await pruneTakeArtifacts(
      directory,
      { maxBytes: 50, maxAgeMs: 1, minFreeBytes: 0 },
      `${TAKE_2}.wav`,
      Date.now() + 10_000,
    );

    assert.equal(result.removedFiles, 1);
    assert.equal(result.removedMetadataFiles, 1);
    assert.deepEqual(result.removedTakes.map(({ takeId, reason }) => ({ takeId, reason })), [{ takeId: TAKE_1, reason: 'age' }]);
    const names = await readdir(directory);
    assert.equal(names.includes(`${TAKE_1}.wav`), false);
    assert.equal(names.includes(`${TAKE_1}.json`), false);
    assert.equal(names.includes(`${TAKE_2}.wav`), true);
    assert.equal(names.includes(`${TAKE_2}.json`), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('asynchronous retention freezes the finalized WAV namespace before yielding', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-retention-snapshot-'));
  try {
    await writeFile(path.join(directory, `${TAKE_1}.wav`), Buffer.alloc(100));
    await writeFile(path.join(directory, `${TAKE_1}.json`), '{}');

    const pruning = pruneTakeArtifacts(
      directory,
      { maxBytes: 50, maxAgeMs: 0, minFreeBytes: 0 },
      `${TAKE_1}.wav`,
    );

    // A later Take can finish as soon as prune yields. It must not enter the
    // already-planned retention pass just because the filesystem scan resumed
    // after that publication.
    writeFileSync(path.join(directory, `${TAKE_2}.wav`), Buffer.alloc(100));
    writeFileSync(path.join(directory, `${TAKE_2}.json`), '{}');

    const result = await pruning;
    assert.equal(result.removedFiles, 0);
    assert.equal(result.removedMetadataFiles, 0);

    const names = await readdir(directory);
    assert.equal(names.includes(`${TAKE_1}.wav`), true);
    assert.equal(names.includes(`${TAKE_1}.json`), true);
    assert.equal(names.includes(`${TAKE_2}.wav`), true);
    assert.equal(names.includes(`${TAKE_2}.json`), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Take storage refuses a new recording when the configured free-space reserve cannot be met', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-reserve-'));
  try {
    assert.throws(
      () => takeStorageBudget(directory, {
        maxBytes: 0,
        maxAgeMs: 0,
        minFreeBytes: Number.MAX_SAFE_INTEGER,
      }),
      /free-space reserve/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

/**
 * Retention deletes a Take for good. Two reference Takes kept for an A/B
 * listen aged out on 2026-12-06 with no line in the journal; only their
 * stems were logged.
 */
test('the Take controller reports each Take retention removes', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-retention-log-'));
  try {
    const nowMs = Date.now();
    const old = path.join(directory, `${TAKE_1}.wav`);
    await writeFile(old, Buffer.alloc(100));
    await setMtime(old, nowMs - 8 * 86_400_000);
    await writeFile(path.join(directory, `${TAKE_2}.wav`), Buffer.alloc(100));

    const reported: RemovedTake[] = [];
    const controller = new TakeController({
      directory,
      sampleRate: 48_000,
      storagePolicy: { maxBytes: 0, maxAgeMs: 7 * 86_400_000, minFreeBytes: 0 },
      onStorageError: (error) => { throw error; },
      onTakesRemoved: (removed) => reported.push(...removed),
    });
    assert.deepEqual(reported.map(({ takeId, reason, sizeBytes }) => ({ takeId, reason, sizeBytes })), [
      { takeId: TAKE_1, reason: 'age', sizeBytes: 100 },
    ]);
    await controller.shutdown();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
