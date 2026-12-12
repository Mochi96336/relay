import assert from 'node:assert/strict';
import test from 'node:test';

import { AudioSession, type MixFrameStems } from '../src/audio-session.js';
import { VoiceReverb } from '../src/voice-reverb.js';

const RATE = 48_000;
const FRAME_SAMPLES = 960;

const energyDb = (x: ArrayLike<number>, from = 0, to = x.length) => {
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += x[i] * x[i];
  return 10 * Math.log10(sum + 1e-30);
};

test('nothing comes back for 25 ms, then a room that dies away in about 1.2 s', () => {
  const reverb = new VoiceReverb(RATE);
  const wet = new Float64Array(4 * RATE).map((_, i) => reverb.wetFor(i === 0 ? 1 : 0));
  const preDelay = Math.round(0.025 * RATE);
  for (let i = 0; i < preDelay; i += 1) assert.equal(wet[i], 0, `sample ${i}`);
  // Backward-integrated energy, its fall from -5 to -25 dB doubled into an RT60 (T20).
  const tail = new Float64Array(wet.length);
  let sum = 0;
  for (let i = wet.length - 1; i >= 0; i -= 1) tail[i] = sum += wet[i] * wet[i];
  const at = (db: number) => tail.findIndex((e) => 10 * Math.log10(e / tail[0]) < db) / RATE;
  const rt60 = 3 * (at(-25) - at(-5));
  assert.ok(rt60 > 1.0 && rt60 < 1.4, `RT60 ${rt60.toFixed(2)} s`);
});

test('the low end and the top are not sent', () => {
  const level = (hz: number) => {
    const reverb = new VoiceReverb(RATE);
    const wet = new Float64Array(2 * RATE).map((_, i) => reverb.wetFor(0.1 * Math.sin((2 * Math.PI * hz * i) / RATE)));
    return energyDb(wet, RATE);
  };
  const mid = level(1_000);
  assert.ok(level(60) < mid - 20, `60 Hz ${(level(60) - mid).toFixed(1)} dB against 1 kHz`);
  assert.ok(level(14_000) < mid - 15, `14 kHz ${(level(14_000) - mid).toFixed(1)} dB against 1 kHz`);
});

test('on a voice-like signal it sits about 18 dB under the voice, and a reset leaves no tail', () => {
  const reverb = new VoiceReverb(RATE);
  let state = 1;
  let low = 0;
  const voice = new Float64Array(6 * RATE).map((_, i) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    low = 0.9 * low + 0.1 * (state / 2 ** 31 - 1);
    // Phrases with gaps, around 200 Hz-2 kHz.
    return Math.floor(i / (0.75 * RATE)) % 2 === 0 ? 0.3 * low * Math.sin((2 * Math.PI * 220 * i) / RATE) : 0;
  });
  const wet = voice.map((x) => reverb.wetFor(x));
  const under = energyDb(wet, RATE) - energyDb(voice, RATE);
  assert.ok(under > -22 && under < -14, `${under.toFixed(1)} dB under the voice`);
  reverb.reset();
  for (let i = 0; i < RATE; i += 1) assert.equal(reverb.wetFor(0), 0);
});

/** A tone voice over a tone song for `seconds`; the room's frames and stems. */
function room(options: { voiceReverb: boolean; premixed?: boolean }, seconds = 3) {
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 0.65, retentionMs: 5_000, voiceReverb: options.voiceReverb,
  });
  session.setMicGainDb(0);
  session.setMicExpected(true);
  session.setBackingExpected(true);
  if (options.premixed) session.setMicPremixed(true);
  session.start(0);
  const tone = (first: number, hz: number, amplitude: number) => {
    const pcm = Buffer.alloc(FRAME_SAMPLES * 2);
    for (let i = 0; i < FRAME_SAMPLES; i += 1) pcm.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * hz * (first + i)) / RATE)), i * 2);
    return { generation: 1, firstSampleIndex: first, pcm };
  };
  for (let first = 0; first < RATE * seconds; first += FRAME_SAMPLES) {
    session.ingestMic(tone(first, 440, 8_000), RATE, 0);
    session.ingestBacking(tone(first, 997, 3_000), RATE, 0);
  }
  const frames: { frame: Buffer; stems: MixFrameStems }[] = [];
  for (let ms = 0; ms < (seconds - 0.2) * 1000; ms += 20) {
    session.drain((frame, _evidence, _position, stems) => frames.push({ frame, stems }), ms, 1);
  }
  return frames;
}

test('in the room: the reverb is in the mix, the voice stem stays dry, and a premixed capture gets none', () => {
  const dry = room({ voiceReverb: false });
  const wet = room({ voiceReverb: true });
  assert.equal(dry.length, wet.length);
  assert.ok(dry.every((f, k) => f.stems.voice.equals(wet[k].stems.voice)), 'the voice stem is the dry voice');
  assert.ok(dry.some((f, k) => !f.frame.equals(wet[k].frame)), 'the mix carries the reverb');

  const premixedDry = room({ voiceReverb: false, premixed: true });
  const premixedWet = room({ voiceReverb: true, premixed: true });
  assert.ok(premixedDry.every((f, k) => f.frame.equals(premixedWet[k].frame)), 'a premixed capture is mixed as without it');
});

test('a sample that is not a number is taken as silence, so the room keeps sounding', () => {
  const reverb = new VoiceReverb(RATE);
  for (let i = 0; i < RATE / 10; i += 1) reverb.wetFor(Math.sin(i / 7) * 0.3);
  reverb.wetFor(Number.NaN);
  reverb.wetFor(Number.POSITIVE_INFINITY);
  let heard = 0;
  for (let i = 0; i < RATE; i += 1) {
    const wet = reverb.wetFor(Math.sin(i / 7) * 0.3);
    assert.ok(Number.isFinite(wet), `sample ${i} is a number`);
    heard = Math.max(heard, Math.abs(wet));
  }
  assert.ok(heard > 0, 'and the reverb still sounds');
});
