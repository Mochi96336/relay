import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { VoiceLoudnessMemory } from '../src/voice-loudness-memory.js';
import { YoutubeLoudness, parseYoutubeLoudness, playedLoudnessLkfs } from '../src/youtube-loudness.js';

const PAGE = '..."audioConfig":{"loudnessDb":-5.12,"perceptualLoudnessDb":-19.12,"trackAbsoluteLoudnessLkfs":-19.120001,"loudnessTargetLkfs":-14}...';

function temp() {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-balance-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the watch page names the video\'s absolute loudness; YouTube plays it no louder than -14', () => {
  assert.equal(parseYoutubeLoudness(PAGE), -19.120001);
  assert.equal(parseYoutubeLoudness('no audio config'), null);
  assert.equal(parseYoutubeLoudness('"trackAbsoluteLoudnessLkfs":5'), null, 'not a loudness');
  assert.equal(playedLoudnessLkfs(-19.1), -19.1);
  assert.equal(playedLoudnessLkfs(-4.7), -14);
});

test('a video is fetched once, cached on disk with its misses, and invalid IDs are never fetched', async () => {
  const t = temp();
  try {
    const cacheFile = path.join(t.dir, 'balance', 'youtube.json');
    const urls: string[] = [];
    const fakeFetch = (async (url: string) => {
      urls.push(url);
      return new Response(url.includes('VuYee9lk57w') ? PAGE : 'nothing', { status: 200 });
    }) as unknown as typeof fetch;
    const loudness = new YoutubeLoudness({ cacheFile, fetch: fakeFetch });
    assert.equal(loudness.known('VuYee9lk57w'), undefined);
    const [first, second] = await Promise.all([loudness.lookup('VuYee9lk57w'), loudness.lookup('VuYee9lk57w')]);
    assert.equal(first, -19.120001);
    assert.equal(second, -19.120001);
    assert.equal(await loudness.lookup('RexyoaXaQ1o'), null);
    assert.equal(await loudness.lookup('../../etc'), null);
    assert.equal(urls.length, 2, 'one fetch per video; the bad ID none');

    await loudness.flush();
    const reloaded = new YoutubeLoudness({ cacheFile, fetch: (async () => { throw new Error('offline'); }) as unknown as typeof fetch });
    assert.equal(reloaded.known('VuYee9lk57w'), -19.120001);
    assert.equal(reloaded.known('RexyoaXaQ1o'), null, 'a miss is remembered too');
    assert.ok(JSON.parse(readFileSync(cacheFile, 'utf8')).VuYee9lk57w);
  } finally {
    t.cleanup();
  }
});

test('a failed fetch reads as unknown and is logged, never thrown', async () => {
  const events: Record<string, unknown>[] = [];
  const loudness = new YoutubeLoudness({
    cacheFile: null,
    fetch: (async () => { throw new Error('offline'); }) as unknown as typeof fetch,
    log: (event) => events.push(event),
  });
  assert.equal(await loudness.lookup('VuYee9lk57w'), null);
  assert.equal(events[0]?.event, 'fetch-failed');
});

test('a Mic\'s singing loudness is remembered per participant and device and shifts with its gain', async () => {
  const t = temp();
  try {
    const file = path.join(t.dir, 'voices.json');
    const memory = new VoiceLoudnessMemory({ file });
    const airpods = VoiceLoudnessMemory.key('p1', 'AirPods');
    const phone = VoiceLoudnessMemory.key('p1', 'iPhone麥克風');
    assert.equal(memory.predict(airpods, 24), null);
    memory.remember(airpods, -17.44, 24);
    assert.equal(memory.predict(airpods, 24), -17.4);
    assert.equal(memory.predict(airpods, 18), -23.4, '6 dB less gain, 6 dB quieter');
    assert.equal(memory.predict(phone, 24), null, 'another input device is another voice');
    await memory.flush();
    assert.equal(new VoiceLoudnessMemory({ file }).predict(airpods, 24), -17.4, 'kept across restarts');
  } finally {
    t.cleanup();
  }
});

test('a Mic\'s floor is kept beside its loudness, and an unchanged memory is not rewritten', async () => {
  const t = temp();
  try {
    const { existsSync, rmSync: remove } = await import('node:fs');
    const file = path.join(t.dir, 'voices.json');
    const memory = new VoiceLoudnessMemory({ file });
    const key = VoiceLoudnessMemory.key('p1', 'AirPods');
    memory.remember(key, -20, 24, -58.04);
    assert.equal(memory.predictFloor(key, 18), -64);
    await memory.flush();
    assert.equal(new VoiceLoudnessMemory({ file }).predictFloor(key, 24), -58);
    remove(file);
    memory.remember(key, -20.01, 24, -58);
    await memory.flush();
    assert.equal(existsSync(file), false, 'the same values to a tenth: no write');
    memory.remember(key, -19, 24);
    await memory.flush();
    assert.equal(existsSync(file), true);
    assert.equal(memory.predictFloor(key, 24), -58, 'a remember without a floor keeps the last one');
  } finally {
    t.cleanup();
  }
});

test('the video cache keeps the newest 2000 and drops the oldest', async () => {
  const t = temp();
  try {
    const { YOUTUBE_LOUDNESS_MAX_ENTRIES } = await import('../src/youtube-loudness.js');
    const cacheFile = path.join(t.dir, 'youtube.json');
    const loudness = new YoutubeLoudness({ cacheFile, fetch: (async () => new Response(PAGE, { status: 200 })) as unknown as typeof fetch });
    const id = (n: number) => `v${String(n).padStart(10, '0')}`;
    for (let n = 0; n <= YOUTUBE_LOUDNESS_MAX_ENTRIES; n += 1) await loudness.lookup(id(n));
    await loudness.flush();
    assert.equal(loudness.known(id(0)), undefined, 'the oldest is gone');
    assert.equal(loudness.known(id(YOUTUBE_LOUDNESS_MAX_ENTRIES)), -19.120001);
    assert.equal(Object.keys(JSON.parse(readFileSync(cacheFile, 'utf8'))).length, YOUTUBE_LOUDNESS_MAX_ENTRIES);
  } finally {
    t.cleanup();
  }
});

/**
 * The memory used to be written synchronously on the mixer's thread: one
 * write to the SD card took 1.3 s on 2026-12-02 and the room's audio stopped
 * for as long, mid-song.
 */
test('remembering never writes on the caller\'s turn, and a burst is written once, newest last', async () => {
  const t = temp();
  try {
    const { existsSync } = await import('node:fs');
    const file = path.join(t.dir, 'balance', 'voices.json');
    const memory = new VoiceLoudnessMemory({ file });
    const key = VoiceLoudnessMemory.key('p1', 'AirPods');
    for (let i = 0; i < 50; i += 1) memory.remember(key, -30 + i, 24);
    assert.equal(existsSync(file), false, 'nothing touched the disk yet');
    await memory.flush();
    assert.equal(JSON.parse(readFileSync(file, 'utf8'))[key].lufs, 19, 'the newest values');
    assert.equal(existsSync(`${file}.part`), false);
  } finally {
    t.cleanup();
  }
});

test('a write that fails is logged, never thrown, and the next one still lands', async () => {
  const t = temp();
  try {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const events: Record<string, unknown>[] = [];
    // A file where the directory should be: mkdir fails.
    const blocker = path.join(t.dir, 'balance');
    writeFileSync(blocker, '');
    const memory = new VoiceLoudnessMemory({ file: path.join(blocker, 'voices.json'), log: (event) => events.push(event) });
    const key = VoiceLoudnessMemory.key('p1', null);
    memory.remember(key, -20, 24);
    await memory.flush();
    assert.equal(events[0]?.event, 'memory-write-failed');
    rmSync(blocker);
    mkdirSync(blocker);
    memory.remember(key, -18, 24);
    await memory.flush();
    assert.equal(JSON.parse(readFileSync(path.join(blocker, 'voices.json'), 'utf8'))[key].lufs, -18);
  } finally {
    t.cleanup();
  }
});
