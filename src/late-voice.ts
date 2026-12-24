import type { MicLimiter } from './mic-limiter.js';
import type { PcmTimelineReadView } from './pcm-timeline.js';
import type { VoiceCompressor } from './voice-compressor.js';
import { VoiceReverb } from './voice-reverb.js';

/**
 * Voice that reached Relay too late for the room, put back for the Take.
 *
 * The mixer reads the Mic a fixed prebuffer behind live. When the phone's
 * uplink stalls for longer, the room hears a hole, and the audio then arrives
 * in order, on its right place of the timeline, behind the read head. The room
 * cannot have it; a Take can, since nobody is listening to it yet.
 *
 * The recorder watches the mixer and changes nothing in it. From the first
 * sample a hole starts at until shortly after it ends (a run), it keeps what
 * the mix was made of, and copies the late PCM off the timeline before it is
 * trimmed. `renderLateVoice` then mixes those samples again with the voice in
 * them: the same gain, compressor and limiters, continued from their state at
 * the hole's start. What never arrived stays the silence it was.
 *
 * Audio the read head went back for and played late is not put in as well: it
 * would be heard twice.
 */

/** The longest hole kept: about 40 bytes a sample. Later audio than this is not expected. */
const MAX_RUN_SECONDS = 8;
/** After the hole, the repaired mix hands back to the live one over this long. */
const TAIL_MS = 50;
/** A read head going back for late audio does so within about this long of its return. */
const WATCH_MS = 1_000;
/** Ramp at an edge between arrived audio and audio that never came. */
const EDGE_MS = 2;
const RENDER_BLOCK_SAMPLES = 960;

/** The mix's processing as it stood before the run's first sample. */
export type LateVoiceChain = {
  compressor: VoiceCompressor | null;
  limiter: MicLimiter;
  /** Null without an output stage. `delayed` is what its look-ahead still holds, oldest first. */
  output: { limiter: MicLimiter; delayed: Float64Array } | null;
  reverb: boolean;
};

/** One mixed sample, as the room heard it. */
export type LateVoiceSample = {
  /** Mic timeline position read. */
  source: number;
  missing: boolean;
  /** The Mic sample read, 16-bit; 0 when missing. */
  raw: number;
  /** Linear Mic gain. */
  micGain: number;
  /** This voice after its processing and edges, before any balance with a second one. */
  voice: number;
  /** From `voice` to its share of the mix: duet balance and summing headroom. */
  share: number;
  /** The whole voice stem sample, a second voice included. */
  stem: number;
  /** The sum as it entered the output stage's look-ahead, gain included. */
  sum: number;
  /** The output stage's gain on it; 1 without one. */
  outputGain: number;
  /** The mixed sample as emitted, 16-bit. */
  mixed: number;
};

export type LateVoiceStats = {
  /** Mix position of the run, samples. */
  startSample: number;
  missingSamples: number;
  /** Missing in the room, arrived since. */
  repairedSamples: number;
  /** Arrived, but the room heard it late, so it is in the mix already. */
  heardLateSamples: number;
  /** How long after its place in the mix the latest audio arrived. */
  maxLateSamples: number;
};

/** 16-bit samples that replace the live ones from `startSample` on; null when nothing came. */
export type LateVoiceRepair = LateVoiceStats & {
  audio: { mix: Int16Array; voice: Int16Array } | null;
};

function columns(size: number) {
  return {
    position: new Float64Array(size),
    missing: new Uint8Array(size),
    raw: new Int16Array(size),
    micGain: new Float32Array(size),
    voice: new Float32Array(size),
    share: new Float32Array(size),
    stem: new Float32Array(size),
    sum: new Float64Array(size),
    outputGain: new Float32Array(size),
    mixed: new Int16Array(size),
  };
}
type Columns = ReturnType<typeof columns>;

export class LateVoiceRun {
  length = 0;
  missingSamples = 0;
  maxLateSamples = 0;
  /** Lowest position, from `sourceStart`, the room heard after this run. */
  heardAgainFrom = Infinity;
  data: Columns;
  /** Late PCM from `sourceStart` on, and which of it came. */
  late: Int16Array;
  arrived: Uint8Array;
  /** How much of the timeline, from `sourceStart`, has been looked at. */
  private collected = 0;

  constructor(
    readonly startSample: number,
    /** Mic timeline position of index 0 of `late`; moves with a timeline rebase. */
    public sourceStart: number,
    readonly chain: LateVoiceChain,
    readonly sampleRate: number,
  ) {
    this.data = columns(sampleRate / 2);
    this.late = new Int16Array(sampleRate / 2);
    this.arrived = new Uint8Array(sampleRate / 2);
  }

  push(sample: LateVoiceSample) {
    if (this.length === this.data.raw.length) {
      const grown = columns(this.length * 2);
      for (const key of Object.keys(grown) as (keyof Columns)[]) grown[key].set(this.data[key]);
      this.data = grown;
    }
    const { data, length: i } = this;
    data.position[i] = sample.source - this.sourceStart;
    data.missing[i] = sample.missing ? 1 : 0;
    data.raw[i] = sample.raw;
    data.micGain[i] = sample.micGain;
    data.voice[i] = sample.voice;
    data.share[i] = sample.share;
    data.stem[i] = sample.stem;
    data.sum[i] = sample.sum;
    data.outputGain[i] = sample.outputGain;
    data.mixed[i] = sample.mixed;
    this.length += 1;
    if (sample.missing) this.missingSamples += 1;
  }

  /** Copies what reached the timeline since the last look; `mixSample` is the mix position now. */
  collect(timeline: PcmTimelineReadView, mixSample: number) {
    const limit = Math.min(timeline.totalSamples - this.sourceStart, (MAX_RUN_SECONDS + 1) * this.sampleRate);
    if (limit <= this.collected) return;
    if (limit > this.late.length) {
      const size = Math.max(limit, this.late.length * 2);
      const late = new Int16Array(size);
      const arrived = new Uint8Array(size);
      late.set(this.late);
      arrived.set(this.arrived);
      this.late = late;
      this.arrived = arrived;
    }
    for (const chunk of timeline.chunks) {
      const offset = chunk.start - this.sourceStart;
      const from = Math.max(this.collected, offset);
      const to = Math.min(limit, offset + chunk.samples.length);
      // Concealment is a guess at what was lost, not audio that arrived.
      if (from >= to || chunk.concealed) continue;
      this.late.set(chunk.samples.subarray(from - offset, to - offset), from);
      this.arrived.fill(1, from, to);
      this.maxLateSamples = Math.max(this.maxLateSamples, mixSample - this.startSample - from);
    }
    this.collected = limit;
  }
}

/** Follows the mixer sample by sample and hands over each finished run. */
export class LateVoiceRecorder {
  /** Whether a new hole starts a run: while a Take records. */
  enabled = false;
  private open: LateVoiceRun | null = null;
  private tailLeft = 0;
  private watching: { run: LateVoiceRun; framesLeft: number }[] = [];
  /** A hole past the longest run: it starts no other until audio returns. */
  private overlong = false;
  private readonly tailSamples: number;
  private readonly watchFrames: number;

  constructor(private readonly options: {
    sampleRate: number;
    frameMs: number;
    onRun: (run: LateVoiceRun) => void;
  }) {
    this.tailSamples = Math.round((TAIL_MS * options.sampleRate) / 1000);
    this.watchFrames = Math.ceil(WATCH_MS / options.frameMs);
  }

  /** Whether a run begun before this mix position has not been handed over yet. */
  pendingBefore(mixSample: number) {
    return [this.open, ...this.watching.map(({ run }) => run)]
      .some((run) => run !== null && run.startSample < mixSample);
  }

  get recording() {
    return this.open !== null;
  }

  /** Before each mixed frame reads the Mic, so nothing late is trimmed unseen. */
  beginFrame(timeline: PcmTimelineReadView, mixSample: number, firstSource: number, firstMissing: boolean) {
    if (!firstMissing) this.overlong = false;
    this.open?.collect(timeline, mixSample);
    if (this.watching.length === 0) return;
    for (const entry of this.watching) {
      if (!firstMissing) {
        entry.run.heardAgainFrom = Math.min(entry.run.heardAgainFrom, firstSource - entry.run.sourceStart);
      }
      entry.framesLeft -= 1;
      if (entry.framesLeft <= 0) this.options.onRun(entry.run);
    }
    this.watching = this.watching.filter((entry) => entry.framesLeft > 0);
  }

  /** Whether the next hole starts a run. */
  get awaitsHole() {
    return this.enabled && this.open === null && !this.overlong;
  }

  /**
   * Before the first missing sample is processed. Only for one that nothing
   * has arrived for yet; a hole the timeline already has audio past is loss,
   * and stays.
   */
  beginRun(input: {
    source: number;
    mixSample: number;
    timeline: PcmTimelineReadView;
    chain: LateVoiceChain;
  }) {
    this.open = new LateVoiceRun(
      input.mixSample, Math.floor(input.source), input.chain, this.options.sampleRate,
    );
    this.open.collect(input.timeline, input.mixSample);
    this.tailLeft = this.tailSamples;
  }

  sample(sample: LateVoiceSample) {
    const run = this.open;
    if (!run) return;
    run.push(sample);
    this.tailLeft = sample.missing ? this.tailSamples : this.tailLeft - 1;
    const full = run.length >= MAX_RUN_SECONDS * this.options.sampleRate;
    if (this.tailLeft > 0 && !full) return;
    this.overlong = full && sample.missing;
    this.open = null;
    this.watching.push({ run, framesLeft: this.watchFrames });
  }

  /** The Mic timeline moved under its readers (MicTrack.rebaseCaptureTimeline). */
  rebase(shift: number) {
    if (this.open) this.open.sourceStart += shift;
    for (const { run } of this.watching) run.sourceStart += shift;
  }

  /** Hands over what there is of the runs begun before this position: a Take is closing and waits no longer. */
  flushBefore(mixSample: number) {
    const due = (run: LateVoiceRun) => run.startSample < mixSample;
    const runs = this.watching.map(({ run }) => run).filter(due);
    this.watching = this.watching.filter(({ run }) => !due(run));
    if (this.open && due(this.open)) {
      runs.push(this.open);
      this.open = null;
      this.overlong = true;
    }
    for (const run of runs) this.options.onRun(run);
  }

  /** The mix clock restarted: the positions of anything pending mean nothing now. */
  reset() {
    this.open = null;
    this.watching = [];
    this.overlong = false;
  }
}

function toPcm16(value: number) {
  const clamped = Math.max(-1, Math.min(1, value));
  return Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767);
}

/**
 * The run mixed again with its late voice, once: it uses up the run's
 * processing state. `breathe` is awaited between
 * blocks, so a long run does not hold up the mixer that shares the thread.
 */
export async function renderLateVoice(
  run: LateVoiceRun,
  breathe: () => Promise<void> = () => new Promise((resolve) => setImmediate(resolve)),
): Promise<LateVoiceRepair> {
  const { data, length, chain, sampleRate } = run;
  const stats: LateVoiceStats = {
    startSample: run.startSample,
    missingSamples: run.missingSamples,
    repairedSamples: 0,
    heardLateSamples: 0,
    maxLateSamples: Math.max(0, run.maxLateSamples),
  };

  // The voice as it would have been read, and where there is one.
  const raw = new Float64Array(length);
  const present = new Uint8Array(length);
  let heardFrom = run.heardAgainFrom;
  for (let i = length - 1; i >= 0; i -= 1) {
    const position = data.position[i];
    if (data.missing[i] === 0) {
      raw[i] = data.raw[i];
      present[i] = 1;
      heardFrom = Math.min(heardFrom, position);
      continue;
    }
    const index = Math.floor(position);
    const fraction = position - index;
    if (!run.arrived[index] || (fraction !== 0 && !run.arrived[index + 1])) continue;
    if (position >= heardFrom) {
      stats.heardLateSamples += 1;
      continue;
    }
    const a = run.late[index];
    raw[i] = fraction === 0 ? a : Math.round(a + (run.late[index + 1] - a) * fraction);
    present[i] = 1;
    stats.repairedSamples += 1;
  }
  if (stats.repairedSamples === 0) return { ...stats, audio: null };

  // How much of the difference goes in: all of it, ramped where audio that
  // never came begins or ends, and out again before the run does.
  const edge = Math.max(1, Math.round((EDGE_MS * sampleRate) / 1000));
  const lookahead = chain.limiter.lookaheadSamples;
  const latency = chain.output?.delayed.length ?? 0;
  const tail = Math.min(length, Math.round((TAIL_MS * sampleRate) / 1000));
  const weight = new Float32Array(length);
  for (let i = 0, level = 1; i < length; i += 1) {
    level = present[i] ? Math.min(1, level + 1 / edge) : 0;
    weight[i] = level;
  }
  for (let i = length - 1, level = 1; i >= 0; i -= 1) {
    level = present[i] ? Math.min(1, level + 1 / edge) : 0;
    const fade = Math.max(0, Math.min(1, (length - latency - 1 - i) / Math.max(1, tail - latency)));
    weight[i] = Math.min(weight[i], level, fade);
  }

  const reverb = chain.reverb ? new VoiceReverb(sampleRate) : null;
  const sums = new Float64Array(length);
  const mix = new Int16Array(length);
  const voice = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    if (i > 0 && i % RENDER_BLOCK_SAMPLES === 0) await breathe();
    const gained = (raw[i] / 32768) * data.micGain[i];
    const compressorGain = chain.compressor ? chain.compressor.gainFor(gained) : 1;
    const ahead = i + lookahead;
    const detect = ahead < length ? (raw[ahead] / 32768) * data.micGain[ahead] : 0;
    const whole = chain.limiter.apply(gained * compressorGain, detect * compressorGain);
    const added = Number.isFinite(whole) ? (whole - data.voice[i]) * weight[i] * data.share[i] : 0;
    voice[i] = toPcm16(data.stem[i] + added);

    sums[i] = data.sum[i] + (added + (reverb ? reverb.wetFor(added) : 0)) * data.outputGain[i];
    const out = chain.output
      ? chain.output.limiter.apply(i < latency ? chain.output.delayed[i] : sums[i - latency], sums[i])
      : sums[i];
    // The limiter and the reverb's tail hand back to the live mix with it.
    const own = Math.min(1, (length - 1 - i) / tail);
    mix[i] = Math.round(toPcm16(out) * own + data.mixed[i] * (1 - own));
  }
  return { ...stats, audio: { mix, voice } };
}
