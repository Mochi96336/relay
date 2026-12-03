import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TakeController, takeVoiced } from '../src/take-controller.js';
import { takeSongSnapshotFromRoom } from '../src/take-song-snapshot.js';

const ORPHAN_TAKE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOUNDARY = { generation: 1, firstSampleIndex: 0 } as const;

const VOICE_ONLY_SONG = {
  videoId: null,
  revision: null,
  state: null,
  serverTime: null,
  playbackRate: null,
} as const;

async function settleStorageMaintenance(controller: TakeController) {
  // Finalization intentionally schedules retention after publishing the ready
  // lifecycle. Tests that delete their temporary Take directory must wait for
  // that maintenance chain rather than racing it during teardown.
  await (controller as unknown as { pruneChain: Promise<void> }).pruneChain;
}

test('TakeController prepares storage at startup and removes an orphan partial', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-controller-boot-'));
  try {
    await writeFile(path.join(directory, `${ORPHAN_TAKE}.wav.part`), 'partial');

    new TakeController({
      directory,
      sampleRate: 48_000,
      storagePolicy: { maxBytes: 0, maxAgeMs: 0, minFreeBytes: 0 },
      onStorageError: () => {},
    });

    assert.equal((await readdir(directory)).includes(`${ORPHAN_TAKE}.wav.part`), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('TakeController rejects Start without entering a failed Take when storage reserve is unavailable', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-controller-storage-'));
  try {
    const controller = new TakeController({
      directory,
      sampleRate: 48_000,
      storagePolicy: {
        maxBytes: 0,
        maxAgeMs: 0,
        minFreeBytes: Number.MAX_SAFE_INTEGER,
      },
      onStorageError: () => {},
    });

    const result = controller.start('participant-a', {
      videoId: 'video-a',
      revision: 1,
      state: 1,
      serverTime: 10,
      playbackRate: 1,
    }, BOUNDARY, 100);

    assert.deepEqual(result, { ok: false, reason: 'storage-unavailable' });
    assert.equal(controller.lifecycle, 'idle');
    assert.equal(controller.recordingTakeId, null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('TakeController publishes product-shaped finalized history beside lifecycle status', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-controller-history-'));
  try {
    let resolveReady: (() => void) | null = null;
    let readyHistory: readonly { takeId: string }[] = [];
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const controller = new TakeController({
      directory,
      sampleRate: 48_000,
      storagePolicy: { maxBytes: 0, maxAgeMs: 0, minFreeBytes: 0 },
      onStorageError: (error) => { throw error; },
      onChange: (status) => {
        if (status.lifecycle === 'ready') {
          readyHistory = status.history;
          resolveReady?.();
        }
      },
    });

    const started = controller.start('participant-a', VOICE_ONLY_SONG, BOUNDARY, 1_000);
    assert.equal(started.ok, true);
    if (!started.ok) return;

    const stopped = controller.stop(started.takeId, 'participant-a', BOUNDARY, 'user', 1_100);
    assert.equal(stopped.ok, true);
    await ready;
    await settleStorageMaintenance(controller);

    assert.deepEqual(readyHistory.map((entry) => entry.takeId), [started.takeId]);
    const productEntry = controller.statusPayload().history[0];
    assert.equal(productEntry.takeId, started.takeId);
    assert.equal(productEntry.endedAtMs, 1_100);
    assert.equal(productEntry.songVideoId, null);
    assert.deepEqual(
      Object.keys(productEntry).sort(),
      ['artifact', 'endedAtMs', 'localFileTitle', 'qualityVerdict', 'recovered', 'songTitle', 'songVideoId', 'takeId', 'voiced'].sort(),
      'browser history must be a deliberate product DTO rather than the durable metadata schema',
    );
    assert.deepEqual(Object.keys(productEntry.artifact).sort(), ['durationMs', 'url'].sort());
    assert.equal('startedByParticipantId' in productEntry, false);
    assert.equal('stoppedByParticipantId' in productEntry, false);
    assert.equal('stopReason' in productEntry, false);
    assert.equal('quality' in productEntry, false);

    const history = controller.listHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].takeId, started.takeId);
    assert.equal(history[0].recovered, false);
    assert.equal(history[0].startedByParticipantId, 'participant-a');
    assert.equal(history[0].endedAtMs, 1_100);
    assert.ok((await readdir(directory)).includes(`${started.takeId}.json`));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('current Take lifecycle can advance while durable history retains prior Takes', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-controller-boundary-'));
  try {
    let resolveReady: (() => void) | null = null;
    const controller = new TakeController({
      directory,
      sampleRate: 48_000,
      storagePolicy: { maxBytes: 0, maxAgeMs: 0, minFreeBytes: 0 },
      onStorageError: (error) => { throw error; },
      onChange: (status) => {
        if (status.lifecycle === 'ready') resolveReady?.();
      },
    });

    async function finalize(actor: string, startedAtMs: number, endedAtMs: number, generation: number) {
      const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
      const boundary = { generation, firstSampleIndex: 0 };
      const started = controller.start(actor, VOICE_ONLY_SONG, boundary, startedAtMs);
      assert.equal(started.ok, true);
      if (!started.ok) throw new Error('Take unexpectedly failed to start.');
      assert.equal(controller.stop(started.takeId, actor, boundary, 'user', endedAtMs).ok, true);
      await ready;
      resolveReady = null;
      await settleStorageMaintenance(controller);
      return started.takeId;
    }

    const firstTakeId = await finalize('participant-a', 1_000, 1_100, 1);
    assert.equal(controller.statusPayload().take?.takeId, firstTakeId);

    const secondTakeId = await finalize('participant-b', 2_000, 2_100, 2);
    const current = controller.statusPayload();
    assert.equal(current.take?.takeId, secondTakeId,
      'TakeSession remains the single current lifecycle authority');
    assert.notEqual(current.take?.takeId, firstTakeId);
    assert.deepEqual(
      current.history.map((entry) => entry.takeId),
      [secondTakeId, firstTakeId],
      'status carries the product history snapshot without replacing current lifecycle authority',
    );

    const history = controller.listHistory();
    assert.deepEqual(
      history.map((entry) => entry.takeId),
      [secondTakeId, firstTakeId],
      'TakeLibrary owns durable multi-recording history independently of current lifecycle state',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('status delivery reads cached Take history instead of scanning storage', async () => {
  const source = await readFile(new URL('../src/take-controller.ts', import.meta.url), 'utf8');
  const statusStart = source.indexOf('statusPayload(): TakeControllerStatusPayload');
  const listStart = source.indexOf('\n  listHistory()', statusStart);
  assert.ok(statusStart >= 0 && listStart > statusStart);
  const statusMethod = source.slice(statusStart, listStart);

  assert.match(statusMethod, /history: this\.historyCache/);
  assert.doesNotMatch(statusMethod, /library\.list|readdir|readFile/,
    'normal product/status updates must not rescan Take metadata on disk');
  assert.match(source, /if \(this\.replaceHistoryItems\(await this\.library\.listAsync\(\)\)\) this\.emitChange\(\)/,
    'retention must publish a new snapshot when it removes or changes visible Takes');
  const pruneStart = source.indexOf('private scheduleRetentionPrune()');
  const pruneEnd = source.indexOf('\n  private ', pruneStart + 1);
  assert.doesNotMatch(source.slice(pruneStart, pruneEnd), /refreshHistoryCache\(\)|library\.list\(\)/,
    'the refresh after every recording must not block the live room on a synchronous rescan');
});

test('a local file heard during the Take is kept through a restart; one left silent is not', async () => {
  const { TakeLibrary } = await import('../src/take-library.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-controller-local-file-'));
  try {
    let resolveReady: (() => void) | null = null;
    let ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const controller = new TakeController({
      directory,
      sampleRate: 48_000,
      storagePolicy: { maxBytes: 0, maxAgeMs: 0, minFreeBytes: 0 },
      onStorageError: (error) => { throw error; },
      onChange: (status) => { if (status.lifecycle === 'ready') resolveReady?.(); },
    });
    const loaded = { ...VOICE_ONLY_SONG, localFile: { title: 'audit', heard: false } };

    // Loaded at Start, started during the recording.
    const heard = controller.start('participant-a', loaded, BOUNDARY, 1_000);
    assert.equal(heard.ok, true);
    if (!heard.ok) return;
    assert.equal(controller.noteLocalFileHeard('audit'), true);
    controller.stop(heard.takeId, 'participant-a', BOUNDARY, 'user', 1_100);
    await ready;
    await settleStorageMaintenance(controller);
    assert.equal(controller.noteLocalFileHeard('audit'), false, 'no Take is recording');

    // Loaded and never played.
    ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const silent = controller.start('participant-a', loaded, BOUNDARY, 2_000);
    assert.equal(silent.ok, true);
    if (!silent.ok) return;
    controller.stop(silent.takeId, 'participant-a', BOUNDARY, 'user', 2_100);
    await ready;
    await settleStorageMaintenance(controller);

    const byId = new Map(controller.statusPayload().history.map((entry) => [entry.takeId, entry]));
    assert.equal(byId.get(heard.takeId)?.localFileTitle, 'audit');
    assert.equal(byId.get(silent.takeId)?.localFileTitle, null);

    const library = new TakeLibrary({ directory });
    library.prepare();
    const reread = new Map(library.list().map((entry) => [entry.takeId, entry]));
    assert.deepEqual(reread.get(heard.takeId)?.song?.localFile, { title: 'audit', heard: true });
    assert.deepEqual(reread.get(silent.takeId)?.song?.localFile, { title: 'audit', heard: false });
    assert.equal(reread.get(heard.takeId)?.song?.videoId, null, 'no videoId is made up for a local file');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the first local file actually heard names the Take, not the one waiting at Start', async () => {
  const { TakeLibrary } = await import('../src/take-library.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-controller-local-swap-'));
  try {
    let resolveReady: (() => void) | null = null;
    let ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const controller = new TakeController({
      directory,
      sampleRate: 48_000,
      storagePolicy: { maxBytes: 0, maxAgeMs: 0, minFreeBytes: 0 },
      onStorageError: (error) => { throw error; },
      onChange: (status) => { if (status.lifecycle === 'ready') resolveReady?.(); },
    });
    const loaded = { ...VOICE_ONLY_SONG, localFile: { title: 'audit', heard: false } };
    const record = async (atMs: number, heardTitles: string[]) => {
      ready = new Promise<void>((resolve) => { resolveReady = resolve; });
      const started = controller.start('participant-a', loaded, BOUNDARY, atMs);
      assert.equal(started.ok, true);
      if (!started.ok) throw new Error('not started');
      for (const title of heardTitles) controller.noteLocalFileHeard(title);
      controller.stop(started.takeId, 'participant-a', BOUNDARY, 'user', atMs + 100);
      await ready;
      await settleStorageMaintenance(controller);
      return started.takeId;
    };
    // audit waited paused at Start; on-air replaced it and was the one played.
    const swapped = await record(1_000, ['on-air']);
    // audit played first, then on-air: the Take stays audit's.
    const secondAfterFirst = await record(2_000, ['audit', 'on-air']);

    const byId = new Map(controller.statusPayload().history.map((entry) => [entry.takeId, entry]));
    assert.equal(byId.get(swapped)?.localFileTitle, 'on-air');
    assert.equal(byId.get(secondAfterFirst)?.localFileTitle, 'audit');
    const library = new TakeLibrary({ directory });
    library.prepare();
    const reread = new Map(library.list().map((entry) => [entry.takeId, entry]));
    assert.deepEqual(reread.get(swapped)?.song?.localFile, { title: 'on-air', heard: true });
    assert.deepEqual(reread.get(secondAfterFirst)?.song?.localFile, { title: 'audit', heard: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('history says a Take was the song alone only when the Mic count says so', () => {
  const quality = (evidence: Record<string, unknown>) => ({ evidence } as unknown as Parameters<typeof takeVoiced>[0]);
  assert.equal(takeVoiced(quality({ micExpectedSamples: 0 })), false);
  assert.equal(takeVoiced(quality({ micExpectedSamples: 0, secondaryAudibleSamples: 960 })), true);
  assert.equal(takeVoiced(quality({ micExpectedSamples: 960 })), true);
  assert.equal(takeVoiced(quality({})), null, 'a Take from before the count');
  assert.equal(takeVoiced(null), null);
});

test('the Take snapshot keeps the room video title, and none without a video', () => {
  const room = { videoId: 'paecvB1-uPE', revision: 3, state: 1, serverTime: 1, playbackRate: 1 };
  assert.equal(takeSongSnapshotFromRoom({ ...room, videoTitle: 'Song A' }).title, 'Song A');
  assert.equal(takeSongSnapshotFromRoom({ ...room, videoTitle: null }).title, null);
  assert.equal('title' in takeSongSnapshotFromRoom({ videoId: null, videoTitle: 'stale' }), false);
});

test('a Take keeps its song title and Mic count through a restart', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-controller-labels-'));
  try {
    let resolveReady: (() => void) | null = null;
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const options = {
      directory,
      sampleRate: 48_000,
      storagePolicy: { maxBytes: 0, maxAgeMs: 0, minFreeBytes: 0 },
      onStorageError: (error: unknown) => { throw error; },
    };
    const controller = new TakeController({
      ...options,
      onChange: (status) => { if (status.lifecycle === 'ready') resolveReady?.(); },
    });
    const song = { videoId: 'paecvB1-uPE', revision: 3, state: 1, serverTime: 1, playbackRate: 1, title: 'Song A' };
    // No frame had a Mic up: the song alone.
    const started = controller.start('participant-a', song, BOUNDARY, 1_000);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    controller.stop(started.takeId, 'participant-a', BOUNDARY, 'user', 1_100);
    await ready;
    await settleStorageMaintenance(controller);

    const restarted = new TakeController(options);
    const entry = restarted.statusPayload().history.find((item) => item.takeId === started.takeId);
    assert.equal(entry?.songTitle, 'Song A');
    assert.equal(entry?.voiced, false);
    await settleStorageMaintenance(restarted);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
