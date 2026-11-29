import assert from 'node:assert/strict';
import test from 'node:test';

import { VoiceBleedCanceller } from '../src/voice-bleed-canceller.js';

const RATE = 48_000;
const FRAME = 960;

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

/**
 * `seconds` of a music-like song, a Mic carrying it inverted 12 ms late with
 * an echo 1 ms after, and a voice at `voiceLevel`. Returns energies measured
 * over the last half.
 */
function run(options: {
  seconds?: number; voiceLevel: number; copy?: boolean; lagSamples?: number | null; pathLagSamples?: number;
  /** The phone gates its own Mic, copy and all, over this span of seconds. */
  gate?: [number, number];
  /** The copy turns over at this second: what was learned is now wrong. */
  flipAt?: number;
}) {
  const seconds = options.seconds ?? 10;
  const canceller = new VoiceBleedCanceller(RATE, FRAME);
  const songNoise = noise(3);
  const voiceNoise = noise(4);
  const n = seconds * RATE;
  const song = new Float64Array(n);
  let low = 0;
  for (let i = 0; i < n; i += 1) {
    low = 0.7 * low + 0.3 * songNoise();
    song[i] = 0.3 * low;
  }
  const pathLag = options.pathLagSamples ?? 576;
  const sums = { copy: 0, left: 0, voice: 0, voiceError: 0 };
  const outputs: number[] = [];
  const mics: number[] = [];
  /** The fade halfway through each frame. */
  const midFades: number[] = [];
  for (let f = 0; f < n / FRAME; f += 1) {
    const frame = new Int16Array(FRAME);
    for (let i = 0; i < FRAME; i += 1) frame[i] = Math.round(song[f * FRAME + i] * 32767);
    if (f % 100 === 0) {
      canceller.setPath(options.lagSamples === null ? null : { lagSamples: options.lagSamples ?? 576, copyGain: 0.35 });
    }
    const micFrame = new Int16Array(FRAME);
    const voices = new Float64Array(FRAME);
    const copies = new Float64Array(FRAME);
    for (let i = 0; i < FRAME; i += 1) {
      const t = f * FRAME + i;
      const gated = options.gate !== undefined && t >= options.gate[0] * RATE && t < options.gate[1] * RATE;
      copies[i] = gated || options.copy === false || t < pathLag + 48 ? 0 : -0.3 * song[t - pathLag] + 0.1 * song[t - pathLag - 48];
      if (options.flipAt !== undefined && t >= options.flipAt * RATE) copies[i] = -copies[i];
      voices[i] = gated ? 0 : options.voiceLevel * voiceNoise();
      micFrame[i] = Math.round((copies[i] + voices[i]) * 32767);
    }
    canceller.prepare(frame, null, micFrame);
    for (let i = 0; i < FRAME; i += 1) {
      const t = f * FRAME + i;
      const copy = copies[i];
      const voice = voices[i];
      const mic = micFrame[i] / 32768;
      const out = mic - canceller.cancel(i, mic);
      if (i === FRAME / 2) midFades.push(canceller.status().fade);
      mics.push(mic);
      outputs.push(out);
      if (t > n / 2) {
        sums.copy += copy * copy;
        sums.left += (out - voice) ** 2;
        sums.voice += voice * voice;
      }
    }
    canceller.finishFrame(true);
  }
  const db = (a: number, b: number) => 10 * Math.log10(a / b);
  return { reductionDb: db(sums.copy, sums.left), leftUnderVoiceDb: sums.voice ? db(sums.left, sums.voice) : null, canceller, outputs, mics, midFades };
}

test('a copy alone is taken out of the Mic', () => {
  const { reductionDb } = run({ voiceLevel: 0 });
  assert.ok(reductionDb > 40, `${reductionDb.toFixed(1)} dB`);
});

test('a singer as loud as the copy, from the first second, does not stop it, nor is learned', () => {
  const { reductionDb, leftUnderVoiceDb } = run({ voiceLevel: 0.03 });
  assert.ok(reductionDb > 18, `copy down ${reductionDb.toFixed(1)} dB`);
  assert.ok(leftUnderVoiceDb! < -18, `what is left, copy or harm to the voice, sits ${leftUnderVoiceDb!.toFixed(1)} dB under the voice`);
});

test('a loud singer over a faint copy is left as sung', () => {
  const { leftUnderVoiceDb } = run({ voiceLevel: 0.3 });
  assert.ok(leftUnderVoiceDb! < -18, `${leftUnderVoiceDb!.toFixed(1)} dB`);
});

test('told of a copy that is not there, it does not touch the voice', () => {
  const { leftUnderVoiceDb } = run({ voiceLevel: 0.1, copy: false });
  // The steady-state misadjustment of any LMS: the song through slightly
  // wrong taps, a faint copy some 20 dB under the voice, not a change to the
  // voice's own sound. The detector does not engage it on a clean Mic at all.
  assert.ok(leftUnderVoiceDb! < -20, `${leftUnderVoiceDb!.toFixed(1)} dB added to a clean voice`);
});

test('with no copy heard, a Mic passes untouched, sample for sample', () => {
  const canceller = new VoiceBleedCanceller(RATE, FRAME);
  canceller.setPath(null);
  assert.equal(canceller.prepare(new Int16Array(FRAME).fill(1000)), false);
  for (let i = 0; i < FRAME; i += 1) assert.equal(canceller.cancel(i, 0.25), 0);
  const ahead = new VoiceBleedCanceller(RATE, FRAME);
  ahead.setPath({ lagSamples: -7_200, copyGain: 0.3 });
  assert.equal(ahead.prepare(new Int16Array(FRAME)), false, 'a copy 150 ms ahead of the song, past what is read ahead, is left alone');
  ahead.setPath({ lagSamples: -480, copyGain: 0.3 });
  assert.equal(ahead.prepare(new Int16Array(FRAME), new Int16Array(ahead.lookaheadSamples)), true, 'one 10 ms ahead is cancelled');
});

test('a Mic that suddenly stops carrying the copy is never made louder', () => {
  // Converged on the copy, then the phone gates its Mic for 200 ms while the
  // song plays on: the whole estimate would be a copy added, inverted. On a
  // real Take that was a pop 12 dB over the Mic.
  const { outputs, mics } = run({ voiceLevel: 0.01, seconds: 6, gate: [5, 5.2] });
  const window = RATE / 200;
  let worst = -Infinity;
  for (let start = 0; start + window <= outputs.length; start += window) {
    let out = 0;
    let mic = 0;
    for (let i = start; i < start + window; i += 1) {
      out += outputs[i] ** 2;
      mic += mics[i] ** 2;
    }
    if (mic > 1e-9) worst = Math.max(worst, 10 * Math.log10(out / mic));
  }
  assert.ok(worst < 1, `worst 5 ms window ${worst.toFixed(1)} dB over the Mic`);
  let gatedOut = 0;
  for (let i = 5 * RATE; i < 5.2 * RATE; i += 1) gatedOut = Math.max(gatedOut, Math.abs(outputs[i]));
  assert.ok(gatedOut < 1e-3, `a silent Mic stays silent (${gatedOut})`);
});

test('a filter gone wrong fades out before it starts over, then learns again', () => {
  // Zeroed at once, the copy it was taking out came back within a sample.
  const { midFades, canceller, reductionDb } = run({ voiceLevel: 0, seconds: 12, flipAt: 5 });
  assert.ok(canceller.status().runaways >= 1, 'the turned-over copy is caught as divergence');
  const flipFrame = (5 * RATE) / FRAME;
  const after = midFades.slice(flipFrame, flipFrame + 10);
  assert.ok(after.some((fade) => fade > 0.2 && fade < 0.8), `fading out over a frame, not a step: ${after.join(' ')}`);
  assert.ok(reductionDb > 30, `relearned: copy down ${reductionDb.toFixed(1)} dB over the last half`);
});

test('a copy whose lag drifts is followed', () => {
  // The detector reads 576 at first; the path is at 600 (0.5 ms later): the filter is placed 1 ms early and covers it.
  const { reductionDb } = run({ voiceLevel: 0, pathLagSamples: 600 });
  assert.ok(reductionDb > 30, `${reductionDb.toFixed(1)} dB`);
});

import { AudioSession } from '../src/audio-session.js';

/** A room whose Mic carries `copy` of the song 10 ms late, inverted, under a voice at `voiceLevel`. */
function room(options: { cancel: boolean; copy: number; voiceLevel: number; seconds?: number }) {
  const seconds = options.seconds ?? 32;
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 0, backingGain: 0.65, retentionMs: 5_000,
    voiceCompressor: true, voiceBleedCancel: options.cancel,
  });
  session.setMicGainDb(0);
  session.setMicExpected(true);
  session.setBackingExpected(true);
  session.setAlignment({ calibratedMicLagMs: 0 });
  session.start(0);
  const songNoise = noise(21);
  const voiceNoise = noise(22);
  const lag = 480;
  const song = new Float64Array(seconds * RATE);
  let low = 0;
  for (let i = 0; i < song.length; i += 1) {
    low = 0.6 * low + 0.4 * songNoise();
    song[i] = 0.25 * low;
  }
  const pcm = (values: (i: number) => number, first: number) => {
    const buffer = Buffer.alloc(FRAME * 2);
    for (let i = 0; i < FRAME; i += 1) buffer.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(values(first + i) * 32767))), i * 2);
    return { generation: 1, firstSampleIndex: first, pcm: buffer };
  };
  const voiceAt = new Float64Array(song.length);
  for (let i = 0; i < voiceAt.length; i += 1) voiceAt[i] = options.voiceLevel * Math.sin((2 * Math.PI * 330 * i) / RATE) * (1 + 0.3 * voiceNoise());
  const micAt = (t: number) => voiceAt[t] - (t >= lag ? options.copy * song[t - lag] : 0);
  const voiceLufs: number[] = [];
  for (let ms = 0; ms < (seconds - 0.2) * 1000; ms += 20) {
    const first = (ms / 1000) * RATE;
    for (const ahead of ms === 0 ? [0, FRAME] : [FRAME]) {
      session.ingestBacking(pcm((t) => song[t], first + ahead), RATE, 0);
      session.ingestMic(pcm(micAt, first + ahead), RATE, 0);
    }
    session.drain(() => {}, ms, 1);
    if (ms > (seconds - 4) * 1000) voiceLufs.push(session.mixLoudness().ownVoice.momentaryLufs ?? -100);
  }
  const mean = voiceLufs.reduce((a, b) => a + b, 0) / voiceLufs.length;
  return { status: session.dynamicsStatus(), ownVoiceLufs: mean };
}

test('in the room: the copy is cancelled, the voice keeps its loudness, and a cleaned Mic may be compressed', () => {
  const clean = room({ cancel: true, copy: 0, voiceLevel: 0.1 });
  const carried = room({ cancel: true, copy: 0.4, voiceLevel: 0.1 });
  const uncancelled = room({ cancel: false, copy: 0.4, voiceLevel: 0.1 });
  assert.equal(carried.status.canceller!.engaged, true, JSON.stringify(carried.status.canceller));
  assert.equal(carried.status.compressor!.bleeding, false, `what is left reads clean (${JSON.stringify(carried.status.compressor)})`);
  assert.ok(carried.status.compressor!.amount > 0, 'so the voice is compressed after all');
  assert.equal(uncancelled.status.compressor!.amount, 0, 'without cancelling, the copy keeps the compressor out');
  assert.ok(Math.abs(carried.ownVoiceLufs - clean.ownVoiceLufs) < 1,
    `the voice as measured: ${carried.ownVoiceLufs.toFixed(1)} with the copy cancelled, ${clean.ownVoiceLufs.toFixed(1)} with none`);
});

test('in the room: a Mic carrying only the song no longer measures as a voice', () => {
  const cancelled = room({ cancel: true, copy: 0.4, voiceLevel: 0 });
  const left = room({ cancel: false, copy: 0.4, voiceLevel: 0 });
  assert.ok(left.ownVoiceLufs - cancelled.ownVoiceLufs > 20,
    `the copy alone measured ${left.ownVoiceLufs.toFixed(1)} LUFS, cancelled ${cancelled.ownVoiceLufs.toFixed(1)}`);
});

test('a new path is taken at the next frame, not halfway through this one', () => {
  const canceller = new VoiceBleedCanceller(RATE, FRAME);
  canceller.setPath({ lagSamples: 576, copyGain: 0.3 });
  assert.equal(canceller.active, true, 'known to engage before the frame that reads ahead for it');
  const song = new Int16Array(FRAME).fill(1000);
  canceller.prepare(song, new Int16Array(canceller.lookaheadSamples));
  const before = canceller.status().delaySamples;
  canceller.setPath({ lagSamples: 576 + 4_800, copyGain: 0.3 });
  assert.equal(canceller.status().delaySamples, before, 'this frame keeps the placement it was estimated at');
  canceller.finishFrame(true);
  canceller.prepare(song, new Int16Array(canceller.lookaheadSamples));
  assert.equal(canceller.status().delaySamples, before + 4_800, 'and the next one takes the new placement');
});
