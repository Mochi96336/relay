import { performance } from 'node:perf_hooks';
import { ingestPcmTimeline, type PcmIngestResult } from './pcm-ingest.js';
import { MicLeadGuard } from './mic-lead-guard.js';

import { CaptureRestartBoundaries } from './capture-restart-boundaries.js';
import type { PcmFrame } from './pcm-frame.js';
import {
  emptyPcmTimeline,
  readPcmEvidence,
  readPcmGapMask,
  readPcmRange,
  resetPcmTimeline,
  retainsPcmAfter,
  trimPcmTimeline,
  type PcmTimeline,
} from './pcm-timeline.js';
import { MicClockTrim } from './mic-clock-trim.js';
import type { MicCalibrationAuthority } from './mic-read-head.js';
import { MIC_FRONTIER_PROMPT_RELEASE_MS, MicFrontierCorrection } from './mic-frontier-correction.js';
import { MicInputClipping } from './mic-input-clipping.js';
import { MicGainRamp } from './mic-gain-ramp.js';
import { MicLimiter } from './mic-limiter.js';
import { MicRawMeter } from './mic-raw-meter.js';
import { MixBus } from './mix-bus.js';
import { MicTrack, type AlignmentState, type MicReadPlan } from './mic-track.js';
import { SourceOutputEdge } from './source-output-edge.js';
import { declickSourceGap } from './pcm-source-edge-taper.js';
import { LoudnessMeter } from '../shared/loudness-meter.js';
import { LateVoiceRecorder, type LateVoiceRun } from './late-voice.js';
import { MixOutputLoudness, type MixOutputLoudnessOptions } from './mix-output-loudness.js';
import { VoiceReverb } from './voice-reverb.js';
import { DuetBalanceGain } from './duet-balance.js';

/**
 * Owns the live mix: both PCM timelines, the session clock, the alignment the
 * mixer applies, and the health counters that say when any of it is failing.
 *
 * This state used to be a dozen module-level variables in `server.ts`, which
 * meant transport events reached in and reset the mix clock directly. The
 * session is now told what happened - a source appeared, a frame arrived, an
 * alignment was measured - and decides for itself what that does to the audio.
 */

export type { MicTimelineFold, MicTimelineUnfold } from './mic-frontier-correction.js';
export { HEAVY_LIMIT_DB, LIMITER_THRESHOLD_DBFS } from './mic-limiter.js';

export type { AlignmentState };

/**
 * Raw evidence for exactly one mixed output frame.
 *
 * These values describe what the mixer actually read for the samples it just
 * emitted. They deliberately contain no Take verdict or policy: the audio
 * domain reports facts, while the Take domain decides whether those facts mean
 * clean, review or degraded.
 */
export type MixFrameEvidence = {
  micGapSamples: number;
  backingGapSamples: number;
  micStarvedSamples: number;
  backingStarvedSamples: number;
  micUnavailableSamples: number;
  backingUnavailableSamples: number;
  /**
   * The song's audio arrived whole for this frame, and every sample of it was
   * zero. A playing song dithers or decodes to something; exact zeros are what
   * the Robot's sink captures while its player plays nothing.
   */
  backingDigitalSilence?: boolean;
  clippedSamples: number;
  /** Emitted Mic samples derived from a proven raw-input flat-top run. */
  micInputClippedSamples: number;
  limitedSamples: number;
  /** Mic samples held down by more than `HEAVY_LIMIT_DB`: audible, not just protective. */
  heavyLimitedSamples: number;
  unheaderedSamples: number;
  /**
   * The second singer's share of this frame. Present only while a B is
   * attached, so an N=1 frame's evidence is unchanged. Counted only while B
   * is allowed to sound: a B that is still silent cannot damage the Take.
   */
  secondaryAudibleSamples?: number;
  secondaryGapSamples?: number;
  secondaryStarvedSamples?: number;
  /** This frame's samples while a Mic was up (expected), heard or not. */
  micExpectedSamples?: number;
};

/**
 * Each source's share of one mixed frame, as 16-bit PCM: the voice (both Mics)
 * after gain and limiter, and the song after its gain, both after the summing
 * headroom. Their sum is the frame, except while a source joins (the
 * join-safety crossfade) and where the backstop clamp cut a sample. With the
 * output level on, they are taken before it: the frame is theirs 3 ms later
 * and scaled by its gain.
 */
export type MixFrameStems = {
  voice: Buffer;
  backing: Buffer;
};

/** BS.1770 loudness at one point of the mix; null until enough audio was measured. */
export type MixLoudnessPoint = {
  momentaryLufs: number | null;
  shortTermLufs: number | null;
};

/**
 * Loudness of what the room hears of each source, and of the song as the Robot
 * delivered it (before the Relay's song gain): the one says the balance, the
 * other how loud the song itself was.
 */
export type MixLoudness = {
  voice: MixLoudnessPoint;
  /** The voice after gain and limiter, before the summing headroom: what the song's balance is judged against. */
  voiceSource: MixLoudnessPoint;
  /** The owner's own Mic alone, before a second singer joins it: what that owner's memory learns from. */
  ownVoice: MixLoudnessPoint;
  backing: MixLoudnessPoint;
  backingSource: MixLoudnessPoint;
  mix: MixLoudnessPoint;
};

/** Authoritative position of one emitted frame on the shared mix timeline. */
export type MixFramePosition = {
  generation: number;
  firstSampleIndex: number;
};

export type MixHealth = {
  micStarvedFrames: number;
  backingStarvedFrames: number;
  micHeadroomMs: number;
  backingHeadroomMs: number;
  micGapMs: number;
  backingGapMs: number;
  backingClockCorrectionSamples: number;
  /** Samples the summing stage had to clamp, i.e. audible distortion. */
  clippedSamples: number;
  /** Samples the microphone limiter held down. Working, not failing. */
  limitedSamples: number;
  /**
   * The raw microphone over the last few seconds, before any mix gain. Peak is
   * what decides the gain - it is what runs into the limiter - and RMS says
   * whether there is any signal at all. Null until the phone sends something.
   */
  micPeakDbfs: number | null;
  micRmsDbfs: number | null;
  unheadered: boolean;
};

/**
 * Jitter headroom the read-ahead is never allowed to eat. Reading ahead spends
 * prebuffer and reading behind spends retained history, so the advance has to
 * fit between them however large a lag the calibration reports.
 */
const ADVANCE_SAFETY_MS = 200;

/**
 * How fast a live correction walks the read head, as a share of each frame.
 * Moving it in one frame skips or repeats the whole delta; walking changes the
 * read rate, and so the pitch, while it moves. 0.2% is about 3.5 cents and
 * 2 ms a second. It was 1%, 17 cents: audible against the song on a held note.
 */
const RUNTIME_CALIBRATION_SLEW_FRACTION = 0.002;

/**
 * The frontier's walk rate stays at 1%. It keeps the read head behind what has
 * arrived; a capture that slips (about 3% on 2026-10-03) outruns a slower walk
 * and starves the Mic, and a starved voice is worse than a sharp one.
 */
const MIC_FRONTIER_SLEW_FRACTION = 0.01;

/**
 * A live correction further than this is not walked (it would take 10 s at the
 * walk rate) but taken at once; the read plan then jumps at a quiet moment.
 */
export const MIC_WALK_LIMIT_MS = 20;

/**
 * How long a read-head jump may wait for a quiet moment before it goes
 * anyway. Until then the voice stays where it was; nearby target updates
 * share the same bounded wait even if the singer holds a longer note.
 */
const MIC_JUMP_QUIET_WAIT_MS = 3_000;

/**
 * Once a jump is admitted, changing the Mic read head by tens or hundreds of
 * milliseconds in one sample is a splice.
 * Fade from the previously-emitted trajectory into the new one over only a few
 * milliseconds: long enough to remove the discontinuity, short enough that the
 * timing authority is not audibly delayed.
 */
const MIC_READ_HEAD_CROSSFADE_MS = 5;

/**
 * A real packet hole is silence, but entering or leaving that silence in one
 * sample creates a click that was not present in either source segment.
 * Preserve the hole itself and its evidence; taper only the real source
 * samples immediately adjacent to it.
 */
const SOURCE_GAP_DECLICK_MS = 2;

/** Where a batch of ingested samples landed on the shared session timeline. */
export type IngestResult = PcmIngestResult;

export type AudioSessionOptions = {
  sampleRate: number;
  frameMs: number;
  prebufferMs: number;
  backingGain: number;
  /** How far behind the read head to keep microphone audio before discarding it. */
  retentionMs: number;
  /**
   * The same for the captured song, which the mixer reads at the read head
   * rather than behind it and so needs far less of - but it is not the only
   * reader. A probe calibration looks back over its whole search window, and
   * that window is minutes-old by timeline standards: it cannot be analysed
   * until enough audio has arrived to cover it.
   *
   * This was a hardcoded one second, which was enough only while the backing
   * path was two seconds slow and the probe therefore landed close to the
   * frontier. Bounding the capture latency moved the probe nearly two seconds
   * further back, straight into the discarded region, and the probe leg began
   * correlating at exactly -1 against a window of zeros.
   */
  backingRetentionMs?: number;
  /** The read-head walk rate; tests of the walk itself pin their own. */
  micWalkFraction?: number;
  /** How long a read-head jump may wait for a quiet moment; 0 jumps at once. */
  micJumpQuietWaitMs?: number;
  /** The furthest a live correction walks rather than jumps (MIC_WALK_LIMIT_MS). */
  micWalkLimitMs?: number;
  /**
   * High-pass corner applied to every Mic as its PCM is placed (see
   * `mic-low-cut.ts`). The live room passes `RELAY_MIC_LOW_CUT_HZ`, by default
   * `MIC_LOW_CUT_HZ`; omitted or 0, Mic PCM is placed exactly as it arrived.
   */
  micLowCutHz?: number | null;
  /** Compress each voice ahead of its limiter (`voice-compressor.ts`); the live room passes `RELAY_VOICE_COMPRESSOR`. */
  voiceCompressor?: boolean;
  /** Add a little room to the voice in the mix (`voice-reverb.ts`); the live room passes `RELAY_VOICE_REVERB`. Stems stay dry. */
  voiceReverb?: boolean;
  /** Receives each stretch of voice that missed the mix, once settled (`late-voice.ts`); omitted, none is kept. */
  onLateVoice?: (run: LateVoiceRun) => void;
  /**
   * Hold the output at one loudness while a voice sings (`mix-output-loudness.ts`);
   * omitted or null, the mix is emitted as summed. Adds 3 ms of output delay.
   */
  mixOutputLoudness?: MixOutputLoudnessOptions | null;
  /**
   * Take part of a duet's imbalance away in the mix by turning the louder
   * voice down (`duet-balance.ts`); the live room passes
   * `RELAY_DUET_AUTO_BALANCE`. Stems and a singer alone are untouched.
   */
  duetAutoBalance?: boolean;
};

export class AudioSession {
  readonly sampleRate: number;
  readonly frameMs: number;
  readonly frameSamples: number;
  readonly prebufferMs: number;
  readonly retentionMs: number;
  readonly backingRetentionMs: number;

  /** Which sources own the summing bus, and how the mix moves between them. */
  private readonly bus: MixBus;
  /** Measurement only: nothing reads these to change the audio. */
  private readonly loudness: Record<keyof MixLoudness, LoudnessMeter>;
  private readonly outputLoudness: MixOutputLoudness | null;
  /** Null unless `onLateVoice`: watches the mix, never part of it. */
  readonly lateVoice: LateVoiceRecorder | null;
  /** Null unless `voiceReverb`: the voice's room, in the mix only. */
  private readonly reverb: VoiceReverb | null;
  private readonly retentionSamples: number;
  private readonly backingRetentionSamples: number;

  /** Current canonical MicTrack — N=1's existing runtime now uses this state. */
  private readonly micTrack: MicTrack;
  /**
   * A second singer (Choir B), mixed into this same room output so Listen,
   * Take and timing need no separate path. Null whenever no B is attached;
   * every B line in `mixFrame` is then skipped and the N=1 mix is unchanged.
   */
  private secondary: SecondaryVoice | null = null;
  /** Null unless `duetAutoBalance`: each voice's gain in the duet's sum. */
  private readonly duetBalance: DuetBalanceGain | null;
  private readonly micTrackOptions: ConstructorParameters<typeof MicTrack>[0];
  private readonly micWalkLimitMs: number;
  private readonly mic: PcmTimeline;
  /** Refuses a voice's PCM once it runs too far ahead of the room clock. */
  private readonly micLead: MicLeadGuard;
  private readonly backing = emptyPcmTimeline();

  private running = false;
  private startedAt = 0;
  private frameIndex = 0;
  private sessionGeneration = 0;

  private readonly micGain: MicGainRamp;
  private roomMicGainDb: number;
  private micPremixedValue = false;

  /**
   * In-band capture-clock restarts cannot retire queued old PCM at ingest time.
   * Keep every unread old-capture frontier in order: more than one restart can
   * arrive before the mix read head reaches the first boundary.
   */
  private readonly micCaptureRestartBoundaries: CaptureRestartBoundaries;
  private readonly backingCaptureRestartBoundaries = new CaptureRestartBoundaries();
  /** Proven raw-input flat tops of the Mic, on its retained session timeline. */
  private readonly micInputClipping: MicInputClipping;
  /**
   * Audible edges of each source at the mix output: replacement transitions,
   * and missing-source fades that a timeline which is contiguous again (late
   * PCM filled what an earlier frame emitted as silence) cannot rewrite.
   */
  private readonly micEdge: SourceOutputEdge;
  private readonly backingEdge: SourceOutputEdge;
  private readonly sourceEdgeFadeSamples: number;

  private backingStarvedFrames = 0;

  private backingUnplayableRunFrames = 0;
  private clippedSamples = 0;
  /** Summed samples that were not a number, sent as silence instead. */
  private nonFiniteSamples = 0;
  private limitedSamples = 0;
  private heavyLimitedSamples = 0;

  private readonly micLimiter: MicLimiter;

  private readonly micRawMeter: MicRawMeter;

  /** Holds the Mic read head inside audio that has arrived. */
  private readonly micFrontier: MicFrontierCorrection;
  private readonly micClockTrim: MicClockTrim;
  private backingHeadroomMs = 0;

  constructor(options: AudioSessionOptions) {
    this.sampleRate = options.sampleRate;
    this.frameMs = options.frameMs;
    this.frameSamples = Math.round((options.sampleRate * options.frameMs) / 1000);
    this.prebufferMs = options.prebufferMs;
    this.sourceEdgeFadeSamples = Math.max(
      1,
      Math.round((SOURCE_GAP_DECLICK_MS * options.sampleRate) / 1000),
    );
    this.micWalkLimitMs = options.micWalkLimitMs ?? MIC_WALK_LIMIT_MS;
    this.micTrackOptions = {
      sampleRate: options.sampleRate,
      prebufferMs: options.prebufferMs,
      retentionMs: options.retentionMs,
      frameMs: options.frameMs,
      frameSamples: this.frameSamples,
      sourceEdgeFadeSamples: this.sourceEdgeFadeSamples,
      safetyMs: ADVANCE_SAFETY_MS,
      slewFraction: options.micWalkFraction ?? RUNTIME_CALIBRATION_SLEW_FRACTION,
      frontierSlewFraction: MIC_FRONTIER_SLEW_FRACTION,
      readHeadCrossfadeMs: MIC_READ_HEAD_CROSSFADE_MS,
      jumpQuietWaitMs: options.micJumpQuietWaitMs ?? MIC_JUMP_QUIET_WAIT_MS,
      walkLimitMs: this.micWalkLimitMs,
      frontierPromptReleaseMs: Math.min(MIC_FRONTIER_PROMPT_RELEASE_MS, this.micWalkLimitMs),
      lowCutHz: options.micLowCutHz ?? null,
      voiceCompressor: options.voiceCompressor ?? false,
    };
    this.micTrack = new MicTrack(this.micTrackOptions);
    this.duetBalance = options.duetAutoBalance ? new DuetBalanceGain(this.sampleRate) : null;
    // Keep the existing single-Mic methods literally unchanged: their fields
    // point to exactly the same component instances owned by micTrack.
    this.mic = this.micTrack.timeline;
    this.micLead = new MicLeadGuard(this.sampleRate);
    this.micGain = this.micTrack.gain;
    this.roomMicGainDb = this.micGain.targetDb;
    this.micLimiter = this.micTrack.limiter;
    this.micRawMeter = this.micTrack.meter;
    this.micCaptureRestartBoundaries = this.micTrack.captureRestarts;
    this.micInputClipping = this.micTrack.clipping;
    this.micEdge = this.micTrack.edge;
    this.micFrontier = this.micTrack.frontier;
    this.micClockTrim = this.micTrack.clockTrim;

    this.bus = new MixBus({
      sampleRate: options.sampleRate,
      backingGain: options.backingGain,
      voiceCeiling: this.micLimiter.ceiling,
    });
    this.outputLoudness = options.mixOutputLoudness
      ? new MixOutputLoudness(options.sampleRate, options.mixOutputLoudness)
      : null;
    this.reverb = options.voiceReverb ? new VoiceReverb(options.sampleRate) : null;
    this.lateVoice = options.onLateVoice
      ? new LateVoiceRecorder({ sampleRate: options.sampleRate, frameMs: options.frameMs, onRun: options.onLateVoice })
      : null;
    this.loudness = {
      voice: new LoudnessMeter(options.sampleRate),
      voiceSource: new LoudnessMeter(options.sampleRate),
      ownVoice: new LoudnessMeter(options.sampleRate),
      backing: new LoudnessMeter(options.sampleRate),
      backingSource: new LoudnessMeter(options.sampleRate),
      mix: new LoudnessMeter(options.sampleRate),
    };
    this.backingEdge = new SourceOutputEdge(this.sourceEdgeFadeSamples);
    this.retentionMs = options.retentionMs;
    this.retentionSamples = Math.round((options.retentionMs * options.sampleRate) / 1000);
    this.backingRetentionMs = options.backingRetentionMs ?? 1_000;
    this.backingRetentionSamples = Math.round((this.backingRetentionMs * options.sampleRate) / 1000);
  }

  get active() {
    return this.running;
  }

  /** Increments whenever the mix clock restarts; alignment is scoped to it. */
  get generation() {
    return this.sessionGeneration;
  }

  /** Capture session of the microphone stream currently on the timeline. */
  get micGeneration() {
    return this.mic.generation;
  }

  /** Capture session of the captured-song stream currently on the timeline. */
  get backingGeneration() {
    return this.backing.generation;
  }

  /**
   * How far the microphone timeline actually reaches. `readMic` pads anything
   * past this with zeros, so a reader that needs real audio - rather than a
   * best effort - has to wait for this to pass the end of its range.
   */
  get micTotalSamples() {
    return this.mic.totalSamples;
  }

  /**
   * Mic audio buffered beyond what the last mixed frame read, or null before
   * the mix is running. Unrounded, unlike health(): callers use it as a live
   * budget for how long a transport may wait before the read head needs PCM.
   */
  get liveMicHeadroomMs(): number | null {
    return this.running ? this.micTrack.micHeadroomMs : null;
  }

  /** Samples of real Mic holes filled by concealment since the session began. */
  get micConcealedSampleCount() {
    return this.micTrack.micConcealedSamples;
  }

  /** Capture clock error the Mic timeline is currently trimmed for, in ppm. */
  get micClockTrimPpm() {
    return this.micClockTrim.ppm;
  }

  /** Net samples inserted (positive) or removed by the trim for this capture. */
  get micClockTrimSamples() {
    return this.micClockTrim.samples;
  }

  /**
   * Trims the Mic timeline for a capture clock running `ppm` slow (positive)
   * or fast (negative) against the mix clock. Null, or an estimate inside the
   * estimator's own error, stops trimming. A capture restart clears it: the
   * next capture has its own clock and must be measured again.
   */
  setMicClockTrimPpm(ppm: number | null) {
    this.micClockTrim.setPpm(ppm);
  }

  /** The same frontier for the captured song. See `micTotalSamples`. */
  get backingTotalSamples() {
    return this.backing.totalSamples;
  }

  /**
   * Whether the mixer has emitted complete real source frames within the same
   * safety window used for Mic frontier recovery.
   *
   * Transport freshness is deliberately separate: a socket can be receiving a
   * burst of stale backlog while the current mix frame is still silence.
   */
  get micPlayable() {
    return this.micTrack.micUnplayableRunFrames <= Math.ceil(ADVANCE_SAFETY_MS / this.frameMs);
  }

  get backingPlayable() {
    return this.backingUnplayableRunFrames <= Math.ceil(ADVANCE_SAFETY_MS / this.frameMs);
  }

  /**
   * Classifies a metadata-capable Backing registration against the capture
   * clock already retained by this mix. A reconnect may be ahead because the
   * sender keeps its source clock running while transport is down; only a
   * rewind, generation change or source-rate change proves replacement.
   */
  backingCaptureReplacedBy(input: {
    generation: number;
    sourceRate: number;
    sampleCursor: number;
  }) {
    const established = this.backing.totalSamples > 0
      || this.backing.generation !== null
      || this.backing.sourceRate !== null
      || this.backing.sourceFrontier !== null;
    if (!established) return false;

    return this.backing.generation !== input.generation
      || this.backing.sourceRate !== input.sourceRate
      || this.backing.sourceFrontier === null
      || input.sampleCursor < this.backing.sourceFrontier;
  }

  start(nowMs = performance.now()) {
    this.running = true;
    this.resetEpoch(nowMs);
  }

  stop() {
    this.running = false;
    this.micTrack.readHead.clear();
    this.micTrack.calibrationUnfoldedSamples = 0;
    this.clearTimeline(this.mic);
    this.clearTimeline(this.backing);
    this.lateVoice?.reset();
    if (this.secondary) this.resetSecondary(this.secondary, true);
    this.outputLoudness?.reset();
    this.reverb?.reset();
    this.resetHealth();
  }

  /**
   * Restarts the mix clock. Both timelines must be cleared together or their
   * indices stop describing the same moment.
   */
  resetEpoch(nowMs = performance.now()) {
    this.startedAt = nowMs;
    this.frameIndex = 0;
    this.sessionGeneration += 1;
    this.clearTimeline(this.mic);
    this.clearTimeline(this.backing);
    this.lateVoice?.reset();
    // The frontier correction described the old timelines' positions.
    this.micFrontier.reset(this.mic.generation);
    this.bus.reset();
    this.micGain.reset();
    if (this.secondary) this.resetSecondary(this.secondary, false);
    this.outputLoudness?.reset();
    this.reverb?.reset();
    this.resetHealth();
  }

  /**
   * Whether a source is meant to be streaming. Starvation is only meaningful
   * for a source that is supposed to be there; an absent phone is not a fault.
   */
  setMicExpected(expected: boolean) {
    this.bus.setMicExpected(expected, this.running);
  }

  setBackingExpected(expected: boolean) {
    this.bus.setBackingExpected(expected, this.running);
  }

  /** The room's Mic gain setting, kept while a premixed capture overrides it. */
  get micGainDb() {
    return this.roomMicGainDb;
  }

  /** The gain the Mic samples are actually mixed at. */
  get effectiveMicGainDb() {
    return this.micGain.targetDb;
  }

  get micPremixed() {
    return this.micPremixedValue;
  }

  setMicGainDb(value: number) {
    this.roomMicGainDb = value;
    this.applyMicGain();
  }

  /**
   * A premixed capture already carries the singer's gain and the song: the
   * phone mixed them before sending. Raising it by the room's voice gain would
   * clip it, so it is mixed at unity while the room setting is kept for the
   * next ordinary capture. The low cut is for breath on a capsule; the song's
   * bass in a premixed capture is music, so that capture skips it, and the
   * compressor too: compressing the song with the voice would pump it.
   */
  setMicPremixed(premixed: boolean) {
    this.micPremixedValue = premixed;
    this.micTrack.lowCut?.setEnabled(!premixed);
    this.micTrack.compressor?.setEnabled(!premixed);
    this.applyMicGain();
  }

  private applyMicGain() {
    this.micTrack.setGainDb(this.micPremixedValue ? 0 : this.roomMicGainDb, this.running);
  }

  /**
   * Starts holding a second singer's PCM. Silent until it has a lag. A voice
   * still fading out is not revived: whoever comes next (the same B
   * reconnecting, or a C who took the seat) starts on a fresh track once the
   * fade is done, never on the last singer's lag, gain or limiter state.
   * Returns whether a fresh voice is attached.
   */
  attachSecondaryMic() {
    if (this.secondary) return !this.secondary.detaching;
    this.secondary = {
      track: new MicTrack(this.micTrackOptions),
      audible: false, blend: 0, detaching: false, sumGain: 1,
      gapSamples: 0, starvedSamples: 0, mixedFrames: 0, heardAtFrame: null, pendingLagMs: null,
      heavyLimitedSamples: 0, primaryEnergy: 0, secondaryEnergy: 0, balanceSamples: 0,
    };
    return true;
  }

  /** Fades the second singer out, then drops it. */
  detachSecondaryMic() {
    if (!this.secondary) return;
    this.secondary.audible = false;
    this.secondary.detaching = true;
  }

  ingestSecondaryMic(frame: PcmFrame, sourceRate: number | null, nowMs = performance.now()) {
    const secondary = this.secondary;
    if (!secondary || secondary.detaching) return null;
    const timeline = secondary.track.timeline;
    const reach = placementReach(timeline, frame, sourceRate, this.sampleRate);
    if (!this.micLead.admits('secondary', reach, this.currentSessionSample(nowMs), nowMs)) {
      return refusedAhead(timeline);
    }
    return secondary.track.ingestCapture({
      frame, sourceRate, running: this.running,
      roomSampleNow: () => this.currentSessionSample(nowMs),
    });
  }

  /**
   * The second singer's read-ahead, in the same coordinates as the main
   * Mic's. Null silences it (faded) without dropping its PCM. The first lag,
   * or one set while it is silent, applies at once; later changes ease in
   * exactly as the main Mic's runtime corrections do. A change too large to
   * ease (from no song to a song's measurement and back, often a second or
   * more, which a walk would take minutes over) fades B out, jumps and fades B
   * back in. One past the walk limit but not that far jumps at a quiet moment.
   */
  setSecondaryMicLag(lagMs: number | null) {
    const secondary = this.secondary;
    if (!secondary) return;
    secondary.pendingLagMs = null;
    if (lagMs === null || !Number.isFinite(lagMs)) {
      secondary.audible = false;
      return;
    }
    const track = secondary.track;
    const current = track.readHead.alignment.calibratedMicLagMs;
    if (current === null || secondary.blend === 0 || !this.running) {
      track.readHead.setAlignment({ calibratedMicLagMs: lagMs });
    } else if (Math.abs(lagMs - current) > SECONDARY_JUMP_MS) {
      secondary.pendingLagMs = lagMs;
    } else if (Math.abs(lagMs - current) > this.micWalkLimitMs) {
      track.readHead.setAlignment({ calibratedMicLagMs: lagMs });
    }
    if (secondary.pendingLagMs === null) track.readHead.walkCalibrationTo(lagMs, this.running);
    if (!secondary.detaching) secondary.audible = true;
  }

  /** Whether the duet's balance is corrected in the mix (`duetAutoBalance`). */
  get duetAutoBalance() {
    return this.duetBalance !== null;
  }

  /**
   * The duet correction to ease toward, dB: positive turns A down, negative
   * turns B down (`duetBalanceCorrectionDb`). Ignored without `duetAutoBalance`.
   */
  setDuetBalanceCorrectionDb(correctionDb: number) {
    this.duetBalance?.setCorrectionDb(correctionDb);
  }

  /** The duet correction now applied; null without `duetAutoBalance`. */
  get duetBalanceStatus() {
    return this.duetBalance?.status() ?? null;
  }

  setSecondaryMicGainDb(value: number) {
    this.secondary?.track.setGainDb(value, this.running);
  }

  /** B's session position for one of its recent capture samples (sample/song anchors). */
  secondarySampleSongPosition(generation: number, index: number, rate: number) {
    const timeline = this.secondary?.track.timeline;
    return timeline ? this.captureSamplePosition(timeline, generation, index, rate) : null;
  }

  /** What the second singer is doing in the mix; null with no B attached. */
  get secondaryMic() {
    const secondary = this.secondary;
    if (!secondary) return null;
    return {
      audible: secondary.audible,
      blend: secondary.blend,
      lagMs: secondary.track.readHead.alignment.calibratedMicLagMs,
      targetLagMs: secondary.pendingLagMs ?? secondary.track.readHead.calibratedMicLagTargetMs,
      heardAdvanceMs: secondary.track.readHead.heardMicAdvanceMs,
      /** What the mixer reads: the lag clamped to the read-ahead it can absorb. */
      appliedLagMs: secondary.track.readHead.alignment.calibratedMicLagMs === null
        ? null : secondary.track.appliedMicAdvanceMs,
      gainDb: secondary.track.gain.targetDb,
      gapSamples: secondary.gapSamples,
      starvedSamples: secondary.starvedSamples,
      mixedFrames: secondary.mixedFrames,
      /** B's PCM reached the mix within the last SECONDARY_HEARD_WINDOW_MS. */
      recentlyHeard: secondary.heardAtFrame !== null
        && (this.frameIndex - secondary.heardAtFrame) * this.frameSamples * 1000
          <= SECONDARY_HEARD_WINDOW_MS * this.sampleRate,
      /** Everything B has sent since this track began (not a backlog). */
      bufferedSamples: secondary.track.timeline.totalSamples,
      /** B's audio that has arrived past this frame's read: its real buffer. */
      headroomMs: Math.round(secondary.track.micHeadroomMs),
      heavyLimitedSamples: secondary.heavyLimitedSamples,
      adjustmentGains: secondary.track.adjustmentGains(),
      /** Cumulative, for windows taken by difference: each voice's summed square while B is heard. */
      primaryEnergy: secondary.primaryEnergy,
      secondaryEnergy: secondary.secondaryEnergy,
      balanceSamples: secondary.balanceSamples,
      /** The rate every *Samples field above counts in. */
      sampleRate: this.sampleRate,
    };
  }

  /** B's timeline and read trajectory, as clearTimeline/resetEpoch do for A. */
  private resetSecondary(secondary: SecondaryVoice, stopping: boolean) {
    const track = secondary.track;
    track.clockTrim.reset();
    track.readHead.resetContinuity();
    track.lastEmittedMicSourceSample = null;
    track.captureRestarts.clear();
    track.clipping.clear();
    resetPcmTimeline(track.timeline);
    track.frontier.reset(track.timeline.generation);
    track.gain.reset();
    secondary.pendingLagMs = null;
    // Its PCM is gone, and the frame count may restart.
    secondary.heardAtFrame = null;
    if (stopping) {
      track.readHead.clear();
      secondary.audible = false;
      secondary.blend = 0;
    }
  }

  /** Recent capture coordinate mapped through the current ingest transform. */
  sampleSongPosition(source: 'mic' | 'backing', generation: number, index: number, rate: number) {
    return this.captureSamplePosition(source === 'mic' ? this.mic : this.backing, generation, index, rate);
  }

  /**
   * Only a short neighborhood is valid: historical trim/fold transforms differ.
   * `'ahead'` is a sample of this capture whose PCM has not arrived yet: an
   * anchor can outrun its audio, and it maps once the audio is here.
   */
  private captureSamplePosition(timeline: PcmTimeline, generation: number, index: number, rate: number) {
    if (timeline.generation !== generation || timeline.sourceRate !== rate
        || timeline.sourceFrontier === null || !Number.isFinite(index) || index < 0) return null;
    const behind = timeline.sourceFrontier - index;
    if (behind < 0) return -behind <= rate ? 'ahead' as const : null;
    if (behind > rate) return null;
    return timeline.totalSamples - behind * this.sampleRate / rate;
  }

  get alignment(): AlignmentState {
    return { ...this.micTrack.readHead.alignment };
  }

  /** Current target, equal to the applied lag when no runtime slew is pending. */
  get calibratedMicLagTarget() {
    return this.micTrack.readHead.calibratedMicLagTargetMs;
  }

  /** Immediate authority change used by existing initial/manual/robot semantics. */
  setAlignment(patch: Partial<AlignmentState>) {
    this.micTrack.readHead.setAlignment(patch);
  }

  slewNetworkCompensationTo(targetMs: number) {
    this.micTrack.readHead.walkFallbackTo(targetMs, this.running);
  }

  drainMicReadHeadEvents() { return this.micTrack.readHead.drainEvents(); }
  get micReadHeadJumpWaitMs() { return this.micTrack.readHead.jumpWaitMs; }
  get heardNetworkCompensationMs() { return this.micTrack.readHead.heardFallbackMs; }
  get heardMicAdvanceMs() { return this.micTrack.readHead.heardMicAdvanceMs; }
  get micReadHeadStatus() { return this.micTrack.readHead.status; }
  get renderedCalibrationKind() { return this.micTrack.readHead.renderedCalibrationKind; }
  get networkCompensationTargetMs() { return this.micTrack.readHead.networkCompensationTargetMs; }

  /** No current fallback evidence: withdraw an unheard placement and freeze the emitted component. */
  freezeFallbackAtHeard() { this.micTrack.readHead.freezeFallbackAtHeard(); }
  resetFallbackForOwner() { this.micTrack.readHead.resetFallbackForOwner(); }

  acceptMicCalibration(authority: MicCalibrationAuthority | null) {
    this.micTrack.readHead.acceptCalibration(authority);
  }

  timingDivergenceMs(desiredLagMs: number | null) {
    return this.micTrack.readHead.divergenceFrom(desiredLagMs, this.appliedMicAdvanceMs);
  }

  slewCalibratedMicLagTo(targetMs: number) {
    return this.micTrack.readHead.walkCalibrationTo(targetMs, this.running);
  }

  /** Every advance budget delegates to the canonical singer-owned MicTrack. */
  get requestedMicAdvanceMs() {
    return this.micTrack.requestedMicAdvanceMs;
  }

  private budgetedMicAdvanceMs(requestedMicAdvanceMs = this.requestedMicAdvanceMs) {
    return this.micTrack.budgetedMicAdvanceMs(requestedMicAdvanceMs);
  }

  get appliedMicAdvanceMs() {
    return this.micTrack.appliedMicAdvanceMs;
  }

  /**
   * Runtime hold-back needed only because the live Mic frontier is behind the
   * mix clock. This is separate from a requested alignment exceeding the
   * configured prebuffer/retention budget.
   */
  get micFrontierCorrectionMs() {
    return (this.micFrontier.correctionSamples / this.sampleRate) * 1000;
  }

  /**
   * Real time Mic capture `generation` is known to have lost, measured outside
   * the mixer (MicCaptureDeliveryMonitor). Only a matching capture uses it.
   */
  noteMicCaptureLoss(generation: number, lossMs: number) {
    this.micFrontier.noteCaptureLoss(generation, lossMs);
  }

  /**
   * Captured Mic audio of capture `generation` that had not reached Relay at
   * its latest uplink report (MicUplinkBacklog). Only the current capture uses it.
   */
  /** Whether the current capture's audio is in transit beyond ordinary delay. */
  get micAudioInTransit() {
    return this.micFrontier.transitActive;
  }

  noteMicTransitBacklog(generation: number, backlogMs: number) {
    if (generation !== this.mic.generation) return;
    this.micFrontier.noteTransit(backlogMs);
  }

  /** Folds of confirmed capture loss into the Mic timeline since this mixer was created. */
  get micTimelineFoldCount() {
    return this.micFrontier.foldCount;
  }

  get lastMicTimelineFold() {
    return this.micFrontier.lastFold;
  }

  /** Folds undone since this mixer was created (see MicFrontierCorrection.unfoldDue). */
  get micTimelineUnfoldCount() {
    return this.micFrontier.unfoldCount;
  }

  get lastMicTimelineUnfold() {
    return this.micFrontier.lastUnfold;
  }

  /** How far folds have moved the current capture's timeline, net of unfolds, in ms. */
  get micTimelineFoldedMs() {
    return (this.micFrontier.timelineFoldedSamplesNow / this.sampleRate) * 1000;
  }

  /**
   * A calibration measured from the Mic timeline as it stands now is in force.
   * The server calls this for each new measurement, not when it reapplies an
   * old one.
   */
  noteMicCalibrationMeasured() {
    this.micTrack.calibrationUnfoldedSamples = 0;
    this.micFrontier.noteCalibrationMeasured();
  }

  /** The track's retained history bounds its own frontier correction. */
  private micFrontierCorrectionCapSamples() {
    return this.micTrack.frontierCorrectionCapSamples();
  }

  /**
   * Folds Mic capture loss the phone has confirmed into the timeline before the
   * frontier correction covering it runs out of room (see
   * MicFrontierCorrection.foldDue for why), and takes a fold back out when the
   * loss it folded falls again (MicFrontierCorrection.unfoldDue). A calibration
   * measured across that fold gives it up too (unfoldMeasuredAcross), and the
   * correction keeps the read head on the audio it was reading.
   *
   * Runs before a frame reads any of the previous frame's read state, so that
   * state moves with the timeline.
   */
  private foldConfirmedMicCaptureLoss() {
    const correctionBefore = this.micFrontier.correctionSamples;
    const shift = this.micFrontier.foldDue(
      this.bus.micExpected,
      this.mic.generation,
      this.micFrontierCorrectionCapSamples(),
    );
    if (shift > 0) {
      this.micTrack.rebaseCaptureTimeline(shift);
      this.lateVoice?.rebase(shift);
      this.micFrontier.folded(shift, correctionBefore);
      return;
    }
    const unfold = this.micFrontier.unfoldDue(
      this.bus.micExpected,
      this.mic.generation,
      this.micFrontierCorrectionCapSamples(),
    );
    if (unfold === 0) return;
    const measuredAcross = this.micFrontier.unfoldMeasuredAcross(unfold);
    const advanceBefore = this.budgetedMicAdvanceMs();
    this.micTrack.calibrationUnfoldedSamples += measuredAcross;
    const advanceAfter = this.budgetedMicAdvanceMs();
    this.micTrack.rebaseCaptureTimeline(-unfold);
    this.lateVoice?.rebase(-unfold);
    // The advance itself moved back by up to the part measured across, so the
    // correction holds only what the advance did not.
    this.micFrontier.release(Math.round(((advanceBefore - advanceAfter) * this.sampleRate) / 1000));
    this.micFrontier.unfolded(unfold, correctionBefore, measuredAcross);
  }

  ingestMic(frame: PcmFrame, sourceRate: number | null, nowMs = performance.now()): PcmIngestResult {
    const reach = placementReach(this.mic, frame, sourceRate, this.sampleRate);
    if (!this.micLead.admits('mic', reach, this.currentSessionSample(nowMs), nowMs)) {
      return refusedAhead(this.mic);
    }
    return this.micTrack.ingestCapture({
      frame, sourceRate, running: this.running,
      roomSampleNow: () => this.currentSessionSample(nowMs),
    });
  }

  ingestBacking(
    frame: PcmFrame,
    sourceRate: number | null,
    nowMs = performance.now(),
    trackSourceClock = false,
  ) {
    const previousTotalSamples = this.backing.totalSamples;
    const previousChunk = this.backing.chunks.at(-1) ?? null;
    const result = this.ingest(
      this.backing,
      frame,
      sourceRate,
      nowMs,
      trackSourceClock,
      true,
    );
    const currentChunk = this.backing.chunks.at(-1) ?? null;
    if (result.captureRestarted && this.running) {
      this.backingCaptureRestartBoundaries.queue(previousTotalSamples);
    }

    // A positioned transport/backlog hole is truthful silence, but the abrupt
    // song -> zero -> song waveform splice is not. Taper only the real PCM
    // adjacent to the proven hole; keep its position and evidence unchanged.
    // Keep capture-clock restarts byte-exact in retained source history.
    // Same-capture transport holes use the in-timeline taper; bind-time
    // replacement edges are handled separately at the mix output boundary.
    const startsAfterGap = Boolean(
      !result.captureRestarted
      && previousChunk
      && currentChunk
      && currentChunk !== previousChunk
      && currentChunk.samples.length > 0
      && currentChunk.start > previousTotalSamples
    );
    if (startsAfterGap && previousChunk && currentChunk) {
      // The Backing is read at the mix position itself.
      declickSourceGap(
        previousChunk, currentChunk.samples,
        this.frameIndex * this.frameSamples, this.sourceEdgeFadeSamples,
      );
    }
    return result;
  }

  /** Exposed for the click diagnostic, which mixes against the microphone. */
  readMic(startSample: number, count: number) {
    return readPcmRange(this.mic, startSample, count);
  }

  /** Missing-source evidence for exactly the same microphone range `readMic` reads. */
  readMicEvidence(startSample: number, count: number) {
    return readPcmEvidence(this.mic, startSample, count);
  }

  /** The second singer's timeline, as `readMic` reads the main Mic's; silence with no B. */
  readSecondaryMic(startSample: number, count: number) {
    const timeline = this.secondary?.track.timeline;
    return timeline ? readPcmRange(timeline, startSample, count) : new Int16Array(Math.max(0, count));
  }

  /** Missing-source evidence for the range `readSecondaryMic` reads; null with no B. */
  readSecondaryMicEvidence(startSample: number, count: number) {
    const timeline = this.secondary?.track.timeline;
    return timeline ? readPcmEvidence(timeline, startSample, count) : null;
  }

  get secondaryMicTotalSamples() {
    return this.secondary?.track.timeline.totalSamples ?? 0;
  }

  /** The active B capture available for calibration. A fading track belongs to the previous seat. */
  get secondaryMicGeneration() {
    const secondary = this.secondary;
    return secondary && !secondary.detaching ? secondary.track.timeline.generation : null;
  }

  /** The same window into the captured song, for locating a probe in it. */
  readBacking(startSample: number, count: number) {
    return readPcmRange(this.backing, startSample, count);
  }

  /** Missing-source evidence for exactly the same backing range `readBacking` reads. */
  readBackingEvidence(startSample: number, count: number) {
    return readPcmEvidence(this.backing, startSample, count);
  }

  /**
   * Session-sample coordinate for a real-world instant, independent of
   * either timeline's own anchor. This intentionally preserves fractional
   * sample position: command boundaries must quantize forward only after the
   * real instant is known. Callers that need an integer sample (such as probe
   * correlation) round explicitly at that boundary.
   */
  sessionSampleAt(nowMs: number) {
    return ((nowMs - this.startedAt) * this.sampleRate) / 1000;
  }

  trimMic(beforeSample: number) {
    this.trim(this.mic, beforeSample);
  }

  /**
   * Retires the capture that publisher activation has already replaced.
   *
   * This is intentionally source-local: an active Take keeps its mix generation
   * and Backing timeline. Clearing immediately prevents buffered PCM from the
   * retired singer/capture leaking into the bind-to-first-frame gap. Publisher
   * activation owns the bind-proven restart event; PCM reports only a later
   * capture-clock change that was not already known at bind.
   */
  retireMicCapture() {
    // Bind-time retirement has no old chunk left for declickSourceGap() to edit.
    // Preserve only the last contribution that was already audible, then taper
    // that value to whatever the next frame contains. No retired PCM survives.
    if (this.running) this.micEdge.beginReplacement();
    // Limiter and raw-level history describe the retired acoustic capture.
    // Keep cumulative Take evidence. Raw level can reset immediately; limiter
    // reset is deferred until replacement PCM is actually audible so a hot new
    // capture can seed a safe gain from its own look-ahead rather than jumping
    // blindly to unity.
    this.micTrack.micLimiterResetPending = true;
    this.micRawMeter.reset();
    this.clearTimeline(this.mic);
    this.micFrontier.reset(this.mic.generation);
  }

  /**
   * Retires only the captured-song clock once registration metadata has proven
   * that the new Backing transport cannot be a continuation of the old capture.
   * The shared mix epoch and Mic history remain intact.
   */
  retireBackingCapture() {
    if (this.running) this.backingEdge.beginReplacement();
    this.clearTimeline(this.backing);
  }

  clearMic() {
    this.clearTimeline(this.mic);
    this.micFrontier.reset(this.mic.generation);
  }

  /** Emits every frame whose time has come. Returns how many were produced. */
  drain(
    emit: (
      frame: Buffer,
      evidence: MixFrameEvidence,
      position: MixFramePosition,
      stems: MixFrameStems,
    ) => void,
    nowMs = performance.now(),
    maxFrames = 5,
  ) {
    if (!this.running) return 0;

    const elapsed = nowMs - this.startedAt - this.prebufferMs;
    if (elapsed < 0) return 0;

    const expected = Math.floor(elapsed / this.frameMs) + 1;
    let remaining = Math.min(maxFrames, expected - this.frameIndex);
    let sent = 0;

    while (remaining > 0) {
      const mixed = this.mixFrame(this.frameIndex);
      emit(mixed.frame, mixed.evidence, {
        generation: this.sessionGeneration,
        firstSampleIndex: this.frameIndex * this.frameSamples,
      }, mixed.stems);
      this.frameIndex += 1;
      remaining -= 1;
      sent += 1;
    }

    return sent;
  }

  /**
   * The song-follows-voice gain, dB, on top of the fixed song gain under a
   * voice. 0 leaves the mix exactly as without it.
   */
  setBackingBalanceDb(gainDb: number) {
    this.bus.setBalanceDb(gainDb);
  }

  get backingBalanceDb() {
    return this.bus.balanceDb;
  }

  /** Another singer or input device holds the Mic: the output level forgets the last voice. */
  micVoiceChanged() {
    this.outputLoudness?.voiceChanged();
  }

  /** The voice compressor and output level, for the room's balance log; null where off. */
  dynamicsStatus() {
    return {
      compressor: this.micTrack.compressor?.status() ?? null,
      secondaryCompressor: this.secondary?.track.compressor?.status() ?? null,
      output: this.outputLoudness?.status() ?? null,
      nonFiniteSamples: this.nonFiniteSamples,
    };
  }

  /** The gain each automatic stage applies now, dB, except the song's, which the caller sets. */
  adjustmentGains() {
    return { ...this.micTrack.adjustmentGains(), output: this.outputLoudness?.status().gainDb ?? null };
  }

  /** Current loudness at each measured point of the mix. */
  mixLoudness(): MixLoudness {
    const point = (meter: LoudnessMeter): MixLoudnessPoint => ({
      momentaryLufs: meter.momentaryLufs,
      shortTermLufs: meter.shortTermLufs,
    });
    return {
      voice: point(this.loudness.voice),
      voiceSource: point(this.loudness.voiceSource),
      ownVoice: point(this.loudness.ownVoice),
      backing: point(this.loudness.backing),
      backingSource: point(this.loudness.backingSource),
      mix: point(this.loudness.mix),
    };
  }

  health(): MixHealth {
    return {
      micStarvedFrames: this.micTrack.micStarvedFrames,
      backingStarvedFrames: this.backingStarvedFrames,
      micHeadroomMs: Math.round(this.micTrack.micHeadroomMs),
      backingHeadroomMs: Math.round(this.backingHeadroomMs),
      micGapMs: Math.round((this.mic.gapSamples / this.sampleRate) * 1000),
      backingGapMs: Math.round((this.backing.gapSamples / this.sampleRate) * 1000),
      backingClockCorrectionSamples: this.backing.clockCorrectionSamples,
      clippedSamples: this.clippedSamples,
      limitedSamples: this.limitedSamples,
      micPeakDbfs: this.micRawMeter.peakDbfs,
      micRmsDbfs: this.micRawMeter.rmsDbfs,
      unheadered: this.mic.unheadered || this.backing.unheadered,
    };
  }

  resetHealth() {
    this.micTrack.micStarvedFrames = 0;
    this.backingStarvedFrames = 0;
    this.micTrack.micUnplayableRunFrames = 0;
    this.backingUnplayableRunFrames = 0;
    this.clippedSamples = 0;
    this.limitedSamples = 0;
    this.micRawMeter.reset();
    this.micTrack.micHeadroomMs = 0;
    this.backingHeadroomMs = 0;
    // These are audio state, not just diagnostics. Carrying gain reduction into
    // a new epoch makes the beginning of the next take inherit the previous
    // singer's last transient and can attenuate it for hundreds of milliseconds.
    this.micTrack.resetLimiterState();
    this.micEdge.reset();
    this.backingEdge.reset();
    this.micTrack.lastEmittedMicSourceSample = null;
    this.micCaptureRestartBoundaries.clear();
    this.backingCaptureRestartBoundaries.clear();
    this.mic.gapSamples = 0;
    this.backing.gapSamples = 0;
  }

  // ---------------------------------------------------------------- internals

  private clearTimeline(timeline: PcmTimeline) {
    if (timeline === this.mic) {
      this.micClockTrim.reset();
      this.resetMicReadContinuity();
      this.micTrack.lastEmittedMicSourceSample = null;
      this.micCaptureRestartBoundaries.clear();
      this.micInputClipping.clear();
    } else if (timeline === this.backing) {
      this.backingCaptureRestartBoundaries.clear();
    }
    resetPcmTimeline(timeline);
  }

  /** Forgets the trajectory the last emitted Mic frame was read along. */
  private resetMicReadContinuity() {
    this.micTrack.readHead.resetContinuity();
  }

  /** Where the session clock is now, in session samples since the epoch. */
  private currentSessionSample(nowMs = performance.now()) {
    return Math.round(((nowMs - this.startedAt) * this.sampleRate) / 1000);
  }

  private ingest(
    timeline: PcmTimeline,
    frame: PcmFrame,
    sourceRate: number | null,
    nowMs: number,
    trackSourceClock = false,
    sourceRateDefinesCapture = false,
  ): IngestResult {
    return ingestPcmTimeline({
      timeline, frame, sourceRate,
      mixRate: this.sampleRate,
      roomSampleNow: () => this.currentSessionSample(nowMs),
      trackSourceClock,
      sourceRateDefinesCapture,
      onCaptureClockChanged: timeline === this.mic
        ? () => this.micTrack.onCaptureClockReplaced()
        : undefined,
      trimSourcePacket: timeline === this.mic
        ? (input) => this.micTrack.trimSourcePacket(input)
        : undefined,
    });
  }

  private trim(timeline: PcmTimeline, beforeSample: number) {
    trimPcmTimeline(timeline, beforeSample);

    if (timeline === this.mic) {
      // Restart seams are output state only while either side can still be
      // revisited by the retained Mic read head.
      this.micCaptureRestartBoundaries.trimBefore(beforeSample);
      this.micInputClipping.trimBefore(beforeSample);
    }
  }

  /**
   * Removes only the artificial edge click around a proven positioned hole.
   *
   * The missing interval stays untouched silence on the timeline, and
   * `gapSamples` / per-frame evidence still report its full duration. This is
   * deliberately not packet-loss concealment: no old sample is stretched or
   * copied across the missing capture.
   */
  /**
   * The first Mic timeline sample the mix has not read. A slewed read
   * interpolates, so the sample after a fractional position was read too.
   */
  private beginBackingCaptureRestartEdgeIfDue(sourceSample: number) {
    if (!this.backingCaptureRestartBoundaries.consumeThrough(sourceSample)) return;
    this.backingEdge.beginReplacement();
  }

  /** One room-owned clock tick; all source-specific planning runs on the track. */
  private planMicRead(frameIndex: number): MicReadPlan {
    // Timeline fold/rebase remains part of the canonical room ingest/clock
    // mapping. It MUST occur before reading any prior emitted Mic trajectory.
    this.foldConfirmedMicCaptureLoss();
    return this.micTrack.planMicRead(frameIndex * this.frameSamples, this.bus.micExpected);
  }

  /** Every Mic measures its own arrived source; backing stays room-owned. */
  private measureHeadroom(plan: MicReadPlan) {
    this.micTrack.measureReadHeadroom(plan, this.bus.micExpected);
    const startSample = plan.startSample;
    this.backingHeadroomMs =
      ((this.backing.totalSamples - (startSample + this.frameSamples)) / this.sampleRate) * 1000;
    if (this.backingHeadroomMs < 0 && this.bus.backingExpected) this.backingStarvedFrames += 1;
  }

  /** The song samples this frame mixes, read at the mix position itself, and their evidence. */
  private readBackingFrame(startSample: number) {
    const evidence = readPcmEvidence(this.backing, startSample, this.frameSamples);
    return {
      samples: readPcmRange(this.backing, startSample, this.frameSamples),
      evidence,
      gapMask: evidence.gapSamples > 0
        ? readPcmGapMask(this.backing, startSample, this.frameSamples)
        : null,
      frontierMissingStart: this.frameSamples - evidence.frontierMissingSamples,
    };
  }

  private mixFrame(frameIndex: number): { frame: Buffer; evidence: MixFrameEvidence; stems: MixFrameStems } {
    const plan = this.planMicRead(frameIndex);
    const {
      startSample,
      micReadStart,
      advanceSamplesExact,
      advanceSamples,
      boundedRuntimeAdvanceMoved,
    } = plan;
    this.measureHeadroom(plan);
    const {
      samples: mic,
      slew: micSlew,
      evidence: micReadEvidence,
      gapMask: micGapMask,
      frontierMissingStart: micFrontierMissingStart,
      inputClippingMask: micInputClippingMask,
      crossfadeUnheaderedSamplesDelta,
      crossfadeInputClippedSamplesDelta: crossfadeMicInputClippedSamplesDelta,
    } = this.micTrack.readMicFrame(plan);
    const {
      samples: song,
      evidence: backingReadEvidence,
      gapMask: backingGapMask,
      frontierMissingStart: backingFrontierMissingStart,
    } = this.readBackingFrame(startSample);
    const duet = this.secondary ? this.readSecondaryFrame(this.secondary, startSample) : null;
    this.micTrack.micUnplayableRunFrames = this.bus.micExpected
      && micReadEvidence.gapSamples + micReadEvidence.frontierMissingSamples > 0
      ? this.micTrack.micUnplayableRunFrames + 1
      : 0;
    this.backingUnplayableRunFrames = this.bus.backingExpected
      && backingReadEvidence.gapSamples + backingReadEvidence.frontierMissingSamples > 0
      ? this.backingUnplayableRunFrames + 1
      : 0;

    const clippedBefore = this.clippedSamples;
    const limitedBefore = this.limitedSamples;
    const heavyLimitedBefore = this.heavyLimitedSamples;

    // Keep the musical ramp target fixed for this frame, even if a source's
    // retained tail finishes and releases its bus ownership within the frame.
    const duckTarget = this.bus.duckTarget();
    const output = Buffer.allocUnsafe(this.frameSamples * 2);
    const voiceStem = Buffer.allocUnsafe(this.frameSamples * 2);
    const backingStem = Buffer.allocUnsafe(this.frameSamples * 2);
    const loudness = this.loudness;
    const lateVoice = this.lateVoice;
    const micSlewFrameEndPosition = micSlew
      ? micSlew.firstPosition + this.frameSamples * micSlew.rate
      : 0;
    lateVoice?.beginFrame(this.mic, startSample, micSlew ? micSlew.firstPosition : micReadStart,
      micSlew ? micSlew.missingMask[0] === 1 : micGapMask?.[0] === 1 || micFrontierMissingStart === 0);

    for (let i = 0; i < this.frameSamples; i += 1) {
      // Ramped per sample: the room can gain or lose a microphone mid-song, and
      // several dB arriving in one sample is a click.
      this.bus.advanceDuck(duckTarget);
      const songGain = this.bus.songGain;

      const micSourceSample = micSlew
        ? micSlew.firstPosition + i * micSlew.rate
        : micReadStart + i;
      // A retained restart can be ingested well before the read head reaches
      // it. Keep old-capture limiting until the audible trajectory actually
      // crosses the semantic boundary. The first real replacement sample then
      // seeds fresh dynamics from replacement PCM itself.
      const micEvidenceMissing = micSlew
        ? micSlew.missingMask[i] === 1
        : micGapMask?.[i] === 1 || i >= micFrontierMissingStart;
      // Negative session positions are structural pre-roll, not source failure,
      // so they stay out of MixFrameEvidence. They are still literal silence at
      // the output, though, and crossing from that silence back into real PCM
      // must own the same bounded de-click edge as any other audible absence.
      const micAudibleMissing = micSourceSample < 0 || micEvidenceMissing;
      const backingSourceSample = startSample + i;
      const backingSourceMissing =
        backingGapMask?.[i] === 1 || i >= backingFrontierMissingStart;
      const effectiveTwoSourceOwnership = this.bus.twoSourceOwnership;

      // Not yet arrived, rather than lost: the timeline has nothing past it.
      if (micEvidenceMissing && lateVoice?.awaitsHole && this.bus.micExpected
        && Math.floor(micSourceSample) + 1 >= this.mic.totalSamples) lateVoice.beginRun({
        source: micSourceSample,
        mixSample: startSample + i,
        timeline: this.mic,
        chain: {
          ...this.micTrack.voiceChainState(),
          output: this.outputLoudness?.limiterState() ?? null,
          reverb: this.reverb !== null && !this.micPremixedValue,
        },
      });
      const processedVoice = this.micTrack.processVoiceSample({
        samples: mic,
        i,
        sourceSample: micSourceSample,
        micReadStart,
        slew: micSlew,
        slewFrameEndPosition: micSlewFrameEndPosition,
        evidenceMissing: micEvidenceMissing,
        audibleMissing: micAudibleMissing,
      });
      // Eases back to unity whenever B is not in the mix: A alone is untouched.
      const balance = this.duetBalance?.next(duet !== null && duet.secondary.audible) ?? null;
      const voice = duet
        ? this.withSecondaryVoice(duet, i, processedVoice.voice, balance)
        : balance ? processedVoice.voice * balance.primary : processedVoice.voice;
      if (processedVoice.limited) this.limitedSamples += 1;
      if (processedVoice.heavilyLimited) this.heavyLimitedSamples += 1;
      // Release only once the departing source has run out: silent at the
      // output *and* read past everything it retained. A hole inside the tail
      // also silences it, and releasing there un-ducked the song and dropped
      // the summing headroom under the retained PCM after the hole.
      if (
        this.bus.micReleaseHeld
        && !this.bus.micExpected
        && this.micEdge.silenced
        && !this.micEdge.replacementActive
        && !retainsPcmAfter(this.mic, micSourceSample)
      ) {
        this.bus.releaseMicHold();
      }

      let songContribution = (song[i] / 32768) * songGain;
      this.beginBackingCaptureRestartEdgeIfDue(backingSourceSample);
      songContribution = this.backingEdge.apply(
        songContribution,
        backingSourceMissing,
        backingSourceMissing,
      );
      if (
        this.bus.backingReleaseHeld
        && !this.bus.backingExpected
        && this.backingEdge.silenced
        && !this.backingEdge.replacementActive
        && !retainsPcmAfter(this.backing, backingSourceSample)
      ) {
        this.bus.releaseBackingHold();
      }
      // A premixed capture carries the song: it gets no room of its own, but
      // a tail already started rings out.
      const reverb = this.reverb ? this.reverb.wetFor(this.micPremixedValue ? 0 : voice) : 0;
      const summed = this.bus.mixSample(
        voice + reverb,
        songContribution,
        effectiveTwoSourceOwnership,
        micAudibleMissing,
        backingSourceMissing,
      );
      // Never pass on a sample that is not a number: it would hold the output
      // stage's meter and limiter, and the room, silent.
      const finiteSum = Number.isFinite(summed) ? summed : 0;
      if (finiteSum !== summed) this.nonFiniteSamples += 1;
      const value = this.outputLoudness ? this.outputLoudness.process(finiteSum, this.bus.duckAmount) : finiteSum;

      // Normal two-source peaks have already had deterministic summing headroom
      // reserved. Keep this clamp as an invariant/backstop for unexpected future
      // inputs or limiter overshoot, and keep counting it as audible distortion.
      if (value > 1 || value < -1) this.clippedSamples += 1;
      const clamped = Math.max(-1, Math.min(1, value));
      const mixed = Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767);
      output.writeInt16LE(mixed, i * 2);

      // Measurement only. The same headroom mixSample just applied.
      const headroomGain = this.bus.headroomGain;
      const voiceShare = voice * headroomGain;
      const backingShare = songContribution * headroomGain;
      voiceStem.writeInt16LE(pcm16(voiceShare), i * 2);
      backingStem.writeInt16LE(pcm16(backingShare), i * 2);
      if (lateVoice?.recording) {
        const outputGain = this.outputLoudness?.appliedGain ?? 1;
        lateVoice.sample({
          source: micSourceSample,
          missing: micEvidenceMissing,
          raw: mic[i],
          micGain: 10 ** (this.micGain.projectDb(0) / 20),
          voice: processedVoice.voice,
          share: (balance?.primary ?? 1) * headroomGain,
          stem: voiceShare,
          sum: finiteSum * outputGain,
          outputGain,
          mixed,
        });
      }
      if (loudness.voice.push(voiceShare)) this.outputLoudness?.observeVoice(loudness.voice.momentaryLufs);
      loudness.voiceSource.push(voice);
      loudness.ownVoice.push(processedVoice.voice);
      loudness.backing.push(backingShare);
      loudness.backingSource.push(song[i] / 32768);
      loudness.mix.push(clamped);
    }

    let micInputClippedSamples = 0;
    if (micInputClippingMask) {
      for (let i = 0; i < micInputClippingMask.length; i += 1) {
        if (micInputClippingMask[i] !== 1) continue;
        const missing = micSlew
          ? micSlew.missingMask[i] === 1
          : micGapMask?.[i] === 1 || i >= micFrontierMissingStart;
        if (!missing) micInputClippedSamples += 1;
      }
    }
    micInputClippedSamples += crossfadeMicInputClippedSamplesDelta;

    const evidence: MixFrameEvidence = {
      micGapSamples: micReadEvidence.gapSamples,
      backingGapSamples: backingReadEvidence.gapSamples,
      micStarvedSamples: this.bus.micExpected ? micReadEvidence.frontierMissingSamples : 0,
      backingStarvedSamples: this.bus.backingExpected ? backingReadEvidence.frontierMissingSamples : 0,
      micUnavailableSamples: this.bus.micExpected ? 0 : micReadEvidence.frontierMissingSamples,
      micExpectedSamples: this.bus.micExpected ? this.frameSamples : 0,
      backingUnavailableSamples: this.bus.backingExpected ? 0 : backingReadEvidence.frontierMissingSamples,
      ...(this.bus.backingExpected
        && backingReadEvidence.gapSamples === 0
        && backingReadEvidence.frontierMissingSamples === 0
        && song.every((sample) => sample === 0) ? { backingDigitalSilence: true } : {}),
      clippedSamples: this.clippedSamples - clippedBefore,
      micInputClippedSamples: Math.max(0, micInputClippedSamples),
      limitedSamples: this.limitedSamples - limitedBefore,
      heavyLimitedSamples: this.heavyLimitedSamples - heavyLimitedBefore,
      unheaderedSamples:
        micReadEvidence.unheaderedSamples
        + backingReadEvidence.unheaderedSamples
        + crossfadeUnheaderedSamplesDelta,
      ...(duet ? this.secondaryFrameEvidence(duet) : {}),
    };

    this.micTrack.readHead.emittedFrame(plan.readHeadFrame, startSample,
      micReadEvidence.gapSamples === 0 && micReadEvidence.frontierMissingSamples === 0);

    this.trim(this.mic, startSample - this.retentionSamples);
    this.trim(this.backing, startSample - this.backingRetentionSamples);
    if (duet) this.finishSecondaryFrame(duet, startSample);
    return { frame: output, evidence, stems: { voice: voiceStem, backing: backingStem } };
  }

  /** What B contributed to this frame's evidence; zeros while B is silent. */
  private secondaryFrameEvidence(duet: SecondaryFrame) {
    const audible = duet.secondary.audible;
    return {
      secondaryAudibleSamples: audible ? this.frameSamples : 0,
      secondaryGapSamples: audible ? duet.read.evidence.gapSamples : 0,
      secondaryStarvedSamples: audible ? duet.read.evidence.frontierMissingSamples : 0,
    };
  }

  /** B's frame at the same room position, planned on B's own track. */
  private readSecondaryFrame(secondary: SecondaryVoice, startSample: number): SecondaryFrame {
    const track = secondary.track;
    const plan = track.planMicRead(startSample, secondary.audible, secondary.blend > 0);
    track.measureReadHeadroom(plan, secondary.audible);
    const read = track.readMicFrame(plan);
    return {
      secondary, plan, read,
      slewFrameEndPosition: read.slew ? read.slew.firstPosition + this.frameSamples * read.slew.rate : 0,
      blendStep: 1 / Math.max(1, Math.round((SECONDARY_BLEND_MS * this.sampleRate) / 1000)),
      sumReleaseStep: 1 - Math.exp(-1000 / (SECONDARY_SUM_RELEASE_MS * this.sampleRate)),
    };
  }

  /**
   * One sample of A and B together: their sum, as two singers in one room
   * would sound, so a harmony keeps the balance they sang it at. The bus
   * reserves summing headroom for one voice at the limiter ceiling, so a sum
   * that would pass the ceiling is turned down: at once when it does, and
   * back up over SECONDARY_SUM_RELEASE_MS. The output never exceeds the
   * ceiling, and a singer alone is untouched. B fades in and out over
   * SECONDARY_BLEND_MS, so joining is not a click.
   *
   * `balance` turns the louder voice down in the sum (`duet-balance.ts`). The
   * balance counters take the voices before it, so the correction is judged
   * on what the singers sent, not on its own effect.
   */
  private withSecondaryVoice(
    duet: SecondaryFrame, i: number, primaryVoice: number, balance: DuetBalanceGain | null,
  ) {
    const { secondary, plan, read } = duet;
    const sourceSample = read.slew ? read.slew.firstPosition + i * read.slew.rate : plan.micReadStart + i;
    const evidenceMissing = read.slew
      ? read.slew.missingMask[i] === 1
      : read.gapMask?.[i] === 1 || i >= read.frontierMissingStart;
    const processed = secondary.track.processVoiceSample({
      samples: read.samples,
      i,
      sourceSample,
      micReadStart: plan.micReadStart,
      slew: read.slew,
      slewFrameEndPosition: duet.slewFrameEndPosition,
      evidenceMissing,
      audibleMissing: sourceSample < 0 || evidenceMissing,
    });
    if (secondary.audible) {
      if (!evidenceMissing && processed.heavilyLimited) secondary.heavyLimitedSamples += 1;
      // The balance takes what the sum takes, missing B included: B's PCM
      // that stopped arriving is silence in the room, so A singing on reads
      // as A alone and a duet correction is let go, not held for good.
      secondary.primaryEnergy += primaryVoice * primaryVoice;
      secondary.secondaryEnergy += processed.voice * processed.voice;
      secondary.balanceSamples += 1;
    }
    const target = secondary.audible && secondary.pendingLagMs === null ? 1 : 0;
    secondary.blend = secondary.blend < target
      ? Math.min(target, secondary.blend + duet.blendStep)
      : Math.max(target, secondary.blend - duet.blendStep);
    const primaryGain = balance?.primary ?? 1;
    if (secondary.blend === 0 && secondary.sumGain === 1) return primaryVoice * primaryGain;
    const ceiling = this.micLimiter.ceiling;
    const a = Math.max(-ceiling, Math.min(ceiling, primaryVoice)) * primaryGain;
    const b = Math.max(-ceiling, Math.min(ceiling, processed.voice)) * (balance?.secondary ?? 1);
    const sum = a + b * secondary.blend;
    const allowed = Math.abs(sum) > ceiling ? ceiling / Math.abs(sum) : 1;
    secondary.sumGain = allowed < secondary.sumGain
      ? allowed
      : Math.min(allowed, secondary.sumGain + duet.sumReleaseStep * (1 - secondary.sumGain));
    return sum * secondary.sumGain;
  }

  private finishSecondaryFrame(duet: SecondaryFrame, startSample: number) {
    const { secondary, plan, read } = duet;
    const track = secondary.track;
    track.readHead.emittedFrame(plan.readHeadFrame, startSample,
      read.evidence.gapSamples === 0 && read.evidence.frontierMissingSamples === 0);
    if (secondary.audible) {
      secondary.gapSamples += read.evidence.gapSamples;
      secondary.starvedSamples += read.evidence.frontierMissingSamples;
      secondary.mixedFrames += 1;
    }
    if (read.evidence.gapSamples + read.evidence.frontierMissingSamples < this.frameSamples) {
      secondary.heardAtFrame = this.frameIndex;
    }
    // Faded out for a jump: B comes back in at the new lag from the next frame.
    if (secondary.pendingLagMs !== null && secondary.blend === 0) {
      track.readHead.setAlignment({ calibratedMicLagMs: secondary.pendingLagMs });
      secondary.pendingLagMs = null;
    }
    trimPcmTimeline(track.timeline, startSample - this.retentionSamples);
    track.captureRestarts.trimBefore(startSample - this.retentionSamples);
    track.clipping.trimBefore(startSample - this.retentionSamples);
    if (secondary.detaching && secondary.blend === 0) this.secondary = null;
  }
}

/**
 * How far a voice's timeline would reach with this packet placed: where the
 * packet starts, if it continues the timeline's capture (pcm-ingest places it
 * by its own source position), and never less than what is already placed. A
 * packet of a new capture is anchored at the room clock, so only what is
 * placed counts for it. Checking only what is placed would let a sender whose
 * refused packets kept counting land its next one far ahead.
 */
function placementReach(timeline: PcmTimeline, frame: PcmFrame, sourceRate: number | null, mixRate: number) {
  if (
    frame.firstSampleIndex === null || !sourceRate
    || timeline.generation !== frame.generation || timeline.sourceRate !== sourceRate
  ) return timeline.totalSamples;
  const start = Math.ceil((frame.firstSampleIndex * mixRate) / sourceRate) + timeline.originOffset;
  return Math.max(timeline.totalSamples, start);
}

/** A packet refused for running ahead: nothing placed, as a fully late packet. */
function refusedAhead(timeline: PcmTimeline): PcmIngestResult {
  return { samples: new Int16Array(0), start: timeline.totalSamples, captureRestarted: false };
}

/** How long B takes to fade in or out of the room mix. */
const SECONDARY_BLEND_MS = 50;
/** A change in B's lag larger than this fades out and jumps instead of easing. */
const SECONDARY_JUMP_MS = 100;
/** How recent B's PCM must be for B to count as singing, not just allowed to. */
const SECONDARY_HEARD_WINDOW_MS = 500;
/** How fast the A+B sum comes back up after a peak turned it down. */
const SECONDARY_SUM_RELEASE_MS = 80;

type SecondaryVoice = {
  track: MicTrack;
  audible: boolean;
  /** 0 = A alone; 1 = B at full level. */
  blend: number;
  /** Gain on the A+B sum that keeps it under the ceiling; 1 = untouched. */
  sumGain: number;
  detaching: boolean;
  gapSamples: number;
  starvedSamples: number;
  mixedFrames: number;
  /** The last mix frame that held any of B's PCM; null before the first. */
  heardAtFrame: number | null;
  /** A lag too far to ease to, applied once B has faded out; null otherwise. */
  pendingLagMs: number | null;
  /** B's samples its limiter held down audibly while B was heard, since this track began. */
  heavyLimitedSamples: number;
  /**
   * Each voice's energy as the sum takes it (after gain, compressor and
   * limiter), summed over samples while B is heard: the duet's balance.
   */
  primaryEnergy: number;
  secondaryEnergy: number;
  balanceSamples: number;
};

type SecondaryFrame = {
  secondary: SecondaryVoice;
  plan: MicReadPlan;
  read: ReturnType<MicTrack['readMicFrame']>;
  slewFrameEndPosition: number;
  blendStep: number;
  sumReleaseStep: number;
};

function pcm16(value: number) {
  const clamped = Math.max(-1, Math.min(1, value));
  return Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767);
}
