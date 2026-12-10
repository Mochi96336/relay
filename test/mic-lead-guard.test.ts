import assert from 'node:assert/strict';
import test from 'node:test';
import { AudioSession } from '../src/audio-session.js';
import { MIC_MAX_LEAD_MS, MicLeadGuard } from '../src/mic-lead-guard.js';

const RATE = 48_000;
const FRAME = 960;

test('the guard refuses past the limit and logs at most every 10 s', () => {
  const lines: Record<string, unknown>[] = [];
  const guard = new MicLeadGuard(RATE, 1_000, (fields) => lines.push(fields));
  assert.equal(guard.admits('mic', RATE, 0, 0), true, 'exactly at the limit is fine');
  assert.equal(guard.admits('mic', RATE + 1, 0, 0), false);
  assert.equal(guard.admits('mic', RATE + 1, 0, 5_000), false);
  assert.equal(guard.admits('secondary', 3 * RATE, 0, 9_999), false);
  assert.deepEqual(lines, [{ voice: 'mic', leadMs: 1_000, dropped: 1 }]);
  assert.equal(guard.admits('mic', RATE + 1, 0, 10_000), false);
  assert.deepEqual(lines[1], { voice: 'mic', leadMs: 1_000, dropped: 3 });
  assert.equal(guard.admits('mic', 0, 0, 10_001), true, 'behind the clock is always fine');
});

/**
 * A Mic owner (or B) that sends PCM far faster than real time used to keep
 * all of it: the timelines are trimmed only behind the read head, and 180x
 * real time grew the Relay by ~20 MB a second until the Pi ran out of memory.
 */
test('a voice sending far ahead of real time is held to the lead limit', () => {
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 40, backingGain: 1, retentionMs: 5_000,
  });
  session.setMicExpected(true);
  session.setBackingExpected(true);
  session.start(0);
  session.attachSecondaryMic();
  const pcm = Buffer.alloc(FRAME * 2, 1);
  const originalWarn = console.warn;
  const warned: string[] = [];
  console.warn = (...args: unknown[]) => { warned.push(args.join(' ')); };
  try {
    let backing = 0;
    let voice = 0;
    let now = 0;
    // 5 s of real time at 100x: 500 s of audio offered by each voice.
    for (let tick = 0; tick < 250; tick += 1) {
      session.ingestBacking({ generation: 1, firstSampleIndex: backing, pcm }, RATE, now);
      backing += FRAME;
      for (let k = 0; k < 100; k += 1) {
        session.ingestMic({ generation: 7, firstSampleIndex: voice, pcm }, RATE, now);
        session.ingestSecondaryMic({ generation: 9, firstSampleIndex: voice, pcm }, RATE, now);
        voice += FRAME;
      }
      now += 20;
      session.drain(() => {}, now, 1);
    }
    const maxLeadSamples = ((MIC_MAX_LEAD_MS + 20) * RATE) / 1000;
    const roomSample = (now * RATE) / 1000;
    assert.ok(session.micTotalSamples - roomSample <= maxLeadSamples, 'the Mic stays within the limit');
    // It got as far as the limit, and every packet after that would land
    // further ahead still: the sender's own position keeps running.
    assert.ok(session.micTotalSamples > ((MIC_MAX_LEAD_MS - 1_000) * RATE) / 1000, 'it was let up to the limit');
    assert.ok(session.secondaryMicTotalSamples - roomSample <= maxLeadSamples, 'so does B');

    // A refused packet places nothing.
    const refused = session.ingestMic({ generation: 7, firstSampleIndex: voice, pcm }, RATE, now);
    assert.equal(refused.samples.length, 0);
    assert.equal(refused.captureRestarted, false);
  } finally {
    console.warn = originalWarn;
    session.stop();
  }
  // Two voices, one shared 10 s log interval: one line in 5 s.
  assert.equal(warned.filter((line) => line.startsWith('[mic-lead]')).length, 1);
});
