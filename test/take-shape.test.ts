import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createRelayHttpServer } from '../src/relay-http-server.js';
import { TAKE_SHAPE_BINS, TAKE_SHAPE_FLOOR_DB, TakeShapeCache, readWavShape } from '../src/take-shape.js';
import { encodePcm16WavHeader } from '../src/wav-take-writer.js';

const TAKE_ID = '22222222-2222-4222-8222-222222222222';

/** Mono 16-bit: the first half silent, the second half at half scale. */
function halfLoudWav(frames: number, { headerBytes }: { headerBytes?: number } = {}) {
  const data = Buffer.alloc(frames * 2);
  for (let i = frames / 2; i < frames; i += 1) data.writeInt16LE(i % 2 ? 16384 : -16384, i * 2);
  return Buffer.concat([encodePcm16WavHeader(48_000, headerBytes ?? data.length), data]);
}

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'relay-shape-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a Take\'s shape is the loudness (RMS, dBFS) of each equal slice', async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, 'take.wav');
    await writeFile(file, halfLoudWav(48_000));
    const shape = await readWavShape(file);
    assert.equal(shape.length, TAKE_SHAPE_BINS);
    // Silence sits on the floor; a half-scale square wave is -6.0 dBFS.
    assert.ok(shape.slice(0, TAKE_SHAPE_BINS / 2).every((db) => db === TAKE_SHAPE_FLOOR_DB));
    assert.ok(shape.slice(TAKE_SHAPE_BINS / 2).every((db) => db === -6));
  });
});

test('a recovered Take whose header still says 0 bytes is read to the end of the file', async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, 'take.wav');
    // A zero-size data chunk is the writer's placeholder; the samples follow.
    await writeFile(file, halfLoudWav(9_600, { headerBytes: 0 }));
    assert.deepEqual(await readWavShape(file, 4), [-90, -90, -6, -6]);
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
    assert.deepEqual(await readWavShape(listed, 2), [-90, -6]);

    const float = Buffer.from(wav);
    float.writeUInt16LE(3, 20);
    const floatFile = path.join(dir, 'float.wav');
    await writeFile(floatFile, float);
    await assert.rejects(readWavShape(floatFile), /16-bit PCM/);
  });
});

test('the cache reads a file once until it changes', async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, 'take.wav');
    await writeFile(file, halfLoudWav(4_800));
    const cache = new TakeShapeCache();
    const [first, second] = await Promise.all([cache.get(file), cache.get(file)]);
    assert.equal(first, second);
    await writeFile(file, halfLoudWav(9_600));
    const changed = await cache.get(file);
    assert.notEqual(changed, first);
  });
});

test('GET /takes/:id/voice.wav and music.wav serve its stems behind the room key', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'relay-tracks-http-'));
  const takeDir = path.join(root, 'takes');
  await mkdir(path.join(takeDir, 'stems'), { recursive: true });
  await writeFile(path.join(takeDir, 'stems', `${TAKE_ID}-voice.wav`), 'voice');
  await writeFile(path.join(takeDir, 'stems', `${TAKE_ID}-backing.wav`), 'song');
  const server = createRelayHttpServer({
    publicDir: root,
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

    assert.equal((await fetch(`${base}${TAKE_ID}/voice.wav`)).status, 401);
    const voice = await fetch(`${base}${TAKE_ID}/voice.wav?key=secret`);
    assert.equal(voice.status, 200);
    assert.match(voice.headers.get('content-type') ?? '', /audio\/wav/);
    assert.equal(voice.headers.get('cache-control'), 'private, no-store');
    assert.equal(await voice.text(), 'voice');
    assert.equal(await (await fetch(`${base}${TAKE_ID}/music.wav?key=secret`)).text(), 'song');

    assert.equal((await fetch(`${base}${TAKE_ID}/backing.wav?key=secret`)).status, 404);
    assert.equal((await fetch(`${base}not-a-take/voice.wav?key=secret`)).status, 404);
    assert.equal((await fetch(`${base}44444444-4444-4444-8444-444444444444/music.wav?key=secret`)).status, 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('GET /takes/:id/shape serves a Take\'s shape behind the room key', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'relay-shape-http-'));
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

    assert.equal((await fetch(`${base}${TAKE_ID}/shape`)).status, 401);
    const ok = await fetch(`${base}${TAKE_ID}/shape?key=secret`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'private, no-store');
    const body = await ok.json() as { rmsDb: number[] };
    assert.equal(body.rmsDb.length, TAKE_SHAPE_BINS);
    assert.equal(body.rmsDb.at(-1), -6);

    assert.equal((await fetch(`${base}not-a-take/shape?key=secret`)).status, 404);
    assert.equal((await fetch(`${base}44444444-4444-4444-8444-444444444444/shape?key=secret`)).status, 404);
    assert.equal((await fetch(`${base}33333333-3333-4333-8333-333333333333/shape?key=secret`)).status, 422);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
