import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

import { DESIGN_LAB_PREAMBLE, DESIGN_LAB_STATES } from '../src/design-lab.js';
import { createRelayHttpServer } from '../src/relay-http-server.js';

const INDEX = `<!doctype html><html><head><title>Relay</title>
    <link rel="stylesheet" href="/style.css" />
    <link rel="stylesheet" href="/live-ia.css" />
    <link rel="modulepreload" href="/app.js" />
    <link rel="modulepreload" href="/presence.js" />
</head><body><main id="live">Live</main>
    <script type="module" src="/presence.js"></script>
    <script type="module" src="/app.js"></script>
</body></html>`;

async function withLab(
  options: { designLab?: boolean; relayKey?: string | null; variants?: Record<string, Record<string, string>>; telemetry?: Record<string, string> },
  run: (baseUrl: string) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'relay-lab-'));
  const publicDir = path.join(root, 'public');
  await mkdir(publicDir, { recursive: true });
  await writeFile(path.join(publicDir, 'index.html'), INDEX);
  await writeFile(path.join(publicDir, 'style.css'), ':root { --live: 1; }');
  await writeFile(path.join(publicDir, 'live-ia.css'), "@import url('/people-ui.css');\n.live {}");
  await writeFile(path.join(publicDir, 'people-ui.css'), '.people { color: live; }');
  await writeFile(path.join(publicDir, 'mic-presence.js'), 'export const live = true;');
  await writeFile(path.join(publicDir, 'mic-presence-model.js'), 'export const model = "live";');
  let variantsDir: string | null = null;
  if (options.variants || options.telemetry) {
    variantsDir = path.join(root, 'variants');
    await mkdir(path.join(variantsDir, '_telemetry'), { recursive: true });
    for (const [name, json] of Object.entries(options.telemetry ?? {})) await writeFile(path.join(variantsDir, '_telemetry', `${name}.json`), json);
    for (const [name, files] of Object.entries(options.variants ?? {})) {
      await mkdir(path.join(variantsDir, name), { recursive: true });
      for (const [file, css] of Object.entries(files)) await writeFile(path.join(variantsDir, name, file), css);
    }
  }
  const bootstrapPath = path.join(root, 'bootstrap.js');
  await writeFile(bootstrapPath, "document.body.dataset.fixtureState = 'x';\n");
  const server = createRelayHttpServer({
    publicDir,
    takeDir: root,
    build: 'labbuild',
    relayKey: options.relayKey ?? null,
    remoteStatus: () => ({}),
    observationStatusV1: () => ({}),
    readiness: () => ({ ready: true }),
    ...(options.designLab === false ? {} : { designLab: { bootstrapPath, variantsDir } }),
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
}

test('the Lab is off unless the server is given a state driver', async () => {
  await withLab({ designLab: false }, async (base) => {
    assert.equal((await fetch(`${base}/design-lab`)).status, 404);
    assert.equal((await fetch(`${base}/design-lab/frame?state=listener`)).status, 404);
  });
});

test('the gallery offers every driver state, in either language, and is not indexed', async () => {
  await withLab({}, async (base) => {
    const response = await fetch(`${base}/design-lab`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
    const html = await response.text();
    for (const { state, zh } of DESIGN_LAB_STATES) {
      assert.ok(html.includes(`<option value="${state}">${zh}</option>`), state);
      assert.match(html, new RegExp(`<a href="/design-lab/frame\\?state=${state}">`), state);
    }
    assert.ok(html.includes('<script type="module" src="/design-lab/lab.js"></script>'));
    const english = await (await fetch(`${base}/design-lab?lang=en`)).text();
    assert.match(english, /<a href="\/design-lab\/frame\?state=listener&amp;lang=en">/);
    assert.ok(english.includes('<option value="listener">Listener, song playing</option>'));
  });
});

test('a frame is the production page with its runtime replaced, kept off the room', async () => {
  await withLab({}, async (base) => {
    const html = await (await fetch(`${base}/design-lab/frame?state=singer&lang=en`)).text();
    assert.ok(html.includes('<main id="live">Live</main>'), 'the production DOM');
    assert.doesNotMatch(html, /src="\/(app|presence)\.js"/, 'none of the page\'s own runtime');
    assert.doesNotMatch(html, /rel="modulepreload"/, 'nor the page\'s preloads of it: they fetched every module the frame never runs');
    const guard = html.indexOf('window.WebSocket = LabSocket');
    const driver = html.indexOf('<script type="module" src="/design-lab/bootstrap.js"></script>');
    assert.ok(guard > 0 && driver > guard, 'the socket guard runs before the state driver');
    assert.ok(html.includes("localStorage.setItem('relay.locale.v1', 'en')"));
    assert.equal((await fetch(`${base}/design-lab/frame?state=nope`)).status, 404);
    const bootstrap = await fetch(`${base}/design-lab/bootstrap.js`);
    assert.match(bootstrap.headers.get('content-type') ?? '', /javascript/);
    assert.match(await bootstrap.text(), /fixtureState/);
  });
});

test('with a Relay key the Lab asks for it and carries it to its frames', async () => {
  await withLab({ relayKey: 'k1' }, async (base) => {
    for (const route of ['/design-lab', '/design-lab/frame?state=listener', '/design-lab/bootstrap.js']) {
      assert.equal((await fetch(`${base}${route}`)).status, 401, route);
    }
    const html = await (await fetch(`${base}/design-lab?key=k1`)).text();
    assert.match(html, /<a href="\/design-lab\/frame\?state=listener&amp;key=k1">/);
    assert.match(html, /"key":"k1"/, 'the client carries the key to the frames it opens');
    assert.equal((await fetch(`${base}/design-lab/frame?state=listener&key=k1`)).status, 200);
  });
});

test('in a frame no socket opens and no status read reaches Relay', async () => {
  const script = DESIGN_LAB_PREAMBLE.replace(/^\s*<script>/, '').replace(/<\/script>\s*$/, '');
  const timers: Array<() => void> = [];
  const passed: string[] = [];
  const window: Record<string, any> = {
    fetch: async (input: string) => { passed.push(String(input)); return new Response('asset'); },
  };
  class CloseEvent extends Event {
    code: number;
    constructor(type: string, init: { code: number }) { super(type); this.code = init.code; }
  }
  runInNewContext(script, {
    window, EventTarget, Event, CloseEvent, URL, Request, Response,
    document: { addEventListener: () => {} },
    location: { href: 'https://relay.example/design-lab/frame?state=listener', origin: 'https://relay.example' },
    setTimeout: (run: () => void) => { timers.push(run); },
  });

  const socket = new window.WebSocket('wss://relay.example/ws');
  const seen: string[] = [];
  socket.addEventListener('error', () => seen.push('error'));
  socket.onclose = () => seen.push('close');
  assert.equal(socket.readyState, 0);
  for (const run of timers) run();
  assert.deepEqual(seen, ['error', 'close'], 'fails as with no Relay behind it, so callers take their offline path');
  assert.equal(socket.readyState, 3);

  for (const route of ['/statusz', '/readyz', '/healthz', '/api/song-lyrics?videoId=x']) {
    assert.equal((await window.fetch(route)).status, 404, route);
  }
  assert.equal(await (await window.fetch('/style.css')).text(), 'asset');
  assert.equal(await (await window.fetch('https://i.ytimg.com/vi/x/mqdefault.jpg')).text(), 'asset');
  assert.deepEqual(passed, ['/style.css', 'https://i.ytimg.com/vi/x/mqdefault.jpg']);
});

test('a variant replaces only the stylesheets it holds, imports included', async () => {
  await withLab({ variants: { 'type-scale': { 'style.css': ':root { --draft: 1; }', 'people-ui.css': '.people { color: draft; }' } } }, async (base) => {
    const gallery = await (await fetch(`${base}/design-lab`)).text();
    assert.match(gallery, /<option value="type-scale">type-scale<\/option>/);
    assert.match(gallery, /"variants":\["type-scale"\]/);

    const frame = await (await fetch(`${base}/design-lab/frame?state=listener&variant=type-scale`)).text();
    assert.ok(frame.includes('href="/design-lab/v/type-scale/style.css"'));
    assert.ok(frame.includes('href="/design-lab/v/type-scale/live-ia.css"'));
    const live = await (await fetch(`${base}/design-lab/frame?state=listener`)).text();
    assert.ok(live.includes('href="/style.css"'), 'without a variant the page keeps its own');

    assert.match(await (await fetch(`${base}/design-lab/v/type-scale/style.css`)).text(), /--draft/);
    const ia = await (await fetch(`${base}/design-lab/v/type-scale/live-ia.css`)).text();
    assert.ok(ia.includes("@import url('/design-lab/v/type-scale/people-ui.css')"), 'a file the variant lacks falls back, its imports stay in the variant');
    assert.match(await (await fetch(`${base}/design-lab/v/type-scale/people-ui.css`)).text(), /draft/);

    for (const route of [
      '/design-lab/frame?state=listener&variant=nope',
      '/design-lab/frame?state=listener&variant=..',
      '/design-lab/v/nope/style.css',
      '/design-lab/v/type-scale/app.js',
      '/design-lab/v/type-scale/missing.css',
      '/design-lab/v/type-scale/%2e%2e/index.html',
    ]) {
      assert.equal((await fetch(`${base}${route}`)).status, 404, route);
    }
  });
});

test('without a variants directory the Lab offers no versions', async () => {
  await withLab({}, async (base) => {
    const gallery = await (await fetch(`${base}/design-lab`)).text();
    assert.doesNotMatch(gallery, /id="lab-variant"/);
    assert.equal((await fetch(`${base}/design-lab/frame?state=listener&variant=type-scale`)).status, 404);
  });
});

test('a variant may replace modules; the import map comes first in <head>', async () => {
  await withLab({ variants: { 'mic-line': { 'mic-presence.js': 'export const draft = true;' } } }, async (base) => {
    const frame = await (await fetch(`${base}/design-lab/frame?state=listener&variant=mic-line`)).text();
    const map = frame.indexOf('<script type="importmap">{"imports":{"/mic-presence.js":"/design-lab/v/mic-line/mic-presence.js"}}</script>');
    assert.ok(map > 0 && map < frame.indexOf('<title>'), 'mapped before anything in <head> can fetch a module');
    const own = await fetch(`${base}/design-lab/v/mic-line/mic-presence.js`);
    assert.match(own.headers.get('content-type') ?? '', /javascript/);
    assert.match(await own.text(), /draft/);
    assert.match(await (await fetch(`${base}/design-lab/v/mic-line/mic-presence-model.js`)).text(), /live/, 'a relative import the variant lacks falls back');
    const plain = await (await fetch(`${base}/design-lab/frame?state=listener`)).text();
    assert.doesNotMatch(plain, /importmap/);
  });
});

test('replay telemetry is served by name from outside the repository, and only by name', async () => {
  await withLab({ telemetry: { '37cc': '[{"t":0.08,"rmsDbfs":-30}]' } }, async (base) => {
    const gallery = await (await fetch(`${base}/design-lab`)).text();
    assert.match(gallery, /"telemetry":\["37cc"\]/);
    assert.match(gallery, /<option value="replay">/);
    assert.match(gallery, /<option value="replay-singer">/);
    const response = await fetch(`${base}/design-lab/telemetry/37cc`);
    assert.match(response.headers.get('content-type') ?? '', /json/);
    assert.deepEqual(await response.json(), [{ t: 0.08, rmsDbfs: -30 }]);
    for (const route of ['/design-lab/telemetry/nope', '/design-lab/telemetry/..%2Fsecret', '/design-lab/telemetry/_x']) {
      assert.equal((await fetch(`${base}${route}`)).status, 404, route);
    }
    assert.equal((await fetch(`${base}/design-lab/frame?state=replay`)).status, 200);
    assert.equal((await fetch(`${base}/design-lab/frame?state=replay-singer`)).status, 200);
  });
});
