import assert from 'node:assert/strict';
import test from 'node:test';

import { VoiceBleedDetector } from '../src/voice-bleed-detector.js';

const RATE = 48_000;

/** Deterministic white noise (mulberry32): independent streams per seed. */
function noise(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2_147_483_648 - 1;
  };
}

/** Feeds `seconds` of a voice that is its own noise plus `copy` times the song `lagMs` late. */
function feed(detector: VoiceBleedDetector, seconds: number, copy: number, lagMs = 10, songPlaying = true) {
  const voice = noise(1 + seconds * 7);
  const song = noise(99 + seconds * 13);
  const lag = Math.round((lagMs / 1000) * RATE);
  const history = new Float64Array(lag + 1);
  for (let i = 0; i < seconds * RATE; i += 1) {
    const s = songPlaying ? 0.1 * song() : 0;
    history[i % history.length] = s;
    const late = history[(i + 1) % history.length];
    detector.push(0.1 * voice() + copy * late, s, 0.65);
  }
}

test('a voice carrying the song is told apart from one that does not, with the copy\'s level and lag', () => {
  const bleeding = new VoiceBleedDetector(RATE);
  feed(bleeding, 10, 0.2);
  assert.equal(bleeding.bleedingSong, true);
  const status = bleeding.status();
  // A 0.2 copy against the song's 0.65 in the mix: -10 dB.
  assert.ok(Math.abs(status.copyUnderSongDb! - -10.2) < 0.6, String(status.copyUnderSongDb));
  assert.ok(Math.abs(status.copyLagMs! - 10) < 0.3, String(status.copyLagMs));

  const clean = new VoiceBleedDetector(RATE);
  feed(clean, 4, 0);
  assert.equal(clean.bleedingSong, true, 'not yet shown clean after 2 blocks');
  feed(clean, 2, 0);
  assert.equal(clean.bleedingSong, false, 'clean after 3 blocks');
  assert.ok(clean.status().copyUnderSongDb! < -24);
});

test('once heard carrying the song, a Mic must stay clean 40 s; no song says nothing either way', () => {
  const detector = new VoiceBleedDetector(RATE);
  feed(detector, 6, 0);
  assert.equal(detector.bleedingSong, false);
  feed(detector, 2, 0.2);
  assert.equal(detector.bleedingSong, false, 'one block at a lag is not yet a path');
  feed(detector, 2, 0.2);
  assert.equal(detector.bleedingSong, true);
  feed(detector, 38, 0);
  assert.equal(detector.bleedingSong, true, '19 clean blocks are not enough');
  feed(detector, 2, 0);
  assert.equal(detector.bleedingSong, false);
  feed(detector, 10, 0.2, 10, false);
  assert.equal(detector.bleedingSong, false, 'a silent song proves nothing');
  detector.reset();
  assert.equal(detector.bleedingSong, true, 'a new capture starts unproven');
});

test('a voice far louder than the song is not taken for a copy of it, nor shown clean', () => {
  const detector = new VoiceBleedDetector(RATE);
  feed(detector, 6, 0);
  feed(detector, 4, 0.2);
  assert.equal(detector.bleedingSong, true);
  feed(detector, 38, 0);
  const cleanBefore = detector.status().cleanBlocks;
  const voice = noise(5);
  const song = noise(6);
  for (let i = 0; i < 10 * RATE; i += 1) detector.push(0.5 * voice(), 0.02 * song(), 0.65);
  assert.ok(detector.status().copyUnderSongDb! > -24, 'its level alone would read as a copy');
  assert.equal(detector.bleedingSong, true, 'ambiguous blocks neither convict nor clear');
  assert.equal(detector.status().cleanBlocks, cleanBefore, 'and do not count toward the 40 s');
});

test('a faint copy, under -24 dB of the song in the mix, does not count', () => {
  const detector = new VoiceBleedDetector(RATE);
  feed(detector, 10, 0.02); // -30 dB under 0.65
  assert.equal(detector.bleedingSong, false);
});

test('a copy is found from 100 ms ahead of the song to 200 ms behind it', () => {
  for (const lagMs of [-95, -10, 0, 80, 190]) {
    const detector = new VoiceBleedDetector(RATE);
    const voice = noise(11);
    const song = noise(12);
    const lag = Math.round((lagMs / 1000) * RATE);
    const samples = 10 * RATE;
    const songs = new Float64Array(samples + 2 * RATE);
    for (let i = 0; i < songs.length; i += 1) songs[i] = 0.1 * song();
    const offset = RATE; // room for a copy ahead of the song
    for (let i = 0; i < samples; i += 1) detector.push(0.1 * voice() + 0.2 * songs[offset + i - lag], songs[offset + i], 0.65);
    const status = detector.status();
    assert.equal(detector.bleedingSong, true, `${lagMs} ms`);
    assert.ok(Math.abs(status.copyLagMs! - lagMs) <= 0.2, `${lagMs} ms read as ${status.copyLagMs}`);
    assert.ok(Math.abs(status.copyUnderSongDb! - -10.2) < 0.8, `${lagMs} ms: ${status.copyUnderSongDb} dB`);
  }
});

test('a block at a wandering lag does not move the copy it reports', () => {
  // A loud voice over a quiet song can land its best match anywhere for a
  // block; a canceller moved there throws away what it learned.
  const detector = new VoiceBleedDetector(RATE);
  feed(detector, 10, 0.2, 10);
  assert.ok(Math.abs(detector.copy!.lagSamples - 480) <= 48, String(detector.copy?.lagSamples));
  feed(detector, 2, 0.2, 60);
  assert.ok(Math.abs(detector.status().copyLagMs! - 60) < 1, 'the block itself read 60 ms');
  assert.ok(Math.abs(detector.copy!.lagSamples - 480) <= 48, `still the convicted path: ${detector.copy?.lagSamples}`);
  feed(detector, 4, 0.2, 60);
  assert.ok(Math.abs(detector.copy!.lagSamples - 2880) <= 48, `a path that holds is followed: ${detector.copy?.lagSamples}`);
});
