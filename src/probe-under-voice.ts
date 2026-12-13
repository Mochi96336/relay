import { PROBE_NOTES } from './calibration-probe.js';

/**
 * Finds the Mic probe under a voice.
 *
 * `locateProbe` compares the rise and fall of three tones over the whole chime.
 * A singer talking over it drowns that shape: in the month to 2026-12-12 the
 * 129 strong matches were made in captures with a median peak of 235, and the
 * matches between 0.3 and 0.5 in captures peaking near 3700. Those singers were
 * heard, and the chime with them.
 *
 * Here each note is held against its own short stretch of the capture: how much
 * of the sound in those 30 ms is that note, phase and decay included. A voice
 * is loud but is not that note, and it would have to be all three, 125 and
 * 205 ms apart. Attempts of one run put the chime at the same latency and the
 * voice wherever it was, so their evidence is averaged.
 *
 * A note counts only for what was not there just before it: a chord held in the
 * song has all three pitches at every latency, and starts none of them.
 *
 * The thresholds are from voice and song stems of real Takes with no chime in
 * them: in 2,400 runs of one, two and three attempts the most was 0.027, 0.013
 * and 0.009. With a simulated chime 18 dB under the peak, a run of three
 * attempts calibrates 88% of the time over a voice and 85% over a song; at
 * 24 dB, 56% and 36%.
 */
const STEP_MS = 5;
/** Every Mic measured from 2026-11-12 to 2026-12-12 was within 115-325 ms. */
const LATENCY_RANGE_MS = Object.freeze({ min: 80, max: 400 });
const NOTE_WINDOW_MS = 30;
const NOTE_ATTACK_MS = 3;
const NOTE_DECAY_PER_SECOND = 70;
/** How far back "just before" is, in steps: the note's window, and a step clear of its start. */
const BEFORE_STEPS = NOTE_WINDOW_MS / STEP_MS + 1;
/** Taken off twice over: a held chord wavers, and by itself that looks like notes starting. */
const BEFORE_WEIGHT = 2;
/** Average share needed after one, two, and three or more attempts. */
const THRESHOLDS = [0.04, 0.02, 0.014] as const;
/** Keeps a digitally silent stretch from being all note. */
const FLOOR_PER_SAMPLE = 4;

type NoteShape = { cos: Float64Array; sin: Float64Array; energy: number; offsetSamples: number };
const shapes = new Map<number, NoteShape[]>();

function noteShapes(sampleRate: number) {
  const cached = shapes.get(sampleRate);
  if (cached) return cached;
  const length = Math.round((sampleRate * NOTE_WINDOW_MS) / 1000);
  const attackSeconds = NOTE_ATTACK_MS / 1000;
  const built = PROBE_NOTES.map((note) => {
    const cos = new Float64Array(length);
    const sin = new Float64Array(length);
    let energy = 0;
    for (let i = 0; i < length; i += 1) {
      const seconds = i / sampleRate;
      const envelope = Math.min(1, seconds / attackSeconds) * Math.exp(-seconds * NOTE_DECAY_PER_SECOND);
      const phase = 2 * Math.PI * note.frequencyHz * seconds;
      cos[i] = envelope * Math.cos(phase);
      sin[i] = envelope * Math.sin(phase);
      energy += (envelope * envelope) / 2;
    }
    return { cos, sin, energy, offsetSamples: Math.round((sampleRate * note.offsetMs) / 1000) };
  });
  shapes.set(sampleRate, built);
  return built;
}

/** 0 to 1: how much of the sound from `start` is this note. */
function noteShare(samples: Int16Array, start: number, note: NoteShape) {
  let inPhase = 0;
  let quadrature = 0;
  let energy = FLOOR_PER_SAMPLE * note.cos.length;
  for (let i = 0; i < note.cos.length; i += 1) {
    const value = samples[start + i]!;
    inPhase += value * note.cos[i]!;
    quadrature += value * note.sin[i]!;
    energy += value * value;
  }
  return (inPhase * inPhase + quadrature * quadrature) / (note.energy * energy);
}

/**
 * The evidence for the chime at each latency a Mic can have, or null when the
 * capture does not cover them. `targetOffset` is where in `samples` a probe
 * with no latency would start.
 */
export function probeEvidence(samples: Int16Array, sampleRate: number, targetOffset: number): Float64Array | null {
  const notes = noteShapes(sampleRate);
  const at = (latencyMs: number) => targetOffset + Math.round((sampleRate * latencyMs) / 1000);
  const last = notes[notes.length - 1]!;
  if (at(LATENCY_RANGE_MS.min - BEFORE_STEPS * STEP_MS) < 0
    || at(LATENCY_RANGE_MS.max) + last.offsetSamples + last.cos.length > samples.length) return null;
  const steps = (LATENCY_RANGE_MS.max - LATENCY_RANGE_MS.min) / STEP_MS + 1;
  const shares = notes.map((note) => Float64Array.from({ length: BEFORE_STEPS + steps }, (_, index) => (
    noteShare(samples, at(LATENCY_RANGE_MS.min + (index - BEFORE_STEPS) * STEP_MS) + note.offsetSamples, note))));
  return Float64Array.from({ length: steps }, (_, step) => Math.cbrt(shares.reduce((product, share) => (
    product * Math.max(0, share[step + BEFORE_STEPS]! - BEFORE_WEIGHT * share[step]!)), 1)));
}

export type ProbeUnderVoiceMatch = { latencyMs: number; share: number; attempts: number };

/** Evidence gathered over the attempts of one run on one capture. */
export class ProbeUnderVoice {
  private sum: Float64Array | null = null;
  private attempts = 0;
  private capture: string | null = null;

  /** Adds an attempt, and returns where the chime is once the attempts show it. */
  add(capture: string, evidence: Float64Array): ProbeUnderVoiceMatch | null {
    if (capture !== this.capture) this.reset();
    this.capture = capture;
    this.attempts += 1;
    const previous = this.sum;
    const sum = this.sum = previous === null ? evidence.slice() : evidence.map((value, index) => value + previous[index]!);
    let best = 0;
    for (let step = 1; step < sum.length; step += 1) if (sum[step]! > sum[best]!) best = step;
    const share = sum[best]! / this.attempts;
    if (share < THRESHOLDS[Math.min(this.attempts, THRESHOLDS.length) - 1]!) return null;
    return { latencyMs: LATENCY_RANGE_MS.min + best * STEP_MS, share, attempts: this.attempts };
  }

  reset() {
    this.sum = null;
    this.attempts = 0;
    this.capture = null;
  }
}
