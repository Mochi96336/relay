import assert from 'node:assert/strict';
import test from 'node:test';

import { locateProbe, PROBE_NOTES } from '../src/calibration-probe.js';
import { probeEvidence, ProbeUnderVoice } from '../src/probe-under-voice.js';
import { talkingOver } from './support/probe-capture.js';

const RATE = 48_000;
const TARGET = Math.round(RATE * 0.375);
const capture = (seed: number, chime: { latencyMs: number; belowVoiceDb: number } | null, rate = RATE) => (
  talkingOver({ sampleRate: rate, seed, targetOffset: Math.round(rate * 0.375), chime }));

function found(seeds: number[], chime: Parameters<typeof capture>[1], rate = RATE) {
  const run = new ProbeUnderVoice();
  for (const seed of seeds) {
    const match = run.add('1:1', probeEvidence(capture(seed, chime, rate), rate, Math.round(rate * 0.375))!);
    if (match) return match;
  }
  return null;
}

test('the chime is found 18 dB under a voice that hides its shape', () => {
  let shapeFound = 0;
  const errors: number[] = [];
  for (let seed = 1; seed <= 12; seed++) {
    const latencyMs = 130 + seed * 15;
    const match = found([seed, seed + 100, seed + 200], { latencyMs, belowVoiceDb: 18 });
    assert.ok(match !== null && Math.abs(match.latencyMs - latencyMs) <= 10, `seed ${seed}: ${JSON.stringify(match)} for ${latencyMs}`);
    errors.push(match.latencyMs - latencyMs);
    const shape = locateProbe(capture(seed, { latencyMs, belowVoiceDb: 18 }), RATE);
    if (shape.correlation >= 0.5) shapeFound++;
  }
  const mean = errors.reduce((sum, error) => sum + error, 0) / errors.length;
  assert.ok(Math.abs(mean) <= 4, `${mean} ms off on average`);
  assert.ok(shapeFound <= 6, `the shape alone found ${shapeFound} of 12`);
});

test('a voice without the chime is never taken for it', () => {
  for (let run = 0; run < 40; run++) {
    assert.equal(found([run * 3 + 1000, run * 3 + 1001, run * 3 + 1002], null), null, `run ${run}`);
  }
  assert.equal(new ProbeUnderVoice().add('1:1', probeEvidence(new Int16Array(RATE * 2), RATE, TARGET)!), null, 'nor silence');
});

test('a chord held through the window is not the chime, though it has all its pitches', () => {
  for (const level of [30, 300, 3_000]) {
    for (let run = 0; run < 4; run++) {
      const heard = new ProbeUnderVoice();
      for (let attempt = 0; attempt < 3; attempt++) {
        const chord = Int16Array.from({ length: RATE * 1.5 }, (_, i) => Math.round(PROBE_NOTES.reduce((sum, note, k) => (
          sum + level * Math.sin(2 * Math.PI * note.frequencyHz * i / RATE + k + run + attempt)), 0)));
        assert.equal(heard.add('1:1', probeEvidence(chord, RATE, TARGET)!), null, `level ${level}, run ${run}, attempt ${attempt}`);
      }
    }
  }
});

test('attempts add up: what one leaves open, three settle', () => {
  const chime = { latencyMs: 220, belowVoiceDb: 24 };
  let first = 0, third = 0;
  for (let seed = 1; seed <= 12; seed++) {
    if (found([seed], chime)) first++;
    const match = found([seed, seed + 100, seed + 200], chime);
    if (match) { third++; assert.ok(Math.abs(match.latencyMs - 220) <= 10, JSON.stringify(match)); }
  }
  assert.ok(third > first, `${first} after one attempt, ${third} after three`);
});

test('another capture starts over', () => {
  const evidence = probeEvidence(capture(1, { latencyMs: 220, belowVoiceDb: 6 }), RATE, TARGET)!;
  const half = evidence.map((value) => value * 0.035 / Math.max(...evidence));
  const same = new ProbeUnderVoice();
  assert.equal(same.add('1:1', half), null);
  assert.equal(same.add('1:1', half)?.attempts, 2);
  const other = new ProbeUnderVoice();
  other.add('1:1', half);
  assert.equal(other.add('1:2', half), null);
});

test('it works at other capture rates, and a capture that is too short gives no evidence', () => {
  const match = found([1, 101, 201], { latencyMs: 200, belowVoiceDb: 12 }, 44_100);
  assert.ok(match !== null && Math.abs(match.latencyMs - 200) <= 5, JSON.stringify(match));
  const last = PROBE_NOTES.at(-1)!.offsetMs;
  const needed = TARGET + (400 + last + 30) * RATE / 1000;
  assert.notEqual(probeEvidence(new Int16Array(needed), RATE, TARGET), null);
  assert.equal(probeEvidence(new Int16Array(needed - 1), RATE, TARGET), null);
  assert.equal(probeEvidence(new Int16Array(needed), RATE, -RATE), null);
});
