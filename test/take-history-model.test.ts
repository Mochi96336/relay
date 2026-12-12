import assert from 'node:assert/strict';
import test from 'node:test';

const modelUrl = new URL('../public/take-history-model.js', import.meta.url);

function historyItem(overrides: Record<string, unknown> = {}) {
  return {
    takeId: '11111111-1111-4111-8111-111111111111',
    endedAtMs: 2_000,
    songVideoId: 'video-a',
    artifact: { url: '/takes/one.wav', durationMs: 1_000 },
    qualityVerdict: 'clean',
    recovered: false,
    ...overrides,
  };
}

test('Take history accepts only the deliberate product shape', async () => {
  const { validHistoryEntry } = await import(modelUrl.href);

  assert.equal(validHistoryEntry(historyItem()), true);
  assert.equal(validHistoryEntry({
    takeId: '11111111-1111-4111-8111-111111111111',
    endedAtMs: 2_000,
    startedByParticipantId: 'participant-a',
    stoppedByParticipantId: 'participant-b',
    stopReason: 'user',
    song: { videoId: 'video-a' },
    artifact: { url: '/takes/one.wav', durationMs: 1_000 },
    quality: { verdict: 'clean', evidence: {} },
    recovered: false,
  }), false, 'durable TakeLibraryEntry must not become the browser protocol by accident');
});

test('a ready lifecycle Take overlays lossy recovery without leaking the full TakeRecord', async () => {
  const { historyFromStatus } = await import(modelUrl.href);
  const takeId = '22222222-2222-4222-8222-222222222222';
  const recovered = historyItem({
    takeId,
    songVideoId: null,
    qualityVerdict: null,
    recovered: true,
  });

  const history = historyFromStatus({
    lifecycle: 'ready',
    history: [recovered],
    take: {
      takeId,
      endedAtMs: 3_000,
      startedByParticipantId: 'participant-a',
      stoppedByParticipantId: 'participant-a',
      stopReason: 'user',
      song: { videoId: 'video-b' },
      artifact: { url: `/takes/${takeId}.wav`, durationMs: 1_500 },
      quality: { verdict: 'review', evidence: { internal: true } },
    },
  }, []);

  assert.deepEqual(history, [{
    takeId,
    endedAtMs: 3_000,
    songVideoId: 'video-b',
    songTitle: null,
    localFileTitle: null,
    voiced: null,
    artifact: { url: `/takes/${takeId}.wav`, durationMs: 1_500 },
    qualityVerdict: 'review',
    recovered: false,
  }]);
  assert.equal('startedByParticipantId' in history[0], false);
  assert.equal('quality' in history[0], false);
});

test('a ready Take keeps the voice and music its history offers', async () => {
  const { historyFromStatus, validHistoryEntry } = await import(modelUrl.href);
  const tracks = { voice: '/takes/one/voice.wav', music: '/takes/one/music.wav' };
  const status = (history: unknown[]) => historyFromStatus({
    lifecycle: 'ready',
    history,
    take: { takeId: 'one', endedAtMs: 3_000, song: null, artifact: { url: '/takes/one.wav', durationMs: 900 } },
  }, [])[0];
  assert.deepEqual(status([historyItem({ takeId: 'one', tracks })]).tracks, tracks);
  assert.equal(status([historyItem({ takeId: 'one', tracks: null })]).tracks, undefined);
  assert.equal(validHistoryEntry(historyItem({ tracks })), true);
  assert.equal(validHistoryEntry(historyItem({ tracks: { voice: '/takes/one/voice.wav' } })), false);
});

test('Take history groups attempts by song while keeping voice and recovered recordings distinct', async () => {
  const { groupHistory } = await import(modelUrl.href);
  const groups = groupHistory([
    historyItem({ takeId: 'song-a-1', songVideoId: 'video-a' }),
    historyItem({ takeId: 'song-a-2', songVideoId: 'video-a', endedAtMs: 1_900 }),
    historyItem({ takeId: 'voice-1', songVideoId: null }),
    historyItem({ takeId: 'legacy-1', songVideoId: null, recovered: true }),
  ]);

  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((group: { key: string }) => group.key), [
    'song:video-a',
    'voice',
    'recovered',
  ]);
  assert.equal(groups[0].entries.length, 2);
  assert.equal(groups[1].entries.length, 1);
  assert.equal(groups[2].entries.length, 1);
});

test('a local file heard in the Take groups by its title; a silent one stays voice only', async () => {
  const { groupHistory, historyFromStatus, validHistoryEntry } = await import(modelUrl.href);
  const groups = groupHistory([
    historyItem({ takeId: 'local-1', songVideoId: null, localFileTitle: 'audit' }),
    historyItem({ takeId: 'local-2', songVideoId: null, localFileTitle: 'audit', endedAtMs: 1_900 }),
    historyItem({ takeId: 'local-untitled', songVideoId: null, localFileTitle: '' }),
    historyItem({ takeId: 'voice-1', songVideoId: null, localFileTitle: null }),
    historyItem({ takeId: 'older-server', songVideoId: null }),
  ]);
  assert.deepEqual(groups.map((group: { key: string }) => group.key), ['localFile:audit', 'localFile:', 'voice']);
  assert.equal(groups[0].localFileTitle, 'audit');
  assert.equal(groups[0].entries.length, 2);
  assert.equal(groups[2].entries.length, 2);
  assert.equal(validHistoryEntry(historyItem({ localFileTitle: 7 })), false);

  // The ready Take before its history arrives: only a heard file counts.
  const ready = (localFile: unknown) => historyFromStatus({
    lifecycle: 'ready',
    take: {
      takeId: 'ready', endedAtMs: 5_000,
      song: { videoId: null, localFile },
      artifact: { url: '/takes/ready.wav', durationMs: 900 },
    },
  }, [])[0].localFileTitle;
  assert.equal(ready({ title: 'audit', heard: true }), 'audit');
  assert.equal(ready({ title: null, heard: true }), '');
  assert.equal(ready({ title: 'audit', heard: false }), null);
  assert.equal(ready(undefined), null);
});

test('Take history ignores malformed status entries and preserves the last valid snapshot', async () => {
  const { historyFromStatus } = await import(modelUrl.href);
  const previous = [historyItem({ takeId: 'previous' })];

  assert.deepEqual(historyFromStatus({ lifecycle: 'idle' }, previous), previous);
  assert.deepEqual(historyFromStatus({
    lifecycle: 'idle',
    history: [{ takeId: 'broken', artifact: null }],
  }, previous), []);
});

test('a song group takes its title from its newest Take that knew it', async () => {
  const { groupHistory, validHistoryEntry } = await import(modelUrl.href);
  const groups = groupHistory([
    historyItem({ takeId: 'a-new', songVideoId: 'video-a', songTitle: null, endedAtMs: 3_000 }),
    historyItem({ takeId: 'a-mid', songVideoId: 'video-a', songTitle: 'Song A', endedAtMs: 2_000 }),
    historyItem({ takeId: 'a-old', songVideoId: 'video-a', songTitle: 'Song A (old title)', endedAtMs: 1_000 }),
    historyItem({ takeId: 'b-1', songVideoId: 'video-b' }),
  ]);
  assert.deepEqual(groups.map((group: { songTitle: string | null }) => group.songTitle), ['Song A', null]);
  assert.equal(validHistoryEntry(historyItem({ songTitle: 7 })), false);
});

test('a Take with no Mic up is the song alone; one before the count says nothing', async () => {
  const { historyFromStatus, validHistoryEntry } = await import(modelUrl.href);
  const ready = (evidence: unknown) => historyFromStatus({
    lifecycle: 'ready',
    take: {
      takeId: 'ready', endedAtMs: 5_000,
      song: { videoId: 'video-a', title: 'Song A' },
      artifact: { url: '/takes/ready.wav', durationMs: 900 },
      quality: { verdict: 'review', evidence },
    },
  }, [])[0];
  assert.equal(ready({ micExpectedSamples: 0 }).voiced, false);
  assert.equal(ready({ micExpectedSamples: 0, secondaryAudibleSamples: 480 }).voiced, true);
  assert.equal(ready({ micExpectedSamples: 480 }).voiced, true);
  assert.equal(ready({}).voiced, null);
  assert.equal(ready({}).songTitle, 'Song A');
  assert.equal(validHistoryEntry(historyItem({ voiced: 'no' })), false);
});
