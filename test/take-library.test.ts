import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TakeLibrary } from '../src/take-library.js';
import type { TakeRecord } from '../src/take-session.js';
import { wav } from './support/take-wav.js';

const TAKE_1 = '11111111-1111-4111-8111-111111111111';
const TAKE_2 = '22222222-2222-4222-8222-222222222222';

test('TakeLibrary recovers a legacy WAV into durable metadata', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-library-legacy-'));
  const endedAtMs = Date.now() - 5_000;
  try {
    const wavPath = path.join(directory, `${TAKE_1}.wav`);
    await writeFile(wavPath, wav());
    await utimes(wavPath, new Date(endedAtMs), new Date(endedAtMs));

    const library = new TakeLibrary({ directory });
    library.prepare();
    const entries = library.list();

    assert.equal(entries.length, 1);
    assert.equal(entries[0].takeId, TAKE_1);
    assert.equal(entries[0].recovered, true);
    assert.equal(entries[0].song, null);
    assert.equal(entries[0].startedByParticipantId, null);
    assert.equal(entries[0].mixSampleRange, null);
    assert.equal(entries[0].artifact.durationMs, 100);
    assert.equal(entries[0].artifact.url, `/takes/${TAKE_1}.wav`);
    assert.ok(Math.abs(entries[0].endedAtMs - endedAtMs) < 10);
    assert.ok((await readdir(directory)).includes(`${TAKE_1}.json`));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('TakeLibrary preserves finalized Take metadata across a new instance', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-library-persist-'));
  try {
    await writeFile(path.join(directory, `${TAKE_2}.wav`), wav());
    const take: TakeRecord = {
      takeId: TAKE_2,
      lifecycle: 'ready',
      startedAtMs: 1_000,
      endedAtMs: 1_100,
      startedByParticipantId: 'participant-a',
      stoppedByParticipantId: 'participant-b',
      stopReason: 'user',
      song: {
        videoId: 'video-a',
        revision: 3,
        state: 1,
        serverTime: 12,
        playbackRate: 1,
      },
      artifact: {
        fileName: `${TAKE_2}.wav`,
        url: `/takes/${TAKE_2}.wav`,
        mimeType: 'audio/wav',
        sizeBytes: wav().byteLength,
        sampleRate: 48_000,
        channels: 1,
        bitsPerSample: 16,
        sampleCount: 4_800,
        durationMs: 100,
      },
      mixSampleRange: {
        generation: 7,
        startSampleIndex: 9_600,
        endSampleIndex: 14_400,
        sampleCount: 4_800,
      },
      quality: null,
      error: null,
    };

    await new TakeLibrary({ directory }).record(take);
    const entry = new TakeLibrary({ directory }).get(TAKE_2);

    assert.ok(entry);
    assert.equal(entry.recovered, false);
    assert.equal(entry.startedByParticipantId, 'participant-a');
    assert.equal(entry.stoppedByParticipantId, 'participant-b');
    assert.equal(entry.song?.videoId, 'video-a');
    assert.deepEqual(entry.mixSampleRange, take.mixSampleRange);
    const sidecar = JSON.parse(await readFile(path.join(directory, `${TAKE_2}.json`), 'utf8'));
    assert.equal(sidecar.version, 1);
    assert.deepEqual(sidecar.take.mixSampleRange, take.mixSampleRange);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('TakeLibrary reads v1 sidecars written before mix sample positions existed', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-library-v1-'));
  try {
    const bytes = wav();
    await writeFile(path.join(directory, `${TAKE_1}.wav`), bytes);
    await writeFile(path.join(directory, `${TAKE_1}.json`), `${JSON.stringify({
      version: 1,
      take: {
        takeId: TAKE_1,
        startedAtMs: 1_000,
        endedAtMs: 1_100,
        startedByParticipantId: 'participant-a',
        stoppedByParticipantId: 'participant-a',
        stopReason: 'user',
        song: null,
        artifact: {
          fileName: `${TAKE_1}.wav`,
          url: `/takes/${TAKE_1}.wav`,
          mimeType: 'audio/wav',
          sizeBytes: bytes.byteLength,
          sampleRate: 48_000,
          channels: 1,
          bitsPerSample: 16,
          sampleCount: 4_800,
          durationMs: 100,
        },
        quality: null,
        recovered: false,
      },
    })}\n`);

    const entry = new TakeLibrary({ directory }).get(TAKE_1);

    assert.ok(entry, 'old v1 metadata remains readable after the schema extension');
    assert.equal(entry.takeId, TAKE_1);
    assert.equal(entry.recovered, false, 'valid old metadata must not be replaced by legacy WAV recovery');
    assert.equal(entry.startedByParticipantId, 'participant-a');
    assert.equal(entry.mixSampleRange, null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('TakeLibrary revokes authoritative sample metadata when the WAV no longer matches it', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-library-mismatch-'));
  try {
    const wavPath = path.join(directory, `${TAKE_2}.wav`);
    await writeFile(wavPath, wav());
    const take: TakeRecord = {
      takeId: TAKE_2,
      lifecycle: 'ready',
      startedAtMs: 1_000,
      endedAtMs: 1_100,
      startedByParticipantId: 'participant-a',
      stoppedByParticipantId: 'participant-a',
      stopReason: 'user',
      song: {
        videoId: 'video-a',
        revision: 3,
        state: 1,
        serverTime: 12,
        playbackRate: 1,
      },
      artifact: {
        fileName: `${TAKE_2}.wav`,
        url: `/takes/${TAKE_2}.wav`,
        mimeType: 'audio/wav',
        sizeBytes: wav().byteLength,
        sampleRate: 48_000,
        channels: 1,
        bitsPerSample: 16,
        sampleCount: 4_800,
        durationMs: 100,
      },
      mixSampleRange: {
        generation: 7,
        startSampleIndex: 9_600,
        endSampleIndex: 14_400,
        sampleCount: 4_800,
      },
      quality: null,
      error: null,
    };
    await new TakeLibrary({ directory }).record(take);

    await writeFile(wavPath, wav(48_000, 2_400));
    const entry = new TakeLibrary({ directory }).get(TAKE_2);

    assert.ok(entry, 'the valid WAV remains recoverable after sidecar/WAV divergence');
    assert.equal(entry.recovered, true, 'mismatched authoritative metadata must be replaced by WAV recovery');
    assert.equal(entry.artifact.sampleCount, 2_400);
    assert.equal(entry.mixSampleRange, null, 'recovery cannot invent the lost authoritative mix range');
    assert.equal(entry.startedByParticipantId, null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a WAV whose header broke keeps its metadata, and pairs with it again once repaired', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-library-broken-header-'));
  try {
    const wavPath = path.join(directory, `${TAKE_2}.wav`);
    const audio = wav();
    await writeFile(wavPath, audio);
    await new TakeLibrary({ directory }).record({
      takeId: TAKE_2,
      lifecycle: 'ready',
      startedAtMs: 1_000,
      endedAtMs: 1_100,
      startedByParticipantId: 'participant-a',
      stoppedByParticipantId: 'participant-a',
      stopReason: 'user',
      song: { videoId: 'video-a', revision: 1, state: 1, serverTime: 0, playbackRate: 1 },
      artifact: {
        fileName: `${TAKE_2}.wav`,
        url: `/takes/${TAKE_2}.wav`,
        mimeType: 'audio/wav',
        sizeBytes: audio.byteLength,
        sampleRate: 48_000,
        channels: 1,
        bitsPerSample: 16,
        sampleCount: 4_800,
        durationMs: 100,
      },
      mixSampleRange: null,
      quality: null,
      error: null,
    });

    const broken = Buffer.from(audio);
    broken.write('XXXX', 0, 'ascii');
    await writeFile(wavPath, broken);
    const library = new TakeLibrary({ directory });
    library.prepare();
    assert.equal(library.list().length, 0, 'an unreadable WAV is not listed');
    assert.ok((await readdir(directory)).includes(`${TAKE_2}.json`), 'its metadata is kept');

    await writeFile(wavPath, audio);
    library.prepare();
    const entry = library.get(TAKE_2);
    assert.ok(entry);
    assert.equal(entry.recovered, false);
    assert.equal(entry.startedByParticipantId, 'participant-a');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
