import {
  captureClippingSnapshot,
  captureLevelSnapshot,
  captureRecentInputClippingDetected,
  enforceUnprocessedCapture,
  readCaptureSettings,
} from './capture-observability.js';
import { createMicCaptureGraph } from './mic-capture-graph.js';
import { claimMicrophoneAudio } from './audio-session-policy.js';
import { createMicOpusTrial } from './mic-opus-trial.js';
import { WebSocketAudioTransport } from './audio-transport.js';

const HEADER_BYTES = 24;
const CLOCK_PROOF_WINDOW_MS = 5_000;
const MIN_CLOCK_RATE_RATIO = 0.75;
const MAX_CLOCK_RATE_RATIO = 1.25;
const OPUS_FRAME_SAMPLES = 960;
/** A muted input gets this long to come back by itself before B's Mic is reopened. */
const MUTED_GRACE_MS = 8_000;
/** An input gap gets this long to recover in the Worklet before B's Mic is reopened. */
const GAP_GRACE_MS = 3_000;
/** Reopening without a tap waits this long for a suspended AudioContext. */
const REOPEN_RESUME_TIMEOUT_MS = 2_000;
/**
 * The longest one reopen may take to get the microphone. getUserMedia can wait
 * on a permission prompt indefinitely; past this the try is abandoned so the
 * next one, or the failure B can rejoin from, still comes.
 */
const REOPEN_INPUT_TIMEOUT_MS = 10_000;

/**
 * Whether B sends Opus, as the main Mic does when the server's codec trial is
 * on: about 128 kbps instead of PCM16's 768 kbps at 48 kHz. Fetched once at
 * load, so the tap that starts B's capture still creates its AudioContext
 * synchronously (iOS). Until it is known, or if it fails, B sends PCM.
 */
let micCodec = { opus: false, bitrate: 128_000 };
if (typeof fetch === 'function' && typeof location !== 'undefined') {
  fetch('/mic-codec-config', { cache: 'no-store' })
    .then(response => response.ok ? response.json() : null)
    .then((config) => {
      if (config?.opus === true) micCodec = { opus: true, bitrate: Number(config.bitrate) || 128_000 };
    })
    .catch(() => {});
}

/** Relay AudioPacket v2. Sample index belongs to the NATIVE AudioWorklet
 * capture clock; dropped chunks still advance that clock. */
export function encodeChoirMicV2(pcm, generation, sequence, firstSampleIndex) {
  if (!(pcm instanceof ArrayBuffer) || !pcm.byteLength || pcm.byteLength % 2
    || !Number.isSafeInteger(firstSampleIndex) || firstSampleIndex < 0
    || !Number.isSafeInteger(firstSampleIndex + pcm.byteLength / 2)
    || !Number.isInteger(generation) || generation < 0 || generation > 0xffff_ffff
    || !Number.isInteger(sequence) || sequence < 0 || sequence > 0xffff_ffff)
    throw new RangeError('Invalid secondary native PCM packet');
  const packet = new ArrayBuffer(HEADER_BYTES + pcm.byteLength);
  const view = new DataView(packet);
  view.setUint16(0, 0x4c52, true); // 'RL'
  view.setUint8(2, 2); // PCM v2; NEVER Opus v3
  view.setUint8(3, 1); // Mic only; never Robot backing
  view.setUint32(4, generation, true);
  view.setUint32(8, sequence, true);
  view.setUint32(12, pcm.byteLength / 2, true);
  view.setFloat64(16, firstSampleIndex, true);
  new Uint8Array(packet, HEADER_BYTES).set(new Uint8Array(pcm));
  return packet;
}

/** A separate B AudioContext/track/Worklet with no connection to N=1.
 * Mic permission is requested ONLY from the user's "Connect second Mic"
 * gesture, before any short-lived room claim is issued.
 */
export class ChoirSecondaryCapture {
  /**
   * `onFailure`: B's capture is gone for good. `onTrouble`, when given: B's
   * input stopped or changed in a way `reopen()` can come back from.
   */
  constructor(onFailure = () => {}, onTrouble = null) {
    this.onFailure = onFailure;
    this.onTrouble = onTrouble;
    this.mutedTimer = null;
    this.gapTimer = null;
    /** The AudioContext the capture Worklet module is installed in. */
    this.workletContext = null;
    /** This capture's statechange listener: a kept context outlives it. */
    this.contextStateListener = null;
    this.epoch = 0;
    this.claimedAudio = false;
    this.stream = null;
    this.context = null;
    this.graph = null;
    this.socket = null;
    this.transport = new WebSocketAudioTransport();
    this.rate = null;
    this.generation = null;
    this.cursor = 0;
    this.sequence = 0;
    this.track = null;
    this.clockWallOriginMs = null;
    this.clockSampleOrigin = 0;
    /** The Opus encoder while B sends Opus v3; null sends PCM v2. */
    this.opus = null;
    /** Capture timing of chunks queued for Opus, by first sample, until sent. */
    this.queuedAnchors = new Map();
    /** What B's page reports of its own Mic (healthReport), as the main Mic's uplink health does. */
    this.captureSettings = null;
    this.latestLevel = null;
    this.clippedSinceReport = false;
  }

  /** The AudioPacket version B registers and sends with. */
  get packetVersion() {
    return this.opus ? 3 : 2;
  }

  /**
   * B's own tap: a new AudioContext (iOS lets it run only from a gesture),
   * then B's microphone.
   */
  async prepare() {
    this.stop();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('HTTPS microphone required');
    const epoch = this.epoch;
    // As the main Mic does: iOS enters play-and-record before the input
    // opens, rather than switching while B's local song plays.
    claimMicrophoneAudio(true, this);
    this.claimedAudio = true;
    // Opus takes 20 ms frames at 48 kHz, so ask for that rate, as app.js does.
    const context = new AudioContext({ latencyHint: 'interactive', ...(micCodec.opus ? { sampleRate: 48_000 } : {}) });
    this.context = context;
    // Invoke resume() in the SAME user gesture, before the asynchronous
    // permission dialog consumes transient activation (notably on iOS).
    // Full graph readiness is checked again after the worklet is installed.
    void context.resume().catch(() => {});
    return this.openInput(epoch, context, false);
  }

  /**
   * Opens B's microphone again without a tap, after its route changed or its
   * input stopped: a new track, Worklet graph and capture generation, on the
   * running AudioContext when there is one. A context that will not run
   * without a gesture (iOS) fails here, and B has to join again.
   */
  async reopen() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('HTTPS microphone required');
    const kept = this.context && this.context.state !== 'closed' ? this.context : null;
    this.release({ keepContext: kept !== null });
    const epoch = this.epoch;
    if (!this.claimedAudio) {
      claimMicrophoneAudio(true, this);
      this.claimedAudio = true;
    }
    const context = kept ?? new AudioContext({ latencyHint: 'interactive', ...(micCodec.opus ? { sampleRate: 48_000 } : {}) });
    this.context = context;
    if (context.state !== 'running') {
      await Promise.race([
        context.resume(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('AudioContext will not resume')), REOPEN_RESUME_TIMEOUT_MS)),
      ]);
    }
    if (this.epoch !== epoch) return null;
    if (context.state !== 'running') throw new Error('Capture AudioContext is not running');
    // A failed try keeps the context for the next one.
    const opening = this.openInput(epoch, context, true);
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        // Retire the try: a microphone granted after this is stopped by
        // openInput's own epoch checks.
        if (this.epoch === epoch) this.release({ keepContext: true });
        reject(new Error('Microphone did not open in time'));
      }, REOPEN_INPUT_TIMEOUT_MS);
    });
    opening.catch(() => {});
    try {
      return await Promise.race([opening, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** B's microphone, Worklet graph and encoder on `context`, as capture `epoch`. */
  async openInput(epoch, context, keepContextOnError) {
    const wantOpus = micCodec.opus;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false,
          noiseSuppression: false, autoGainControl: false },
        video: false,
      });
      if (this.epoch !== epoch) {
        stream.getTracks().forEach(track => track.stop());
        return null;
      }
      this.stream = stream;
      await enforceUnprocessedCapture(stream);
      if (this.epoch !== epoch) return null;
      this.captureSettings = readCaptureSettings(stream);
      this.latestLevel = null;
      this.clippedSinceReport = false;
      const rate = context.sampleRate;
      if (!Number.isSafeInteger(rate) || rate < 8_000 || rate > 192_000)
        throw new Error('Invalid capture sample rate');
      if (this.workletContext !== context) {
        await context.audioWorklet.addModule('/capture-worklet.js');
        if (this.epoch !== epoch) return null;
        this.workletContext = context;
      }
      await context.resume();
      if (this.epoch !== epoch || context.state !== 'running')
        throw new Error('Capture AudioContext is not running');
      const generation = new Uint32Array(1);
      crypto.getRandomValues(generation);
      this.generation = generation[0] || 1;
      this.rate = rate;
      this.cursor = 0;
      this.sequence = 0;
      this.clockWallOriginMs = null;
      this.clockSampleOrigin = 0;
      this.track = stream.getAudioTracks()[0] ?? null;
      if (!this.track || this.track.readyState !== 'live') throw new Error('Microphone track unavailable');
      if (wantOpus && rate === 48_000) {
        // An encoder that will not start leaves B on PCM, not out of the room.
        const opus = await createMicOpusTrial({
          bitrate: micCodec.bitrate,
          onPacket: packet => this.sendOpusPacket(packet),
          onDrop: () => {},
          onError: () => { if (this.epoch === epoch) this.trouble('opus-failed'); },
        }).catch(() => null);
        if (this.epoch !== epoch) { opus?.close(); return null; }
        if (opus) {
          opus.reset(this.generation);
          this.opus = opus;
          this.transport.setEncodedBitrate(opus.bitrate);
        }
      }
      const current = () => this.epoch === epoch;
      // A muted input (a call, Siri, another app taking the Mic) usually comes
      // back by itself: wait for it before reopening.
      if (this.track.muted) this.noteMuted(epoch);
      this.track.addEventListener('mute', () => { if (current()) this.noteMuted(epoch); });
      this.track.addEventListener('unmute', () => { if (current()) this.clearMuted(); });
      this.track.addEventListener('ended', () => { if (current()) this.trouble('input-ended'); }, { once: true });
      const onStateChange = () => {
        if (current() && context.state !== 'running') this.trouble(`context-${context.state}`);
      };
      context.addEventListener('statechange', onStateChange);
      this.contextStateListener = { context, listener: onStateChange };
      this.graph = createMicCaptureGraph({
        epoch, sessionEpoch: epoch, stream, context,
        isCurrent: current,
        onCaptureMessage: (event, graph) => this.onCapture(event, graph, epoch),
        onProcessorError: () => this.trouble('processor-error'),
        onInputDeviceChanged: () => this.trouble('input-device-changed'),
        onInputDeviceRemoved: () => this.trouble('input-device-removed'),
      });
      return rate;
    } catch (error) {
      if (this.epoch === epoch) this.release({ keepContext: keepContextOnError });
      else stream?.getTracks().forEach(track => track.stop());
      throw error;
    }
  }

  /** The input went quiet: reopen only if it stays that way. */
  noteMuted(epoch) {
    if (this.mutedTimer !== null) return;
    this.mutedTimer = setTimeout(() => {
      this.mutedTimer = null;
      if (this.epoch === epoch) this.trouble('input-muted');
    }, MUTED_GRACE_MS);
  }

  clearMuted() {
    if (this.mutedTimer !== null) clearTimeout(this.mutedTimer);
    this.mutedTimer = null;
  }

  /**
   * Something B's capture can come back from by reopening (onTrouble), as the
   * main Mic rebuilds its own. Without a handler it is a failure, as before.
   */
  trouble(reason) {
    this.clearMuted();
    this.clearGap();
    if (!this.onTrouble) {
      this.fail(reason);
      return;
    }
    // Nothing more from this capture until it is reopened.
    ++this.epoch;
    this.onTrouble(reason);
  }

  /**
   * Which capture sample was being recorded at `sampledAtPerformanceMs`, as
   * the main Mic's sample/song anchor (app.js) computes it: the server maps
   * it against B's local YouTube position for YouTube-time alignment.
   */
  anchorFor(sampledAtPerformanceMs) {
    const anchor = this.lastChunk;
    if (!anchor || !this.context || this.context.state !== 'running' || this.rate === null) return null;
    const now = performance.now();
    const age = now - anchor.observedAt;
    if (age < 0 || age > 250) return null;
    if (!Number.isFinite(sampledAtPerformanceMs)
      || now - sampledAtPerformanceMs < 0 || now - sampledAtPerformanceMs > 100) return null;
    const index = anchor.firstSampleIndex
      + (this.context.currentTime - anchor.contextTime + (sampledAtPerformanceMs - now) / 1000) * this.rate;
    if (!Number.isFinite(index)) return null;
    return {
      generation: this.generation, sampleRate: this.rate, sampleIndex: anchor.firstSampleIndex,
      mediaDeltaSeconds: (anchor.firstSampleIndex - index) / this.rate, uncertaintyMs: 40,
    };
  }

  attach(socket, sampleRate) {
    if (!this.graph || !this.context || this.context.state !== 'running'
      || !this.track || this.track.readyState !== 'live' || this.track.muted
      || sampleRate !== this.rate || socket.readyState !== WebSocket.OPEN)
      return false;
    // Each newly claimed B socket owns a fresh server decoder. Keep the
    // capture clock, but start its encoder history at the same boundary.
    // reset also fences pending output produced for the retired socket.
    if (socket !== this.socket) {
      this.lastChunk = null;
      this.queuedAnchors.clear();
      this.opus?.reset(this.generation);
    }
    this.socket = socket;
    this.transport.bind(socket, { sampleRate });
    return true;
  }

  onCapture(event, graph, epoch) {
    if (this.epoch !== epoch || this.graph !== graph) return;
    const value = event.data instanceof ArrayBuffer
      ? { buffer: event.data, capturedAtContextTime: null }
      : event.data?.type === 'pcm' && event.data.buffer instanceof ArrayBuffer
        ? event.data : null;
    if (event.data?.type === 'input-gap') {
      if (event.data.recovered === true) this.clearGap();
      else if (event.data.reason !== 'digital-silence') this.noteGap(epoch);
      return;
    }
    if (event.data?.type === 'input-level') {
      this.latestLevel = captureLevelSnapshot(event.data);
      if (captureRecentInputClippingDetected(captureClippingSnapshot(event.data))) this.clippedSinceReport = true;
      return;
    }
    if (!value) return;
    // No clearGap here: through a gap the Worklet keeps sending PCM padded
    // with silence to hold the timeline, so only its `recovered` report ends it.
    const pcm = value.buffer;
    graph.submitVisualAnalysis(pcm);
    // Own the Worklet buffer before doing any fallible clock or network work.
    // A capture-clock failure stops the graph, but must still exit this scope.
    try {
      const samples = pcm.byteLength / 2;
      const firstSampleIndex = this.cursor;
      // ALWAYS advance native cursor even if WebSocket is late/disconnected.
      this.cursor += samples;
      const nowMs = performance.now();
      if (this.clockWallOriginMs === null) {
        this.clockWallOriginMs = nowMs;
        this.clockSampleOrigin = this.cursor;
      } else {
        const elapsedMs = nowMs - this.clockWallOriginMs;
        if (elapsedMs >= CLOCK_PROOF_WINDOW_MS) {
          const capturedSamples = this.cursor - this.clockSampleOrigin;
          const clockRateRatio = (capturedSamples / this.rate) / (elapsedMs / 1000);
          if (!Number.isFinite(clockRateRatio)
            || clockRateRatio < MIN_CLOCK_RATE_RATIO
            || clockRateRatio > MAX_CLOCK_RATE_RATIO) {
            this.trouble('capture-clock-diverged');
            return;
          }
          // Periodically re-anchor after healthy evidence; a long singer
          // session never grows into a lifetime-average hiding a fresh stall.
          this.clockWallOriginMs = nowMs;
          this.clockSampleOrigin = this.cursor;
        }
      }
      const age = Number.isFinite(value.capturedAtContextTime)
        ? this.context.currentTime - value.capturedAtContextTime : Infinity;
      const socket = this.socket;
      if (!socket || socket.readyState !== WebSocket.OPEN
        || !Number.isFinite(age) || age > 0.2 || age < -0.05
        || !samples || samples > Math.ceil(this.rate * .2)) return;
      // Publish an anchor only for a chunk admitted to this media path.
      if (this.opus) {
        // The encoder copies the chunk before the worklet gets its buffer back.
        if (samples !== OPUS_FRAME_SAMPLES || !this.opus.encode(pcm, this.sequence, firstSampleIndex)) return;
        this.sequence = (this.sequence + 1) >>> 0;
        // Queued for encoding is not sent: the anchor moves only when the
        // encoded packet actually leaves on this socket (sendOpusPacket).
        this.queuedAnchors.set(firstSampleIndex, { contextTime: value.capturedAtContextTime, observedAt: nowMs });
        while (this.queuedAnchors.size > 8) this.queuedAnchors.delete(this.queuedAnchors.keys().next().value);
        return;
      } else {
        const packet = encodeChoirMicV2(pcm, this.generation, this.sequence, firstSampleIndex);
        if (!this.sendPacket(packet)) return;
      }
      this.sequence = (this.sequence + 1) >>> 0;
      this.lastChunk = { firstSampleIndex, contextTime: value.capturedAtContextTime, observedAt: nowMs };
    } finally {
      // The audio thread owns its own recycled chunk buffer; return after
      // all packet bytes have been copied, never while encoding it.
      // The original graph is responsible for rejecting returns after dispose.
      // Do not test this.epoch: fail() increments it before this finally runs.
      graph.returnBuffer(pcm);
    }
  }

  /**
   * What B's page has seen of its own Mic since the last report: the browser's
   * applied settings, the latest level, a flat-topped input, and a narrowband
   * Mic. Null without a running capture. Clipping restarts with each report.
   */
  healthReport() {
    if (!this.graph || this.generation === null) return null;
    const report = {
      generation: this.generation >>> 0,
      capture: this.captureSettings,
      captureLevel: this.latestLevel,
      captureClippingRecent: this.clippedSinceReport,
      captureNarrowbandHz: this.graph.visualAnalysis?.narrowbandHz ?? null,
    };
    this.clippedSinceReport = false;
    return report;
  }

  /** An encoded Opus packet, sent on B's media socket if it can take it now. */
  sendPacket(packet) {
    if (!this.socket || this.transport.socket !== this.socket) return false;
    return this.transport.send(packet).sent;
  }

  /** An encoded Opus packet; a sent one becomes the song anchor's chunk. */
  sendOpusPacket(packet) {
    const view = new DataView(packet);
    const firstSampleIndex = view.getFloat64(16, true);
    const chunk = this.queuedAnchors.get(firstSampleIndex);
    this.queuedAnchors.delete(firstSampleIndex);
    if (!this.sendPacket(packet)) return false;
    if (chunk && view.getUint32(4, true) === this.generation) this.lastChunk = { firstSampleIndex, ...chunk };
    return true;
  }

  /** The Worklet reported missing input: reopen only if it does not recover. */
  noteGap(epoch) {
    if (this.gapTimer !== null) return;
    this.gapTimer = setTimeout(() => {
      this.gapTimer = null;
      if (this.epoch === epoch) this.trouble('input-gap');
    }, GAP_GRACE_MS);
  }

  clearGap() {
    if (this.gapTimer !== null) clearTimeout(this.gapTimer);
    this.gapTimer = null;
  }

  fail(reason) {
    this.stop();
    this.onFailure(reason);
  }

  stop() {
    this.release({ keepContext: false });
  }

  /**
   * Everything of this capture but, with `keepContext`, its running
   * AudioContext and iOS audio claim, which a reopen without a tap needs.
   */
  release({ keepContext }) {
    ++this.epoch;
    this.clearMuted();
    this.clearGap();
    this.socket = null;
    this.transport.unbind();
    this.transport.setEncodedBitrate(null);
    this.opus?.close();
    this.opus = null;
    this.graph?.dispose();
    this.graph = null;
    if (this.contextStateListener) {
      const { context, listener } = this.contextStateListener;
      try { context.removeEventListener('statechange', listener); } catch {}
      this.contextStateListener = null;
    }
    this.track = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    if (!keepContext) {
      const ctx = this.context;
      this.context = null;
      this.workletContext = null;
      if (ctx) void ctx.close().catch(() => {});
      if (this.claimedAudio) {
        this.claimedAudio = false;
        claimMicrophoneAudio(false, this);
      }
    }
    this.rate = null;
    this.generation = null;
    this.clockWallOriginMs = null;
    this.clockSampleOrigin = 0;
    this.lastChunk = null;
    this.queuedAnchors.clear();
  }
}
