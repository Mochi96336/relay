import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TakeStemRecorder } from '../src/take-stems.js';

const RATE = 48_000;
const FRAME = 960;
const TAKE = '0b6a2f4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

function fixture() {
  const takeDir = mkdtempSync(path.join(tmpdir(), 'relay-stems-'));
  const recorder = () => new TakeStemRecorder({
    takeDir, sampleRate: RATE, policy: { enabled: true, maxBytes: 0, maxAgeMs: 0, minFreeBytes: 0 }, log: () => {},
  });
  return { takeDir, stems: path.join(takeDir, 'stems'), recorder, cleanup: () => rmSync(takeDir, { recursive: true, force: true }) };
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

test('a premixed local file is not judged as singing: its stem is voice and song in one', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.takeDir, `${TAKE}.wav`), '');
    const recorder = f.recorder();
    const silence = Buffer.alloc(FRAME * 2);
    // 3 s of a song alone through the premixed Mic, then 3 s sung over the Robot's song.
    for (let first = 0; first < RATE * 3; first += FRAME) {
      const premix = tone(first, 997, -20);
      recorder.append(TAKE, premix, { voice: premix, backing: silence }, 'local:Song', true);
    }
    for (let first = 0; first < RATE * 3; first += FRAME) {
      const voice = tone(first, 440, -20);
      const backing = tone(first, 997, -30);
      recorder.append(TAKE, sum(voice, backing), { voice, backing }, 'video', false);
    }
    recorder.settle(null);
    await recorder.shutdown();
    const summary = JSON.parse(readFileSync(path.join(f.stems, `${TAKE}.loudness.json`), 'utf8'));
    assert.equal(summary.premixedSeconds, 3);
    assert.equal(recorder.tracksFor(TAKE), null, 'its voice track would carry a song too');
    assert.equal(summary.singingSeconds, 3, 'only the sung stretch over a separate song');
    const [local, sung] = summary.songs;
    assert.deepEqual([local.song, local.premixed, sung.song, sung.premixed], ['local:Song', true, 'video', false]);
    assert.equal(local.singingSeconds, 0);
    assert.equal(local.singingVoiceLufs, null);
    assert.equal(local.vocalToBackingDb, null);
    assert.ok(sung.singingSeconds >= 2, JSON.stringify(sung));
  } finally {
    f.cleanup();
  }
});

test('a local file only chosen or paused is not the song of the stretch', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../src/server.ts', import.meta.url), 'utf8');
  const note = server.slice(server.indexOf('function noteRoomSong('), server.indexOf('function dynamicsLog('));
  assert.match(note, /const title = snapshot\.localFile\?\.heard \? snapshot\.localFile\.title : null;/);
  assert.match(server, /takeStems\.append\(recordingTakeId, frame, stems, song, session\.micPremixed\);/);
});
