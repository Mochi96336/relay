import assert from 'node:assert/strict';
import test from 'node:test';

import { BackingFollow, REFERENCE_SONG_LUFS } from '../src/backing-follow.js';

const BASE = 20 * Math.log10(0.65);

function follow(overrides: Partial<ConstructorParameters<typeof BackingFollow>[0]> = {}) {
  return new BackingFollow({ targetDb: 7, maxCutDb: 12, maxBoostDb: 6, rateDbPerSecond: 1, baseSongGainDb: BASE, ...overrides });
}

/** Feeds `seconds` of steady loudness in 20 ms frames. */
function run(f: BackingFollow, seconds: number, values: { voice: number | null; song: number | null; active?: boolean; momentary?: number | null }) {
  for (let ms = 0; ms < seconds * 1000; ms += 20) {
    f.observe({
      elapsedMs: 20,
      voiceMomentaryLufs: values.momentary === undefined ? values.voice : values.momentary,
      voiceShortTermLufs: values.voice,
      songShortTermLufs: values.song,
      active: values.active ?? true,
    });
  }
}

/** A Mic heard quiet first, so its floor is known before it sings. */
function withFloor(f: BackingFollow, floor = -55) {
  run(f, 1, { voice: floor, song: -18 });
}

test('a song change starts from the song alone, or from the voice this Mic sings at', () => {
  const songOnly = follow();
  assert.equal(songOnly.songChanged(-23, null), REFERENCE_SONG_LUFS - -23, 'a quiet song is raised to where songs usually sit');
  const withVoice = follow();
  const gain = withVoice.songChanged(-18, -25)!;
  // Voice -25 should sit 7 dB over the song in the mix: -18 + BASE + gain = -32.
  assert.ok(Math.abs(-18 + BASE + gain - -32) < 1e-9, String(gain));
  assert.equal(follow().songChanged(null, -30), null, 'nothing to predict from holds the gain');
  assert.equal(follow().songChanged(-40, null), 6, 'bounded by the boost limit');
  assert.equal(follow().songChanged(-18, -60), -12, 'bounded by the cut limit');
});

test('while the voice sings over the song the gain moves toward the target at its rate, then holds there', () => {
  const f = follow();
  withFloor(f);
  f.songChanged(-18, null);
  run(f, 3, { voice: -25, song: -18 }); // settle: the short-term window still holds the old song
  assert.ok(Math.abs(f.gainDb) <= 0.02, `held while settling (${f.gainDb})`);
  run(f, 2, { voice: -25, song: -18 });
  assert.ok(Math.abs(f.gainDb - -2) < 0.05, `1 dB/s for 2 s (${f.gainDb})`);
  run(f, 20, { voice: -25, song: -18 });
  const wanted = -25 - 7 - -18 - BASE;
  assert.ok(Math.abs(f.gainDb - wanted) < 1e-6, `converged on the target (${f.gainDb} vs ${wanted})`);
  assert.ok(Math.abs(f.status().balanceDb! - 7) < 0.05);
});

test('the gain holds through breaths, instrumentals, a paused song and a silent Mic', () => {
  const f = follow();
  withFloor(f);
  f.songChanged(-18, null);
  run(f, 3, { voice: -30, song: -18 });
  run(f, 3, { voice: -30, song: -18 });
  const held = f.gainDb;
  run(f, 5, { voice: -30, song: -18, momentary: -54 }); // not singing: at the floor
  assert.equal(f.gainDb, held, 'an instrumental keeps the level the song had under the voice');
  run(f, 5, { voice: -30, song: -18, active: false });
  assert.equal(f.gainDb, held, 'no live Mic over a playing song');
  run(f, 5, { voice: -30, song: -70 });
  assert.equal(f.gainDb, held, 'a song gap is not something to balance against');
});

test('a quiet Mic singing a few dB over its floor still counts as singing', () => {
  const f = follow();
  withFloor(f, -52);
  run(f, 0.2, { voice: -41, song: -18 });
  assert.equal(f.status().singing, true, '-41 over a -52 floor');
  const loud = follow();
  withFloor(loud, -35);
  run(loud, 0.2, { voice: -30, song: -18 });
  assert.equal(loud.status().singing, false, '5 dB over a noisy floor is that floor, not singing');
});

test('a late prediction is taken only before the voice has been followed', () => {
  const early = follow();
  early.songChanged(null, null);
  assert.equal(early.predictionArrived(-23, null), 5);
  const late = follow();
  withFloor(late);
  late.songChanged(null, null);
  run(late, 10, { voice: -30, song: -18 });
  const followed = late.gainDb;
  assert.equal(late.predictionArrived(-23, null), null);
  assert.equal(late.gainDb, followed);
});

test('the owner\'s singing loudness is kept for its memory and forgotten for the next singer', () => {
  const f = follow();
  withFloor(f);
  f.songChanged(-18, null);
  run(f, 10, { voice: -30, song: -18 });
  assert.ok(Math.abs(f.singingVoiceLufs()! - -30) < 0.05);
  f.ownerChanged(-18, -20);
  assert.equal(f.singingVoiceLufs(), null);
  assert.ok(Math.abs(-18 + BASE + f.gainDb - (-20 - 7)) < 1e-9, 'the next singer starts from their own voice');
});
