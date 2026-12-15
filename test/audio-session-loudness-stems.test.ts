import assert from 'node:assert/strict';
import test from 'node:test';

import { AudioSession, type MixFrameStems } from '../src/audio-session.js';

const RATE = 48_000;
const FRAME_SAMPLES = 960;
const SECONDS = 4;

function tone(firstSample: number, hz: number, dbfs: number) {
  const amplitude = 10 ** (dbfs / 20) * 32767;
  const buffer = Buffer.alloc(FRAME_SAMPLES * 2);
  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    buffer.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * hz * (firstSample + i)) / RATE)), i * 2);
  }
  return { generation: 1, firstSampleIndex: firstSample, pcm: buffer };
}

function room() {
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 0.65, retentionMs: 5_000,
  });
  session.setMicGainDb(0);
  session.setMicExpected(true);
  session.setBackingExpected(true);
  session.start(0);
  for (let first = 0; first < RATE * SECONDS; first += FRAME_SAMPLES) {
    session.ingestMic(tone(first, 440, -12), RATE, 0);
    session.ingestBacking(tone(first, 997, -20), RATE, 0);
  }
  const frames: { frame: Buffer; stems: MixFrameStems }[] = [];
  for (let ms = 0; ms < (SECONDS - 0.2) * 1000; ms += 20) {
    session.drain((frame, _evidence, _position, stems) => frames.push({ frame, stems }), ms, 1);
  }
  return { session, frames };
}

test('the voice and song stems add up to the mixed frame once both sources are in', () => {
  const { frames } = room();
  assert.ok(frames.length > 150);
  // Past the duck ramp and the join-safety crossfade.
  for (const { frame, stems } of frames.slice(50)) {
    for (let i = 0; i < FRAME_SAMPLES; i += 1) {
      const sum = stems.voice.readInt16LE(i * 2) + stems.backing.readInt16LE(i * 2);
      assert.ok(Math.abs(sum - frame.readInt16LE(i * 2)) <= 1, `sample ${i}`);
    }
  }
  assert.ok(frames.slice(50).some(({ stems }) => stems.voice.readInt16LE(200) !== 0), 'the voice is in its stem');
  assert.ok(frames.slice(50).some(({ stems }) => stems.backing.readInt16LE(200) !== 0), 'the song is in its stem');
});

test('mix loudness reads the song as delivered and as it sits under the voice', () => {
  const { session } = room();
  const loudness = session.mixLoudness();
  const source = loudness.backingSource.shortTermLufs!;
  const backing = loudness.backing.shortTermLufs!;
  assert.ok(Math.abs(source - -23.01) < 0.1, `a -20 dBFS 997 Hz song reads -23 LUFS as delivered (${source})`);
  // 0.65 song gain and the two-source summing headroom: the -7.5 dB it sits under.
  assert.ok(Math.abs(backing - source - -7.5) < 0.2, `the song sits 7.5 dB under its source (${backing - source})`);
  assert.notEqual(loudness.voice.shortTermLufs, null);
  assert.notEqual(loudness.mix.shortTermLufs, null);
});

function balancedRoom(balanceDb: number, songDbfs = -20, voiceDbfs = -12) {
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 0.65, retentionMs: 5_000,
  });
  session.setMicGainDb(0);
  session.setMicExpected(true);
  session.setBackingExpected(true);
  session.setBackingBalanceDb(balanceDb);
  session.start(0);
  for (let first = 0; first < RATE * SECONDS; first += FRAME_SAMPLES) {
    session.ingestMic(tone(first, 440, voiceDbfs), RATE, 0);
    session.ingestBacking(tone(first, 997, songDbfs), RATE, 0);
  }
  const frames: { frame: Buffer; stems: MixFrameStems }[] = [];
  for (let ms = 0; ms < (SECONDS - 0.2) * 1000; ms += 20) {
    session.drain((frame, _evidence, _position, stems) => frames.push({ frame, stems }), ms, 1);
  }
  return { session, frames };
}

test('the song-follows-voice gain moves only the song against the voice; 0 dB changes nothing', () => {
  const neutral = room();
  const zero = balancedRoom(0);
  assert.deepEqual(zero.frames.map(({ frame }) => frame), neutral.frames.map(({ frame }) => frame), '0 dB is byte-identical');

  const cut = balancedRoom(-6).session.mixLoudness();
  const base = neutral.session.mixLoudness();
  const balance = (l: typeof base) => l.voice.shortTermLufs! - l.backing.shortTermLufs!;
  assert.ok(Math.abs(balance(cut) - balance(base) - 6) < 0.2, `6 dB more voice over the song (${balance(cut) - balance(base)})`);
  assert.ok(Math.abs(cut.voiceSource.shortTermLufs! - base.voiceSource.shortTermLufs!) < 0.01, 'the voice before headroom is untouched');
});

test('a song raised under the voice never clips the sum: the headroom follows the song gain in use', () => {
  // A voice at the limiter ceiling and a full-scale song raised 6 dB.
  const { frames, session } = balancedRoom(6, -0.1, 0);
  assert.ok(Math.abs(session.backingBalanceDb - 6) < 0.01, 'the glide reaches its target');
  for (const { frame } of frames.slice(50)) {
    for (let i = 0; i < FRAME_SAMPLES; i += 1) {
      const value = frame.readInt16LE(i * 2);
      assert.ok(value > -32768 && value < 32767, `sample ${i} = ${value}`);
    }
  }
});

test('with the voice compressor and the output level on, the room still never clips', () => {
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 0.65, retentionMs: 5_000,
    voiceCompressor: true,
    mixOutputLoudness: { targetLufs: -10, maxBoostDb: 10, maxCutDb: 6, rateDbPerSecond: 10 },
  });
  session.setMicGainDb(0);
  session.setMicExpected(true);
  session.setBackingExpected(true);
  session.start(0);
  const seconds = 8;
  for (let first = 0; first < RATE * seconds; first += FRAME_SAMPLES) {
    // Quiet first, so the voice's floor is known; then loud and soft lines.
    const voiceDbfs = first < RATE ? -70 : first % RATE < RATE / 2 ? -6 : -20;
    session.ingestMic(tone(first, 440, voiceDbfs), RATE, 0);
    session.ingestBacking(tone(first, 997, -3), RATE, 0);
  }
  let clipped = 0;
  for (let ms = 0; ms < (seconds - 0.2) * 1000; ms += 20) {
    session.drain((_frame, evidence) => { clipped += evidence.clippedSamples; }, ms, 1);
  }
  assert.equal(clipped, 0);
  const { compressor, output } = session.dynamicsStatus();
  assert.notEqual(compressor!.singingDbfs, null, 'the compressor heard the voice');
  assert.ok(compressor!.makeupDb > 0, 'and compresses it');
  assert.ok(output!.gainDb !== 0, `the output level moved (${output!.gainDb})`);
});

test('a Mic turned up far too hot no longer sings into the limiter, and turning it down is heard at once', () => {
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 0.65, retentionMs: 5_000, voiceCompressor: true,
  });
  session.setMicGainDb(30);
  session.setMicExpected(true);
  session.start(0);
  const turnedDownMs = 8_000;
  let heavy = 0, samples = 0;
  for (let ms = 0; ms < 10_000; ms += 20) {
    const first = (ms / 1000) * RATE;
    const ahead = first + FRAME_SAMPLES;
    // Singing that reaches 12 dB past full scale at this gain.
    for (const at of ms === 0 ? [0, ahead] : [ahead]) {
      session.ingestMic(tone(at, 440, at < RATE ? -90 : at % RATE < RATE / 2 ? -18 : -30), RATE, ms);
    }
    if (ms === turnedDownMs) {
      const before = session.dynamicsStatus().compressor!.trimDb;
      assert.ok(before > 10, `the trim holds the voice down (${before})`);
      session.setMicGainDb(20);
      assert.ok(Math.abs(session.dynamicsStatus().compressor!.trimDb - (before - 10)) < 0.11,
        'a lower gain takes its part of the trim off with it');
    }
    session.drain((_frame, evidence) => {
      if (ms < 4_000) return;
      heavy += evidence.heavyLimitedSamples ?? 0;
      samples += FRAME_SAMPLES;
    }, ms, 1);
  }
  assert.ok(heavy / samples < 0.1, `held down 3 dB or more ${(100 * heavy / samples).toFixed(0)}% of the time`);
});

test('the gains reported for a voice are the gains its samples got', () => {
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 0.65, retentionMs: 5_000, voiceCompressor: true,
  });
  session.setMicGainDb(30);
  session.setMicExpected(true);
  session.start(0);
  for (let first = 0; first < RATE * 8; first += FRAME_SAMPLES) {
    session.ingestMic(tone(first, 440, first < RATE ? -90 : -24), RATE, 0);
  }
  let peak = 0;
  for (let ms = 0; ms < 7_000; ms += 20) {
    session.drain((_frame, _evidence, _position, stems) => {
      if (ms < 6_900) return;
      for (let i = 0; i < stems.voice.length; i += 2) peak = Math.max(peak, Math.abs(stems.voice.readInt16LE(i)) / 32768);
    }, ms, 1);
  }
  const gains = session.adjustmentGains();
  assert.ok(gains.voiceTrim! < -5, `the trim is at work (${gains.voiceTrim})`);
  assert.equal(gains.output, null, 'the output level is off here');
  // A steady tone, alone: sung peak + Mic gain + every stage = what came out.
  const expected = -24 + 30 + gains.voiceTrim! + gains.voiceDynamics! + gains.voiceLimiter;
  assert.ok(Math.abs(20 * Math.log10(peak) - expected) < 0.3,
    `heard ${(20 * Math.log10(peak)).toFixed(2)} dBFS, the gains say ${expected.toFixed(2)}`);
});

/**
 * A quiet singer, then a loud one: with the Mic down for a second between
 * them, or handed straight over. PCM arrives as it would live, a frame ahead.
 * Returns the room's final output, sample by sample.
 */
function handOver(outputLevel: boolean, gap: boolean, voiceArrivesMs = 100) {
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 0.65, retentionMs: 5_000,
    mixOutputLoudness: outputLevel ? { targetLufs: -18, maxBoostDb: 10, maxCutDb: 6, rateDbPerSecond: 10 } : null,
  });
  session.setMicGainDb(0);
  session.setMicExpected(true);
  session.setBackingExpected(true);
  session.start(0);
  const seconds = 9;
  const handAt = gap ? 7 : 6;
  const out: number[] = [];
  let boostBeforeHandOver = 0;
  for (let ms = 0; ms < (seconds - 0.2) * 1000; ms += 20) {
    const first = (ms / 1000) * RATE;
    for (const ahead of ms === 0 ? [0, FRAME_SAMPLES] : [FRAME_SAMPLES]) {
      const at = first + ahead;
      const t = at / RATE;
      session.ingestBacking(tone(at, 997, -30), RATE, 0);
      // The next singer is heard `voiceArrivesMs` after the hand-over: their
      // capture starts on the claim and travels to the room.
      const nextFrom = handAt + voiceArrivesMs / 1000;
      const level = t < 1 ? -80 : t < 6 ? -40 : t < nextFrom ? -80 : -6;
      if (!(gap && t >= 6 && t < 7)) session.ingestMic(tone(at, 440, level), RATE, 0);
    }
    if (ms === 6000) {
      boostBeforeHandOver = session.dynamicsStatus().output?.gainDb ?? 0;
      if (gap) session.setMicExpected(false);
      else session.micVoiceChanged();
    }
    if (gap && ms === 7000) {
      session.setMicExpected(true);
      session.micVoiceChanged();
    }
    session.drain((frame) => {
      for (let i = 0; i < FRAME_SAMPLES; i += 1) out.push(frame.readInt16LE(i * 2) / 32768);
    }, ms, 1);
  }
  return { out, boostBeforeHandOver, handAt };
}

for (const gap of [true, false]) {
  test(`the next singer's first word comes out as loud as without the output level (${gap ? 'Mic down between' : 'handed straight over'})`, () => {
    const leveled = handOver(true, gap);
    const plain = handOver(false, gap);
    assert.ok(leveled.boostBeforeHandOver >= 9, `the quiet singer was boosted (${leveled.boostBeforeHandOver} dB)`);
    const peak = (samples: number[]) => samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
    // From the hand-over's first sample, through the first word.
    const from = Math.round(leveled.handAt * RATE);
    const to = Math.round((leveled.handAt + 0.4) * RATE);
    const leveledPeak = peak(leveled.out.slice(from, to));
    const plainPeak = peak(plain.out.slice(from, to));
    assert.ok(plainPeak > 0.1, `the loud singer is there (${plainPeak})`);
    assert.ok(20 * Math.log10(leveledPeak / plainPeak) < 0.5,
      `${(20 * Math.log10(leveledPeak / plainPeak)).toFixed(2)} dB over the unleveled room`);
  });
}

test('a voice heard at the very moment of a hand-over is held by the limiter for the 20 ms release', () => {
  const leveled = handOver(true, false, 0);
  const plain = handOver(false, false, 0);
  const peak = (samples: number[]) => samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
  const at = (seconds: number) => Math.round(seconds * RATE);
  assert.ok(peak(leveled.out.slice(at(6), at(6.02))) <= 0.9, 'never past the ceiling');
  const after = 20 * Math.log10(peak(leveled.out.slice(at(6.02), at(6.4))) / peak(plain.out.slice(at(6.02), at(6.4))));
  assert.ok(after < 0.5, `from 20 ms on, as unleveled (${after.toFixed(2)} dB)`);
});
