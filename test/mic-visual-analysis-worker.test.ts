import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

type AnalysisMessage = {
  type: 'analysis';
  spectrumBands: number[];
  f0Hz: number | null;
  pitchConfidence: number;
  narrowbandHz: number | null;
};

async function loadAnalysisWorker(sampleRate = 48_000) {
  const source = await readFile(path.resolve('public/mic-visual-analysis-worker.js'), 'utf8');
  const messages: AnalysisMessage[] = [];
  const self = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (message: AnalysisMessage) => messages.push(message),
  };

  vm.runInNewContext(source, {
    self,
    ArrayBuffer,
    Int16Array,
    Float32Array,
    Math,
    Number,
    Object,
  });

  if (!self.onmessage) throw new Error('analysis worker did not register onmessage');
  self.onmessage({ data: { type: 'configure', sampleRate } });
  return {
    source,
    messages,
    push(buffer: ArrayBuffer) {
      self.onmessage!({ data: { type: 'pcm', buffer } });
      return messages.at(-1);
    },
  };
}

function pcmFromFloat(samples: Float32Array) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
  }
  return pcm.buffer;
}

function sine(frequencyHz: number, durationMs = 120, amplitude = 0.4) {
  const length = Math.round((48_000 * durationMs) / 1000);
  return Float32Array.from({ length }, (_, index) => (
    Math.sin((2 * Math.PI * frequencyHz * index) / 48_000) * amplitude
  ));
}

function chunks(samples: Float32Array, size = 960) {
  const output: ArrayBuffer[] = [];
  for (let offset = 0; offset < samples.length; offset += size) {
    output.push(pcmFromFloat(samples.subarray(offset, Math.min(samples.length, offset + size))));
  }
  return output;
}

test('visual analysis Worker owns FFT and YIN instead of the realtime AudioWorklet', async () => {
  const worker = await loadAnalysisWorker();
  assert.match(worker.source, /SPECTRUM_FFT_SIZE = 512/);
  assert.match(worker.source, /F0_YIN_THRESHOLD = 0\.18/);
  assert.match(worker.source, /function runFft\(\)/);
  assert.match(worker.source, /function measureF0\(rms\)/);
});

test('visual spectrum remains frequency-shape evidence, separate from pitch', async () => {
  const lowWorker = await loadAnalysisWorker();
  const low = lowWorker.push(pcmFromFloat(sine(187.5, 20)))!;
  assert.ok(low.spectrumBands[0] > low.spectrumBands[4]);

  const highWorker = await loadAnalysisWorker();
  const high = highWorker.push(pcmFromFloat(sine(3000, 20)))!;
  assert.ok(high.spectrumBands[4] > high.spectrumBands[0]);
});

for (const frequencyHz of [100, 220, 440]) {
  test(`visual Worker F0 detector tracks a ${frequencyHz} Hz sine`, async () => {
    const worker = await loadAnalysisWorker();
    let analysis: AnalysisMessage | undefined;
    for (const chunk of chunks(sine(frequencyHz))) {
      analysis = worker.push(chunk);
    }
    assert.ok(analysis);
    assert.ok(analysis.f0Hz !== null);
    assert.ok(
      Math.abs(analysis.f0Hz - frequencyHz) < 2,
      `expected ~${frequencyHz} Hz, got ${analysis.f0Hz}`,
    );
    assert.ok(analysis.pitchConfidence >= 0.8);
  });
}

test('visual Worker returns null pitch for silence and low confidence for noise', async () => {
  const silence = await loadAnalysisWorker();
  let silentAnalysis: AnalysisMessage | undefined;
  for (const chunk of chunks(new Float32Array(5_760))) {
    silentAnalysis = silence.push(chunk);
  }
  assert.ok(silentAnalysis);
  assert.equal(silentAnalysis.f0Hz, null);
  assert.equal(silentAnalysis.pitchConfidence, 0);

  const noiseWorker = await loadAnalysisWorker();
  const random = new Float32Array(5_760);
  let state = 0x1234_5678;
  for (let index = 0; index < random.length; index += 1) {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    random[index] = ((state / 0x1_0000_0000) * 2 - 1) * 0.4;
  }

  let noiseAnalysis: AnalysisMessage | undefined;
  for (const chunk of chunks(random)) {
    noiseAnalysis = noiseWorker.push(chunk);
  }
  assert.ok(noiseAnalysis);
  assert.equal(noiseAnalysis.f0Hz, null);
  assert.ok(noiseAnalysis.pitchConfidence < 0.6);
});

test('visual Worker prefers the fundamental in a harmonic-rich singing signal', async () => {
  const worker = await loadAnalysisWorker();
  const fundamentalHz = 110;
  const input = Float32Array.from({ length: 5_760 }, (_, index) => {
    const phase = (2 * Math.PI * fundamentalHz * index) / 48_000;
    return 0.12 * Math.sin(phase) + 0.35 * Math.sin(phase * 2) + 0.2 * Math.sin(phase * 3);
  });

  let analysis: AnalysisMessage | undefined;
  for (const chunk of chunks(input)) {
    analysis = worker.push(chunk);
  }
  assert.ok(analysis);
  assert.ok(analysis.f0Hz !== null);
  assert.ok(
    Math.abs(analysis.f0Hz - fundamentalHz) < 2,
    `expected ~110 Hz, got ${analysis.f0Hz}`,
  );
});

/** Deterministic noise at about -20 dBFS RMS, optionally through a steep windowed-sinc low-pass at `cutHz`. */
function noise(seconds: number, cutHz: number | null) {
  let state = 7;
  const raw = Float32Array.from({ length: seconds * 48_000 }, () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state / 2 ** 31 - 1) * 0.17;
  });
  if (cutHz === null) return raw;
  const taps = 255;
  const fc = cutHz / 48_000;
  const h = Float32Array.from({ length: taps }, (_, i) => {
    const n = i - (taps - 1) / 2;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    return sinc * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1)));
  });
  const out = new Float32Array(raw.length);
  for (let i = taps; i < raw.length; i += 1) {
    let sum = 0;
    for (let j = 0; j < taps; j += 1) sum += h[j] * raw[i - j];
    out[i] = sum;
  }
  return out;
}

async function narrowbandAfter(samples: Float32Array, sampleRate = 48_000) {
  const worker = await loadAnalysisWorker(sampleRate);
  let last: AnalysisMessage | undefined;
  for (const chunk of chunks(samples)) last = worker.push(chunk);
  return last!.narrowbandHz;
}

test('a Mic resampled from 16 kHz or 8 kHz reads as narrowband; a full-band Mic does not', async () => {
  assert.equal(await narrowbandAfter(noise(5, null)), null, 'full band');
  assert.equal(await narrowbandAfter(noise(5, 7_600)), 8_000, 'through a 16 kHz path');
  assert.equal(await narrowbandAfter(noise(5, 3_800)), 4_000, 'through an 8 kHz path');
});

test('narrowband waits for 3 s of singing, ignores silence, and a 16 kHz context is narrowband outright', async () => {
  assert.equal(await narrowbandAfter(noise(2, 7_600)), null, 'not yet 3 s');
  assert.equal(await narrowbandAfter(new Float32Array(5 * 48_000)), null, 'silence says nothing');
  const worker = await loadAnalysisWorker(16_000);
  assert.equal(worker.push(pcmFromFloat(new Float32Array(320)))!.narrowbandHz, 8_000);
});
