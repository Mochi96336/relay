import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/take-balance.mjs', import.meta.url));
const COMPLETE = 'bbbbbbbb-0000-4000-8000-000000000000';
const HALF = 'aaaaaaaa-0000-4000-8000-000000000000';
const SONG_ONLY = 'cccccccc-0000-4000-8000-000000000000';

function wav(file: string, amplitude: number, seconds = 1) {
  const samples = 48_000 * seconds;
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) data.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / 48_000)), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.byteLength, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(48_000, 24); header.writeUInt32LE(96_000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.byteLength, 40);
  writeFileSync(file, Buffer.concat([header, data]));
}

function takes() {
  const dir = mkdtempSync(path.join(tmpdir(), 'take-balance-'));
  mkdirSync(path.join(dir, 'stems'));
  wav(path.join(dir, 'stems', `${COMPLETE}-voice.wav`), 4000);
  wav(path.join(dir, 'stems', `${COMPLETE}-backing.wav`), 2000);
  wav(path.join(dir, 'stems', `${HALF}-voice.wav`), 4000);
  wav(path.join(dir, 'stems', `${SONG_ONLY}-backing.wav`), 2000);
  return { dir, run: (...args: string[]) => spawnSync(process.execPath, [script, '--dir', dir, ...args], { encoding: 'utf8' }), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a Take missing a stem is passed over, and the others are still analysed', () => {
  const t = takes();
  try {
    const all = t.run();
    assert.equal(all.status, 0, all.stderr);
    assert.match(all.stderr, /aaaaaaaa skipped: .*-backing\.wav is missing/);
    assert.match(all.stderr, /cccccccc skipped: .*-voice\.wav is missing/, 'a Take left with only its song is named too');
    assert.match(all.stdout, /^bbbbbbbb /m);

    const named = t.run(HALF);
    assert.equal(named.status, 1, 'a Take asked for by name and not analysable is an error');
  } finally {
    t.cleanup();
  }
});

test('a gain that is not a number stops the remix instead of writing silence', () => {
  const t = takes();
  try {
    const out = path.join(t.dir, 'remix.wav');
    const bad = t.run('--remix', COMPLETE, '--voice-db', '-3dB', '--out', out);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--voice-db takes a number of dB/);
    assert.equal(existsSync(out), false);
    assert.equal(t.run('--remix', COMPLETE, '--backing-db', '', '--out', out).status, 2);
    assert.equal(t.run('--remix', COMPLETE, '--voice-db', '-3', '--out', out).status, 0);
    assert.equal(existsSync(out), true);
  } finally {
    t.cleanup();
  }
});

test('stems of different lengths are named; the remix keeps the longer one whole', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'take-balance-uneven-'));
  try {
    mkdirSync(path.join(dir, 'stems'));
    wav(path.join(dir, 'stems', `${COMPLETE}-voice.wav`), 4000, 1);
    wav(path.join(dir, 'stems', `${COMPLETE}-backing.wav`), 2000, 2);
    const run = (...args: string[]) => spawnSync(process.execPath, [script, '--dir', dir, ...args], { encoding: 'utf8' });

    const analysed = run();
    assert.equal(analysed.status, 0, analysed.stderr);
    assert.match(analysed.stderr, /bbbbbbbb stems differ: voice 1\.0 s, song 2\.0 s; only the time both cover is analysed/);

    const out = path.join(dir, 'remix.wav');
    const remixed = run('--remix', COMPLETE, '--out', out);
    assert.equal(remixed.status, 0, remixed.stderr);
    assert.match(remixed.stderr, /stems differ: .*padded with silence/);
    assert.equal(readFileSync(out).readUInt32LE(40), 2 * 48_000 * 2, 'two seconds, not one');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
