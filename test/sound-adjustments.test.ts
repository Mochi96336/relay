import assert from 'node:assert/strict';
import test from 'node:test';

import { SoundAdjustments, type SoundAdjustmentGains } from '../src/sound-adjustments.js';

const REST: SoundAdjustmentGains = { voiceTrim: 0, voiceDynamics: 0, voiceLimiter: 0, song: 0, output: 0 };

/** A room fed one frame every 100 ms. */
function room() {
  const adjustments = new SoundAdjustments();
  let wallClockMs = 1_000_000;
  const play = (seconds: number, {
    ownerId = 'singer-a' as string | null, song = 'song-1' as string | null, singing = true,
    gains = {} as Partial<SoundAdjustmentGains>, heavyLimitShare = 0,
  } = {}) => {
    const closed = [];
    for (let i = 0; i < seconds * 10; i += 1) {
      const record = adjustments.observe({
        wallClockMs, elapsedMs: 100, ownerId, song, singing, gains: { ...REST, ...gains }, heavyLimitShare,
      });
      if (record) closed.push(record);
      wallClockMs += 100;
    }
    return closed;
  };
  return { adjustments, play, now: () => wallClockMs };
}

test('a song ends with how far each gain went and where it mostly was', () => {
  const { adjustments, play } = room();
  play(2, { gains: { voiceTrim: -6, song: 1 } });
  play(10, { gains: { voiceTrim: -3.24, song: 4 }, heavyLimitShare: 0.5 });
  play(3, { gains: { voiceTrim: 0, song: 2 } });

  const [closed] = play(1, { song: 'song-2' });
  assert.equal(closed.ownerId, 'singer-a');
  assert.equal(closed.song, 'song-1');
  assert.deepEqual(closed.record.ranges.voiceTrim, { lowDb: -6, usualDb: -3.2, highDb: 0 });
  assert.deepEqual(closed.record.ranges.song, { lowDb: 1, usualDb: 4, highDb: 4 });
  assert.equal(closed.record.sungSeconds, 15);
  assert.equal(closed.record.heavyLimitShare, 0.33);
  assert.equal(closed.record.endedAtMs! - closed.record.startedAtMs, 15_000);
  assert.deepEqual(adjustments.status().recent, [closed.record]);
});

test('between lines the gains rest or hold, so only singing counts', () => {
  const { adjustments, play } = room();
  play(6, { gains: { song: 4 } });
  play(30, { singing: false, gains: { song: -9 }, heavyLimitShare: 1 });
  const { current } = adjustments.status();
  assert.deepEqual(current!.ranges.song, { lowDb: 4, usualDb: 4, highDb: 4 });
  assert.equal(current!.sungSeconds, 6);
  assert.equal(current!.heavyLimitShare, 0);
  assert.equal(current!.nowDb.song, -9, 'what applies now is still told');
});

test('another singer, the Mic put down and a stopped mix each end the record; a Mic check leaves none', () => {
  const { adjustments, play, now } = room();
  play(6);
  assert.equal(play(6, { ownerId: 'singer-b' })[0].ownerId, 'singer-a');
  assert.equal(play(1, { ownerId: null })[0].ownerId, 'singer-b');
  assert.equal(adjustments.status().current, null);

  play(6, { song: null });
  const closed = adjustments.close(now());
  assert.equal(closed!.record.withSong, false);
  assert.equal(adjustments.close(now()), null, 'ended once');

  play(4);
  assert.deepEqual(play(1, { ownerId: null }), [], 'four seconds is not a song');
  assert.equal(adjustments.status().recent.length, 3);
});

test('a stage that is off has no figures, and status names neither the singer nor the song', () => {
  const { adjustments, play } = room();
  play(6, { gains: { voiceTrim: null, output: Number.NaN } });
  play(6, { song: 'song-2', gains: { voiceTrim: null } });
  const status = adjustments.status();
  assert.equal(status.current!.nowDb.voiceTrim, null);
  assert.equal(status.current!.ranges.voiceTrim, null);
  assert.equal(status.recent[0].ranges.output, null);
  assert.doesNotMatch(JSON.stringify(status), /singer-a|song-[12]/);
});

test('an evening keeps its last 20 songs, newest first', () => {
  const { adjustments, play } = room();
  for (let i = 0; i < 25; i += 1) play(6, { song: `song-${i}`, gains: { song: i } });
  const { recent } = adjustments.status();
  assert.equal(recent.length, 20);
  assert.equal(recent[0].ranges.song!.usualDb, 23, 'the one before the song still playing');
});
