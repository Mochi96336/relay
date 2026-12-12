import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TakeStemRecorder, takeStemPolicyFromEnv, type TakeStemPolicy } from '../src/take-stems.js';

const RATE = 48_000;
const FRAME = 960;
const TAKE = '0b6a2f4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const OTHER = '1c7b3a5f-2d3e-4f60-9b0c-1d2e3f4a5b6c';

const open: TakeStemPolicy = { enabled: true, maxBytes: 0, maxAgeMs: 0, minFreeBytes: 0 };

function fixture(policy: Partial<TakeStemPolicy> = {}) {
  const takeDir = mkdtempSync(path.join(tmpdir(), 'relay-stems-'));
  const events: Record<string, unknown>[] = [];
  const recorder = () => new TakeStemRecorder({
    takeDir, sampleRate: RATE, policy: { ...open, ...policy }, log: (event) => events.push(event),
  });
  return { takeDir, stems: path.join(takeDir, 'stems'), events, recorder, cleanup: () => rmSync(takeDir, { recursive: true, force: true }) };
}

function tone(first: number, hz: number, dbfs: number) {
  const buffer = Buffer.alloc(FRAME * 2);
  const amplitude = 10 ** (dbfs / 20) * 32767;
  for (let i = 0; i < FRAME; i += 1) {
    buffer.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * hz * (first + i)) / RATE)), i * 2);
  }
  return buffer;
}

function sum(a: Buffer, b: Buffer) {
  const out = Buffer.alloc(a.byteLength);
  for (let i = 0; i < a.byteLength; i += 2) out.writeInt16LE(a.readInt16LE(i) + b.readInt16LE(i), i);
  return out;
}

function record(recorder: TakeStemRecorder, takeId: string, seconds: number, song: string | null = null, backingDbfs = -30) {
  const voices: Buffer[] = [];
  for (let first = 0; first < RATE * seconds; first += FRAME) {
    const voice = tone(first, 440, -20);
    const backing = tone(first, 997, backingDbfs);
    voices.push(voice);
    recorder.append(takeId, sum(voice, backing), { voice, backing }, song);
  }
  return Buffer.concat(voices);
}

test('stems hold exactly the frames given and a loudness summary beside them', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.takeDir, `${TAKE}.wav`), '');
    const recorder = f.recorder();
    const voice = record(recorder, TAKE, 5);
    recorder.settle(null);
    await recorder.shutdown();

    const wav = readFileSync(path.join(f.stems, `${TAKE}-voice.wav`));
    assert.deepEqual(wav.subarray(44), voice);
    assert.ok(existsSync(path.join(f.stems, `${TAKE}-backing.wav`)));
    const summary = JSON.parse(readFileSync(path.join(f.stems, `${TAKE}.loudness.json`), 'utf8'));
    assert.equal(summary.takeId, TAKE);
    assert.equal(summary.sampleCount, voice.byteLength / 2);
    // 440 Hz reads a little under 997 Hz through K-weighting; both tones are steady.
    assert.ok(Math.abs(summary.integratedLufs.backing - -33.0) < 0.2, JSON.stringify(summary));
    assert.ok(summary.integratedLufs.voice > -24 && summary.integratedLufs.voice < -22.5, JSON.stringify(summary));
    assert.ok(summary.singingSeconds >= 4);
    // Short-term loudness needs its first 3 s before it reads.
    assert.ok(summary.vocalToBackingSeconds >= 2 && summary.vocalToBackingSeconds < summary.singingSeconds, JSON.stringify(summary));
    assert.ok(Math.abs(summary.vocalToBackingDb.p50 - (summary.integratedLufs.voice - summary.integratedLufs.backing)) < 0.3);
    assert.ok(f.events.some((event) => event.event === 'finalized'));
  } finally {
    f.cleanup();
  }
});

test('a new Take finishes the previous stems; a stem whose Take is gone is pruned', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.takeDir, `${OTHER}.wav`), '');
    const recorder = f.recorder();
    record(recorder, TAKE, 1);
    record(recorder, OTHER, 1);
    recorder.settle(null);
    await recorder.shutdown();
    const names = readdirSync(f.stems).sort();
    assert.deepEqual(names, [`${OTHER}-backing.wav`, `${OTHER}-voice.wav`, `${OTHER}.loudness.json`]);
    assert.ok(f.events.some((event) => event.event === 'pruned'));
  } finally {
    f.cleanup();
  }
});

test('a still-recording Take keeps its stems while settle names it', async () => {
  const f = fixture();
  try {
    const recorder = f.recorder();
    record(recorder, TAKE, 1);
    recorder.settle(TAKE);
    assert.equal(recorder.recordingTakeId, TAKE);
    // The stream opens its file asynchronously.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(existsSync(path.join(f.stems, `${TAKE}-voice.wav.part`)));
    await recorder.shutdown();
  } finally {
    f.cleanup();
  }
});

test('startup clears interrupted stems and those past their age', () => {
  const f = fixture({ maxAgeMs: 24 * 60 * 60 * 1000 });
  try {
    mkdirSync(f.stems, { recursive: true });
    for (const takeId of [TAKE, OTHER]) writeFileSync(path.join(f.takeDir, `${takeId}.wav`), '');
    writeFileSync(path.join(f.stems, `${TAKE}-voice.wav.part`), 'x');
    writeFileSync(path.join(f.stems, `${OTHER}-voice.wav`), 'x');
    writeFileSync(path.join(f.stems, `${TAKE}-backing.wav`), 'x');
    const old = (Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000;
    utimesSync(path.join(f.stems, `${OTHER}-voice.wav`), old, old);
    f.recorder();
    assert.deepEqual(readdirSync(f.stems), [`${TAKE}-backing.wav`]);
  } finally {
    f.cleanup();
  }
});

test('the total budget removes the oldest stems first', () => {
  const f = fixture({ maxBytes: 150 });
  try {
    mkdirSync(f.stems, { recursive: true });
    for (const [takeId, ageS] of [[TAKE, 100], [OTHER, 10]] as const) {
      writeFileSync(path.join(f.takeDir, `${takeId}.wav`), '');
      const file = path.join(f.stems, `${takeId}-voice.wav`);
      writeFileSync(file, Buffer.alloc(100));
      const at = Date.now() / 1000 - ageS;
      utimesSync(file, at, at);
    }
    f.recorder();
    assert.deepEqual(readdirSync(f.stems), [`${OTHER}-voice.wav`]);
  } finally {
    f.cleanup();
  }
});

test('no stems when turned off or when the disk is below the reserve; the Take is not involved', async () => {
  for (const policy of [{ enabled: false }, { minFreeBytes: Number.MAX_SAFE_INTEGER }]) {
    const f = fixture(policy);
    try {
      const recorder = f.recorder();
      record(recorder, TAKE, 1);
      recorder.settle(null);
      await recorder.shutdown();
      assert.ok(!existsSync(f.stems) || readdirSync(f.stems).length === 0, JSON.stringify(policy));
      if (policy.minFreeBytes) assert.ok(f.events.some((event) => event.event === 'skipped' && event.reason === 'free-space'));
    } finally {
      f.cleanup();
    }
  }
});

test('singing with no song counts as singing, but not toward the voice-to-song difference', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.takeDir, `${TAKE}.wav`), '');
    const recorder = f.recorder();
    record(recorder, TAKE, 5, null, -200);
    recorder.settle(null);
    await recorder.shutdown();
    const summary = JSON.parse(readFileSync(path.join(f.stems, `${TAKE}.loudness.json`), 'utf8'));
    assert.ok(summary.singingSeconds >= 4, JSON.stringify(summary));
    assert.equal(summary.vocalToBackingSeconds, 0);
    assert.equal(summary.vocalToBackingDb, null);
  } finally {
    f.cleanup();
  }
});

test('a Take whose stems could not start gets none, even when the disk frees up during it', async () => {
  const policy: TakeStemPolicy = { ...open, minFreeBytes: Number.MAX_SAFE_INTEGER };
  const takeDir = mkdtempSync(path.join(tmpdir(), 'relay-stems-'));
  const events: Record<string, unknown>[] = [];
  try {
    writeFileSync(path.join(takeDir, `${OTHER}.wav`), '');
    const recorder = new TakeStemRecorder({ takeDir, sampleRate: RATE, policy, log: (event) => events.push(event) });
    const silent = Buffer.alloc(FRAME * 2);
    for (let i = 0; i < 50; i += 1) recorder.append(TAKE, silent, { voice: silent, backing: silent });
    policy.minFreeBytes = 0;
    for (let i = 0; i < 50; i += 1) recorder.append(TAKE, silent, { voice: silent, backing: silent });
    assert.equal(events.filter((event) => event.event === 'skipped').length, 1, 'the disk is asked once per Take');
    record(recorder, OTHER, 1);
    recorder.settle(null);
    await recorder.shutdown();
    const files = readdirSync(path.join(takeDir, 'stems'));
    assert.ok(!files.some((name) => name.startsWith(TAKE)), files.join());
    assert.ok(files.includes(`${OTHER}-voice.wav`), 'the next Take tries again');
  } finally {
    rmSync(takeDir, { recursive: true, force: true });
  }
});

test('the loudness summary splits a Take by the song each stretch carried', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.takeDir, `${TAKE}.wav`), '');
    const recorder = f.recorder();
    record(recorder, TAKE, 6, 'songA', -30);
    record(recorder, TAKE, 6, 'songB', -20);
    recorder.settle(null);
    await recorder.shutdown();
    const summary = JSON.parse(readFileSync(path.join(f.stems, `${TAKE}.loudness.json`), 'utf8'));
    assert.deepEqual(summary.songs.map((part: { song: string }) => part.song), ['songA', 'songB']);
    const [a, b] = summary.songs;
    assert.equal(a.startSecond, 0);
    assert.equal(b.startSecond, 6);
    assert.equal(a.seconds + b.seconds, 12);
    assert.ok(Math.abs(a.backingLufs - -33) < 0.3 && Math.abs(b.backingLufs - -23) < 0.3, JSON.stringify(summary.songs));
    assert.ok(a.vocalToBackingDb.p50 - b.vocalToBackingDb.p50 > 8, 'the louder song leaves the voice 10 dB less ahead');
  } finally {
    f.cleanup();
  }
});

/** Stems of a kept Take, last written `ageDays` ago. */
function agedStems(f: ReturnType<typeof fixture>, takeId: string, ageDays: number) {
  mkdirSync(f.stems, { recursive: true });
  writeFileSync(path.join(f.takeDir, `${takeId}.wav`), '');
  const at = (Date.now() - ageDays * 24 * 60 * 60 * 1000) / 1000;
  for (const name of [`${takeId}-voice.wav`, `${takeId}-backing.wav`, `${takeId}.loudness.json`]) {
    writeFileSync(path.join(f.stems, name), 'x');
    utimesSync(path.join(f.stems, name), at, at);
  }
}

test('stems recorded before still age out when recording stems is turned off', () => {
  const f = fixture({ enabled: false, maxAgeMs: 7 * 24 * 60 * 60 * 1000 });
  try {
    agedStems(f, TAKE, 8);
    f.recorder();
    assert.deepEqual(readdirSync(f.stems), []);
  } finally {
    f.cleanup();
  }
});

test('turned off with no stems folder, nothing is created', () => {
  const f = fixture({ enabled: false });
  try {
    f.recorder();
    assert.equal(existsSync(f.stems), false);
  } finally {
    f.cleanup();
  }
});

test('a Take skipped for free space still clears stems past their age', async () => {
  const f = fixture({ maxAgeMs: 7 * 24 * 60 * 60 * 1000 });
  try {
    const recorder = f.recorder();
    // Expired after startup's prune, and the disk is then short.
    agedStems(f, OTHER, 8);
    (recorder as any).options.policy = { ...open, maxAgeMs: 7 * 24 * 60 * 60 * 1000, minFreeBytes: Number.MAX_SAFE_INTEGER };
    record(recorder, TAKE, 0.1);
    recorder.settle(null);
    await recorder.shutdown();
    assert.ok(f.events.some((event) => event.event === 'skipped' && event.reason === 'free-space'));
    assert.deepEqual(readdirSync(f.stems), []);
  } finally {
    f.cleanup();
  }
});

/**
 * The stems' floor was a fixed 2 GiB, below the 3 GiB the Pi keeps free for
 * the Take itself: stems could take the Take's room and get a Start refused.
 */
test('the stems keep clear of the Take\'s own free-space reserve', () => {
  const GIB = 1024 ** 3;
  const keys = ['RELAY_TAKE_MIN_FREE_GIB', 'RELAY_TAKE_STEM_MIN_FREE_GIB'] as const;
  const saved = keys.map((key) => process.env[key]);
  const policyWith = (take: string | undefined, stem: string | undefined) => {
    if (take === undefined) delete process.env.RELAY_TAKE_MIN_FREE_GIB; else process.env.RELAY_TAKE_MIN_FREE_GIB = take;
    if (stem === undefined) delete process.env.RELAY_TAKE_STEM_MIN_FREE_GIB; else process.env.RELAY_TAKE_STEM_MIN_FREE_GIB = stem;
    return takeStemPolicyFromEnv().minFreeBytes / GIB;
  };
  try {
    assert.equal(policyWith(undefined, undefined), 2, 'the defaults: 1 GiB reserve, stems 1 GiB above it');
    assert.equal(policyWith('3', undefined), 4, 'the Pi: stems stop 1 GiB above the Take\'s 3 GiB');
    assert.equal(policyWith('3', '5'), 5, 'a higher floor is kept');
    assert.equal(policyWith('3', '2'), 3, 'a floor below the Take\'s reserve is raised to it');
  } finally {
    keys.forEach((key, index) => {
      if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index];
    });
  }
});

const tracksOf = (takeId: string) => ({ voice: `/takes/${takeId}/voice.wav`, music: `/takes/${takeId}/music.wav` });

test('a Take in which voice and song were both heard offers them apart, also after a restart, until its stems go', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.takeDir, `${TAKE}.wav`), '');
    let changes = 0;
    const recorder = new TakeStemRecorder({
      takeDir: f.takeDir, sampleRate: RATE, policy: open, log: () => {}, onTracksChange: () => { changes += 1; },
    });
    record(recorder, TAKE, 1);
    assert.equal(recorder.tracksFor(TAKE), null, 'not while it records');
    recorder.settle(null);
    await recorder.shutdown();
    assert.deepEqual(recorder.tracksFor(TAKE), tracksOf(TAKE));
    assert.equal(changes, 1);

    const restarted = new TakeStemRecorder({
      takeDir: f.takeDir, sampleRate: RATE, policy: open, log: () => {}, onTracksChange: () => { changes += 1; },
    });
    assert.deepEqual(restarted.tracksFor(TAKE), tracksOf(TAKE));
    assert.equal(changes, 1, 'what a start finds is not a change');

    // The Take leaves; its stems and the offer follow at the next Take.
    rmSync(path.join(f.takeDir, `${TAKE}.wav`));
    record(restarted, OTHER, 0.1);
    assert.equal(restarted.tracksFor(TAKE), null);
    assert.equal(changes, 2);
    await restarted.shutdown();
  } finally {
    f.cleanup();
  }
});

test('a Take without a song, or with a stem missing, offers no tracks', async () => {
  const f = fixture();
  try {
    for (const takeId of [TAKE, OTHER]) writeFileSync(path.join(f.takeDir, `${takeId}.wav`), '');
    const recorder = f.recorder();
    record(recorder, TAKE, 1, null, -200);
    record(recorder, OTHER, 1);
    recorder.settle(null);
    await recorder.shutdown();
    assert.equal(recorder.tracksFor(TAKE), null, 'silent song');
    assert.deepEqual(recorder.tracksFor(OTHER), tracksOf(OTHER));
    rmSync(path.join(f.stems, `${OTHER}-backing.wav`));
    assert.equal(f.recorder().tracksFor(OTHER), null, 'half of it');
  } finally {
    f.cleanup();
  }
});

test('tracks kept from before are still offered when recording stems is turned off', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.takeDir, `${TAKE}.wav`), '');
    const recorder = f.recorder();
    record(recorder, TAKE, 1);
    recorder.settle(null);
    await recorder.shutdown();
    const off = new TakeStemRecorder({ takeDir: f.takeDir, sampleRate: RATE, policy: { ...open, enabled: false }, log: () => {} });
    assert.deepEqual(off.tracksFor(TAKE), tracksOf(TAKE));
  } finally {
    f.cleanup();
  }
});
