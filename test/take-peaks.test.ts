import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createRelayHttpServer } from '../src/relay-http-server.js';
import { TAKE_PEAK_BINS, TakePeaksCache, readWavPeaks } from '../src/take-peaks.js';
import { encodePcm16WavHeader } from '../src/wav-take-writer.js';

const TAKE_ID = '22222222-2222-4222-8222-222222222222';

/** Mono 16-bit: the first half silent, the second half at half scale. */
function halfLoudWav(frames: number, { headerBytes }: { headerBytes?: number } = {}) {
  const data = Buffer.alloc(frames * 2);
  for (let i = frames / 2; i < frames; i += 1) data.writeInt16LE(i % 2 ? 16384 : -16384, i * 2);
  return Buffer.concat([encodePcm16WavHeader(48_000, headerBytes ?? data.length), data]);
}

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'relay-peaks-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a Take\'s peaks are the loudest sample of each equal slice', async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, 'take.wav');
    await writeFile(file, halfLoudWav(48_000));
    const peaks = await readWavPeaks(file);
    assert.equal(peaks.length, TAKE_PEAK_BINS);
    assert.ok(peaks.slice(0, TAKE_PEAK_BINS / 2).every((peak) => peak === 0));
    assert.ok(peaks.slice(TAKE_PEAK_BINS / 2).every((peak) => peak === 0.5));
  });
});

test('a recovered Take whose header still says 0 bytes is read to the end of the file', async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, 'take.wav');
    // A zero-size data chunk is the writer's placeholder; the samples follow.
    await writeFile(file, halfLoudWav(9_600, { headerBytes: 0 }));
    assert.deepEqual(await readWavPeaks(file, 4), [0, 0, 0.5, 0.5]);
  });
});

test('a chunk before the samples is skipped, and a file that is not 16-bit PCM is refused', async () => {
  await withDir(async (dir) => {
    const wav = halfLoudWav(4_800);
    const list = Buffer.alloc(8 + 5 + 1);
    list.write('LIST', 0, 'ascii');
    list.writeUInt32LE(5, 4);
    const withList = Buffer.concat([wav.subarray(0, 36), list, wav.subarray(36)]);
    const listed = path.join(dir, 'listed.wav');
    await writeFile(listed, withList);
    assert.deepEqual(await readWavPeaks(listed, 2), [0, 0.5]);

    const float = Buffer.from(wav);
    float.writeUInt16LE(3, 20);
    const floatFile = path.join(dir, 'float.wav');
    await writeFile(floatFile, float);
    await assert.rejects(readWavPeaks(floatFile), /16-bit PCM/);
  });
});

test('the cache reads a file once until it changes', async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, 'take.wav');
    await writeFile(file, halfLoudWav(4_800));
    const cache = new TakePeaksCache();
    const [first, second] = await Promise.all([cache.get(file), cache.get(file)]);
    assert.equal(first, second);
    await writeFile(file, halfLoudWav(9_600));
    const changed = await cache.get(file);
    assert.notEqual(changed, first);
  });
});

test('GET /takes/:id/peaks serves a Take\'s peaks behind the room key', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'relay-peaks-http-'));
  const publicDir = path.join(root, 'public');
  const takeDir = path.join(root, 'takes');
  await mkdir(publicDir, { recursive: true });
  await mkdir(takeDir, { recursive: true });
  await writeFile(path.join(publicDir, 'index.html'), '<head></head>');
  await writeFile(path.join(takeDir, TAKE_ID + '.wav'), halfLoudWav(4_800));
  await writeFile(path.join(takeDir, '33333333-3333-4333-8333-333333333333.wav'), Buffer.from('RIFFbroken'));
  const server = createRelayHttpServer({
    publicDir,
    takeDir,
    build: 'fixturebuild',
    relayKey: 'secret',
    remoteStatus: () => ({}),
    observationStatusV1: () => ({}),
    readiness: () => ({ ready: true }),
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}/takes/`;

    assert.equal((await fetch(`${base}${TAKE_ID}/peaks`)).status, 401);
    const ok = await fetch(`${base}${TAKE_ID}/peaks?key=secret`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'private, no-store');
    const body = await ok.json() as { peaks: number[] };
    assert.equal(body.peaks.length, TAKE_PEAK_BINS);
    assert.equal(body.peaks.at(-1), 0.5);

    assert.equal((await fetch(`${base}not-a-take/peaks?key=secret`)).status, 404);
    assert.equal((await fetch(`${base}44444444-4444-4444-8444-444444444444/peaks?key=secret`)).status, 404);
    assert.equal((await fetch(`${base}33333333-3333-4333-8333-333333333333/peaks?key=secret`)).status, 422);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
