import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AudioSession } from '../src/audio-session.js';
import { TakeController } from '../src/take-controller.js';
import type { TakeQualityFrameState } from '../src/take-quality.js';

const RATE = 48_000;
const FRAME_SAMPLES = 960;
const QUALITY_STATE: TakeQualityFrameState = {
  timingMode: 'network-estimate',
  calibrationStale: false,
  alignmentClamped: false,
  robotRoute: false,
  robotDeltaFresh: true,
  timingDivergenceMs: null,
};
const VOICE_ONLY_SONG = {
  videoId: null,
  revision: null,
  state: null,
  serverTime: null,
  playbackRate: null,
} as const;

/**
 * Reaching the per-Take storage budget used to fail the Take and delete its
 * .part: a recording longer than the disk had room for was lost whole. It
 * now ends where the budget ran out, kept, as when the mix ends.
 */
test('a Take that reaches its storage budget keeps what it recorded', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-take-storage-full-'));
  try {
    let ready: () => void = () => {};
    const isReady = new Promise<void>((resolve) => { ready = resolve; });
    const lifecycles: string[] = [];
    const controller = new TakeController({
      directory,
      sampleRate: RATE,
      // About 3 s of PCM after the 44-byte header.
      storagePolicy: { maxBytes: 44 + 3 * RATE * 2, maxAgeMs: 0, minFreeBytes: 0 },
      onStorageError: (error) => { throw error; },
      onChange: (status) => {
        lifecycles.push(status.lifecycle);
        if (status.lifecycle === 'ready') ready();
      },
    });
    const session = new AudioSession({
      sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 1, retentionMs: 5_000,
    });
    session.start(0);

    const started = controller.start('participant-a', VOICE_ONLY_SONG, { generation: session.generation, firstSampleIndex: 0 }, 0);
    assert.equal(started.ok, true);
    if (!started.ok) return;

    // 5 s of mix offered.
    let accepted = 0;
    session.drain((frame, evidence, position) => {
      if (controller.append(frame, QUALITY_STATE, evidence, position)) accepted += 1;
    }, 5_000, 250);
    assert.equal(accepted, 150, 'exactly the 3 s that fit');

    await isReady;
    assert.equal(lifecycles.includes('failed'), false);
    const [take] = controller.listHistory();
    assert.equal(take.takeId, started.takeId);
    assert.equal(take.stopReason, 'storage-full');
    assert.equal(take.quality?.evidence.recordingInterrupted, true, 'marked as cut short');
    assert.equal(take.artifact?.durationMs, 3_000);
    const wav = await stat(path.join(directory, `${started.takeId}.wav`));
    assert.equal(wav.size, 44 + 3 * RATE * 2);
    assert.equal((await readdir(directory)).some((name) => name.endsWith('.part')), false);

    // The budget is per Take: the next one starts.
    const next = controller.start('participant-a', VOICE_ONLY_SONG, { generation: session.generation, firstSampleIndex: 250 * FRAME_SAMPLES }, 5_000);
    assert.equal(next.ok, true);
    await controller.shutdown();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
