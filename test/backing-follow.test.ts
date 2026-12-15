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

/** A Mic heard quiet first, long enough for a steady floor to be learned, before it sings. */
function withFloor(f: BackingFollow, floor = -55) {
  run(f, 3, { voice: floor, song: -18 });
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
  // A steady noise floor takes longer to learn than one with a quiet moment in it.
  run(loud, 15, { voice: -35, song: -18 });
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

test('a second song\'s late prediction is taken while that song has not been followed, whatever the first one did', () => {
  const f = follow();
  withFloor(f);
  f.songChanged(-10, null);
  run(f, 30, { voice: -40, song: -10 });
  assert.equal(f.gainDb, -12, 'the first song cut to the bound');
  f.songChanged(null, f.singingVoiceLufs());
  run(f, 4, { voice: -55, song: -23 }); // the intro, nobody singing
  const late = f.predictionArrived(-23, null);
  assert.equal(late, 5, 'the second song starts from its own prediction');
});

test('a singer who starts at once is heard singing; steady room noise only briefly', () => {
  const singer = follow();
  singer.songChanged(-18, null);
  let sung = 0;
  for (let ms = 0; ms < 2000; ms += 20) {
    singer.observe({ elapsedMs: 20, voiceMomentaryLufs: -25, voiceShortTermLufs: -25, songShortTermLufs: -18, active: true });
    if (singer.status().singing) sung += 20;
  }
  assert.ok(sung >= 1900, `steady -25 LUFS from the first block reads as singing (${sung} ms of 2000)`);

  const room = follow();
  room.songChanged(-18, null);
  let noisy = 0;
  for (let ms = 0; ms < 30_000; ms += 20) {
    room.observe({ elapsedMs: 20, voiceMomentaryLufs: -45, voiceShortTermLufs: -45, songShortTermLufs: -18, active: true });
    if (room.status().singing) noisy += 20;
  }
  assert.ok(noisy <= 2100, `steady -45 LUFS noise reads as singing about 2 s at most (${noisy} ms)`);
  assert.equal(room.gainDb, 0, 'inside the song change\'s settle, so the gain never moved for it');

  const known = follow();
  known.ownerChanged(-18, null, -55);
  run(known, 8, { voice: -25, song: -18 });
  assert.equal(known.status().singing, true, 'a remembered floor keeps a long first note singing');
});

test('the memory learns the owner\'s own Mic, not a second singer, and starts over when its gain moves', () => {
  const f = follow();
  withFloor(f);
  f.songChanged(-18, null);
  for (let ms = 0; ms < 10_000; ms += 20) {
    // The second singer is loud; the owner sings at -30 under them.
    f.observe({ elapsedMs: 20, voiceMomentaryLufs: -20, voiceShortTermLufs: -20, ownVoiceMomentaryLufs: -30, songShortTermLufs: -18, active: true });
  }
  assert.ok(Math.abs(f.singingVoiceLufs()! - -30) < 0.1, String(f.singingVoiceLufs()));

  const silentOwner = follow();
  withFloor(silentOwner);
  silentOwner.songChanged(-18, null);
  for (let ms = 0; ms < 10_000; ms += 20) {
    silentOwner.observe({ elapsedMs: 20, voiceMomentaryLufs: -20, voiceShortTermLufs: -20, ownVoiceMomentaryLufs: -56, songShortTermLufs: -18, active: true });
  }
  assert.equal(silentOwner.singingVoiceLufs(), null, 'an owner who did not sing learns nothing from the duet');

  const floorBefore = f.ownFloorLufs()!;
  f.micGainChanged(6);
  assert.equal(f.singingVoiceLufs(), null, 'what was sung at the old gain was kept by the caller, not mixed with the new');
  assert.ok(Math.abs(f.ownFloorLufs()! - floorBefore - 6) < 1e-9, 'the floor moved with the gain');
});

/** A voice over its own tablet's speaker: phrases at `voice`, breaths no quieter than the speaker at `bleed`. */
function singOverSpeaker(f: BackingFollow, seconds: number, { voice = -17, bleed = -23, song = -18 } = {}) {
  let sung = 0;
  let phrases = 0;
  for (let ms = 0; ms < seconds * 1000; ms += 100) {
    const breath = ms % 4_000 >= 3_500;
    f.observe({
      elapsedMs: 100,
      voiceMomentaryLufs: breath ? bleed : voice,
      voiceShortTermLufs: voice,
      songShortTermLufs: song,
      active: true,
    });
    if (breath) continue;
    phrases += 1;
    if (f.status().singing) sung += 1;
  }
  return sung / phrases;
}

test('a singer who never leaves a quiet moment keeps being followed', () => {
  const f = follow();
  withFloor(f, -45);
  f.songChanged(-18, null);
  assert.ok(singOverSpeaker(f, 180) > 0.99, 'three minutes over the singer\'s own speaker');
  // The song drops 6 dB in the fourth minute: the gain still answers it.
  const before = f.gainDb;
  singOverSpeaker(f, 10, { song: -24 });
  assert.ok(Math.abs(f.gainDb - (before + 6)) < 0.2, `${before} -> ${f.gainDb}`);
  run(f, 60, { voice: -24, song: -18 });
  assert.equal(f.status().singing, false, 'the speaker alone, 7 dB under the voice, is not singing');
});

test('a steady room never becomes a voice by having once stood over its floor', () => {
  const f = follow();
  withFloor(f, -60);
  run(f, 60, { voice: -42, song: -18 }); // a fan is switched on
  assert.equal(f.status().singing, false);
});

test('how loud a voice sings moves with its gain and is forgotten for the next singer', () => {
  const f = follow();
  withFloor(f, -45);
  singOverSpeaker(f, 120);
  f.micGainChanged(-8);
  assert.ok(singOverSpeaker(f, 60, { voice: -25, bleed: -31 }) > 0.99, 'the same voice, 8 dB down');
  f.ownerChanged(-18, null, -30);
  run(f, 2, { voice: -25, song: -18 });
  assert.equal(f.status().singing, false, 'the next singer is judged by their own floor');
});
