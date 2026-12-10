import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createRelayHttpServer } from '../src/relay-http-server.js';

const TAKE_ID = '11111111-1111-4111-8111-111111111111';
const GONE_TAKE_ID = '99999999-9999-4999-8999-999999999999';

async function withHttpServer(
  options: Partial<Parameters<typeof createRelayHttpServer>[0]>,
  run: (baseUrl: string) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'relay-http-'));
  const publicDir = path.join(root, 'public');
  const takeDir = path.join(root, 'takes');
  await mkdir(publicDir, { recursive: true });
  await mkdir(takeDir, { recursive: true });
  await writeFile(path.join(publicDir, 'index.html'), '<head></head><main id="fixture">Relay fixture</main>');
  await writeFile(path.join(publicDir, 'fixture.js'), 'export {};');
  await writeFile(path.join(publicDir, 'fixture.css'), 'body {}');
  await writeFile(path.join(publicDir, 'fixture.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(path.join(takeDir, TAKE_ID + '.wav'), Buffer.from('RIFFfixture'));

  const server = createRelayHttpServer({
    publicDir,
    takeDir,
    build: 'fixturebuild',
    relayKey: null,
    remoteStatus: () => ({ ok: true, state: 'idle' }),
    observationStatusV1: () => ({ version: 1, sequence: 1 }),
    readiness: () => ({ ready: true }),
    ...options,
  });

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await run('http://127.0.0.1:' + address.port);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await rm(root, { recursive: true, force: true });
  }
}

test('HTTP adapter serves static content and health without Express disclosure', async () => {
  await withHttpServer({}, async (baseUrl) => {
    const root = await fetch(baseUrl + '/');
    assert.equal(root.status, 200);
    assert.match(await root.text(), /Relay fixture/);
    assert.equal(root.headers.get('x-powered-by'), null);

    const health = await fetch(baseUrl + '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
  });
});

test('the page is served with its build and must be revalidated on every load', async () => {
  await withHttpServer({}, async (baseUrl) => {
    for (const route of ['/', '/index.html']) {
      const page = await fetch(baseUrl + route);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
      assert.equal(page.headers.get('cache-control'), 'no-cache');
      const html = await page.text();
      assert.match(html, /<head>\s*<meta name="relay-build" content="fixturebuild" \/>/);
      assert.match(html, /Relay fixture/);
    }
  });
});

test('the page\'s code is never kept by the browser, so a page cannot run old code beside new', async () => {
  await withHttpServer({}, async (baseUrl) => {
    // Safari reused a dynamically imported module without revalidating it,
    // whatever max-age said: an iPhone ran an old script beside a new stylesheet.
    for (const route of ['/fixture.js', '/fixture.css']) {
      const response = await fetch(baseUrl + route);
      assert.equal(response.status, 200, route);
      assert.equal(response.headers.get('cache-control'), 'no-store', route);
    }
    const image = await fetch(baseUrl + '/fixture.svg');
    assert.equal(image.status, 200);
    assert.notEqual(image.headers.get('cache-control'), 'no-store', 'other files keep the usual revalidation');
  });
});

test('the page names the direct socket only while Relay offers one', async () => {
  let offered: string | null = null;
  await withHttpServer({ directSocketUrl: () => offered }, async (baseUrl) => {
    assert.doesNotMatch(await (await fetch(baseUrl + '/')).text(), /relay-direct-socket/);
    offered = 'wss://media.example.test:4433/ws';
    const html = await (await fetch(baseUrl + '/')).text();
    assert.match(html, /<meta name="relay-build" content="fixturebuild" \/>\s*<meta name="relay-direct-socket" content="wss:\/\/media\.example\.test:4433\/ws" \/>/);
  });
});

test('status and readiness callbacks stay lazy and authoritative in the caller', async () => {
  let sequence = 0;
  await withHttpServer({
    remoteStatus: () => ({ sequence: ++sequence }),
    observationStatusV1: () => ({ version: 1, sequence: ++sequence }),
    readiness: () => ({ ready: sequence >= 2 }),
  }, async (baseUrl) => {
    assert.deepEqual(await (await fetch(baseUrl + '/statusz')).json(), { sequence: 1 });
    assert.deepEqual(await (await fetch(baseUrl + '/api/status/v1')).json(), { version: 1, sequence: 2 });
    const ready = await fetch(baseUrl + '/readyz');
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { ready: true });
  });
});

test('readiness preserves the caller result and maps false to HTTP 503', async () => {
  await withHttpServer({ readiness: () => ({ ready: false }) }, async (baseUrl) => {
    const response = await fetch(baseUrl + '/readyz');
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ready: false });
  });
});

test('Take artifact route keeps UUID fencing, private caching and relay-key auth', async () => {
  await withHttpServer({ relayKey: 'sekrit' }, async (baseUrl) => {
    assert.equal((await fetch(baseUrl + '/takes/not-a-uuid.wav?key=sekrit')).status, 404);
    assert.equal((await fetch(baseUrl + '/takes/' + TAKE_ID + '.wav')).status, 401);

    const response = await fetch(baseUrl + '/takes/' + TAKE_ID + '.wav?key=sekrit');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(Buffer.from(await response.arrayBuffer()).toString(), 'RIFFfixture');
  });
});

test('a Take that is no longer there is a plain 404, with no stack in the journal', async () => {
  const errors: unknown[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    await withHttpServer({}, async (baseUrl) => {
      const gone = await fetch(baseUrl + '/takes/' + GONE_TAKE_ID + '.wav');
      assert.equal(gone.status, 404);
      assert.equal(gone.headers.get('content-type')?.startsWith('audio/wav') ?? false, false);
      await gone.arrayBuffer();
    });
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(errors, [], 'express\'s default handler printed nothing');
});

test('server delegates only the physical HTTP surface to the adapter', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../src/server.ts', import.meta.url), 'utf8');
  const adapter = await readFile(new URL('../src/relay-http-server.ts', import.meta.url), 'utf8');

  assert.ok(server.includes("const server = createRelayHttpServer({"));
  assert.ok(server.includes("remoteStatus: () => remoteStatusPayload(),"));
  assert.ok(server.includes("observationStatusV1: () => observationStatusV1Payload(),"));
  assert.ok(server.includes("readiness: () => readinessPayload(),"));
  for (const forbidden of [
    "import express from",
    "createServer(",
    "TAKE_ARTIFACT_ID_PATTERN",
    "app.get(",
    "app.use(",
    "app.disable(",
  ]) {
    assert.equal(server.includes(forbidden), false);
  }
  assert.ok(adapter.includes("app.get('/statusz'"));
  assert.ok(adapter.includes("app.get('/api/status/v1'"));
  assert.ok(adapter.includes("app.get('/readyz'"));
  for (const moduleName of [
    'audio-session',
    'participant-session',
    'mic-runtime',
    'take-controller',
    'readiness',
    'remote-status',
    'observation-status',
  ]) {
    assert.equal(adapter.includes("from './" + moduleName + ".js'"), false);
  }
  assert.doesNotMatch(adapter, /buildReadiness|deriveRemoteStatusHealth|buildRelayObservationStatusV1/);
});

test('live status is never cacheable, so a CDN cannot replay an old snapshot', async () => {
  await withHttpServer({ readiness: () => ({ ready: false }) }, async (baseUrl) => {
    for (const route of ['/healthz', '/statusz', '/api/status/v1', '/readyz']) {
      const response = await fetch(baseUrl + route);
      assert.equal(response.headers.get('cache-control'), 'no-store', route);
    }
  });
});

test('lyrics lookup is limited to the authenticated current song and rejects a stale result', async () => {
  const videoId = 'aaaaaaaaaaa';
  let currentVideoId = videoId;
  let calls = 0;
  await withHttpServer({
    relayKey: 'test-key',
    songLyrics: {
      currentVideoId: () => currentVideoId,
      lookup: async () => {
        calls++;
        if (calls === 1) return null;
        currentVideoId = 'bbbbbbbbbbb';
        return { text: 'Old song', source: null };
      },
    },
  }, async (baseUrl) => {
    const route = baseUrl + '/api/song-lyrics?videoId=';
    assert.equal((await fetch(route + videoId)).status, 401);
    assert.equal((await fetch(route + 'bbbbbbbbbbb&key=test-key')).status, 409);
    assert.equal(calls, 0);

    const missing = await fetch(route + videoId + '&key=test-key');
    assert.equal(missing.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await missing.json(), { videoId, lyrics: null });

    const stale = await fetch(route + videoId + '&key=test-key');
    assert.equal(stale.status, 409);
  });
});
