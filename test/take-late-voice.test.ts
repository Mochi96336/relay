import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { LateVoiceRecorder } from '../src/late-voice.js';
import { TakeLateVoice } from '../src/take-late-voice.js';
import { WavTakeWriter } from '../src/wav-take-writer.js';
import { FRAME, lateMicRoom, RATE } from './support/late-mic-room.js';

function directory(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'late-voice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const pcmOf = (file: string) => {
  const bytes = readFileSync(file).subarray(44);
  return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};

test('a patch replaces only its samples, cut at both ends of the recording', async (t) => {
  const dir = directory(t);
  const writer = new WavTakeWriter({ directory: dir, takeId: 'patched', sampleRate: RATE });
  writer.append(Buffer.from(Int16Array.of(1, 2, 3, 4, 5, 6).buffer));
  const file = await writer.finalize([
    { startSample: -2, samples: Int16Array.of(70, 71, 72) },
    { startSample: 2, samples: Int16Array.of(80, 81) },
    { startSample: 5, samples: Int16Array.of(90, 91, 92) },
    { startSample: 40, samples: Int16Array.of(99) },
  ]);
  assert.equal(file.sampleCount, 6);
  assert.deepEqual([...pcmOf(file.filePath)], [72, 2, 80, 81, 5, 90]);
});

test('a patch that cannot be written leaves a complete recording', async (t) => {
  const writer = new WavTakeWriter({ directory: directory(t), takeId: 'kept', sampleRate: RATE });
  writer.append(Buffer.from(Int16Array.of(1, 2, 3).buffer));
  const errors: unknown[] = [];
  const broken = { startSample: 0, get samples(): Int16Array { throw new Error('no samples'); } };
  const file = await writer.finalize([broken], (error) => errors.push(error));
  assert.equal(errors.length, 1);
  assert.deepEqual([...pcmOf(file.filePath)], [1, 2, 3]);
});

const voice = Int16Array.from({ length: 6 * RATE }, (_, i) => Math.round(8_000 * Math.sin((2 * Math.PI * 220 * i) / RATE)));
const stalled = lateMicRoom({ voice, song: new Int16Array(0), stalls: [{ atMs: 2_000, forMs: 1_500 }] });

function collector(recorder: Partial<LateVoiceRecorder> = {}) {
  const events: Record<string, unknown>[] = [];
  const late = new TakeLateVoice({
    sampleRate: RATE, finishWaitMs: 300, log: (event) => events.push(event),
    recorder: () => ({ pendingBefore: () => false, flushBefore() {}, ...recorder }) as LateVoiceRecorder,
  });
  return { late, events };
}

test('a Take gets its patches at its own positions, and the journal how much came', async () => {
  const { late, events } = collector();
  const start = 50 * FRAME;
  for (let frame = 50; frame < 250; frame += 1) late.append('take', frame * FRAME, FRAME);
  late.accept(stalled.runs[0]);
  const patches = await late.patchesFor('take');
  assert.equal(patches.mix.length, 1);
  assert.equal(patches.mix[0].startSample, stalled.runs[0].startSample - start);
  assert.equal(patches.voice[0].startSample, patches.mix[0].startSample);
  assert.equal(await late.patchesFor('take'), patches, 'the voice stem shares the answer');
  assert.equal(events.length, 1);
  assert.equal(events[0].repairedMs, events[0].missingMs);
  assert.equal(events[0].neverArrivedMs, 0);
  assert.ok(Math.abs(Number((events[0].longest as { lateMs: number }[])[0].lateMs) - 900) <= 40, 'a 1.5 s stall behind a 600 ms prebuffer');
});

test('a run outside the Take, and an unknown Take, give nothing', async () => {
  const { late, events } = collector();
  late.append('later', 100 * RATE, FRAME);
  late.accept(stalled.runs[0]);
  assert.deepEqual(await late.patchesFor('later'), { mix: [], voice: [] });
  assert.deepEqual(await late.patchesFor('nobody'), { mix: [], voice: [] });
  assert.equal(events.length, 0);
});

test('a hole still open at Stop is waited for, but not for ever', async () => {
  let open = true;
  let flushedBefore = 0;
  const { late } = collector({
    pendingBefore: () => open,
    flushBefore(mixSample: number) { open = false; flushedBefore = mixSample; },
  });
  late.append('take', 0, FRAME);
  const started = performance.now();
  await late.patchesFor('take');
  assert.ok(performance.now() - started >= 290);
  assert.equal(flushedBefore, FRAME);
});

test('a Relay shutting down does not wait: its mixer has stopped', async () => {
  const { late } = collector({ pendingBefore: () => true });
  late.append('take', 0, FRAME);
  late.shutdown();
  const started = performance.now();
  await late.patchesFor('take');
  assert.ok(performance.now() - started < 200);
});
