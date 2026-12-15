import { MicMediaPathRecovery } from './mic-media-path-recovery.js';
import { encodeAudioUplinkHealth } from '../shared/audio-uplink-health-wire.js';
import { LIVE_PREBUFFER_MS } from '../shared/live-buffer.js';
import {
  MAX_RETRANSMIT_REQUEST_SEQUENCES,
  decodeRetransmitRequest,
} from '../shared/retransmit-request.js';

const WEB_SOCKET_OPEN = 1;

/**
 * Ceiling for one QUIC datagram, in bytes.
 *
 * Deliberately below a 1200-byte QUIC packet rather than at it: the datagram
 * frame rides inside that packet, after UDP/IP and QUIC headers, so a budget
 * equal to the observed packet size still does not fit. 1000 leaves room for
 * those headers on any path that carries a conventional 1200-byte QUIC packet,
 * and splits one 20 ms 48 kHz mono chunk into two datagrams rather than many.
 */
const DEFAULT_DATAGRAM_PACKET_BYTES_CEILING = 1000;

/**
 * Outgoing datagrams that may sit queued, in packets.
 *
 * Covers one 20 ms chunk's burst at the ceiling above with room to spare, and
 * no more: every queued datagram is delay on a live voice path, so a genuinely
 * backpressured link should still start dropping quickly rather than building
 * a backlog of audio that is already too late to be worth sending.
 */
const DEFAULT_DATAGRAM_QUEUE_PACKETS = 4;

/**
 * Longest an accepted WebTransport datagram write may stay unresolved before
 * that media path is considered stalled. A realtime capture keeps producing
 * new packets, so the next packet after this deadline demotes the stalled path
 * and continues over WebSocket without replaying already-submitted datagrams.
 */
const DEFAULT_DATAGRAM_WRITE_TIMEOUT_MS = 1000;

/**
 * Datagrams waiting for a free write slot, in packets and in age.
 *
 * The write slots above are held until the platform settles each write, which
 * happens on a later task. A main-thread stall releases its whole capture
 * backlog back to back, so without somewhere to wait every datagram past the
 * fourth was dropped as "congested" even though the network was idle. Each
 * packet carries its own capture position, so a few tens of milliseconds of
 * waiting costs no timeline accuracy - Relay places it by sample index and the
 * mix reads hundreds of milliseconds behind the frontier. The age bound keeps
 * a genuinely backpressured path dropping instead of building stale voice.
 * 72 packets holds the 600 ms capture-dispatch budget at two datagrams per
 * 20 ms chunk.
 */
const DEFAULT_DATAGRAM_BACKLOG_PACKETS = 72;
const DEFAULT_DATAGRAM_BACKLOG_MS = 200;

/**
 * Oldest an accepted datagram may wait inside the browser before it is dropped
 * there (WebTransportDatagramDuplexStream.outgoingMaxAge).
 *
 * Writes resolve once the browser has queued a datagram, so a congested QUIC
 * path can hold audio there that nothing above sees. On 2026-10-09 an iPhone
 * submitted every packet while Relay received about half and its captured
 * audio queued up to 6 s. Audio queued to within 100 ms of Relay's prebuffer
 * cannot also cross the network in time to be heard. Best effort: whether Safari
 * honours it is what the reported value and [mic-uplink-backlog] are for.
 */
const DEFAULT_DATAGRAM_OUTGOING_MAX_AGE_MS = LIVE_PREBUFFER_MS - 100;

/**
 * Recently sent media packets kept to answer Relay's retransmission requests.
 * About 1.3 s of 48 kHz audio at two datagrams per 20 ms chunk - longer than
 * Relay will ever hold a hole, so a request never names a packet already gone.
 */
const DEFAULT_RETRANSMIT_BUFFER_PACKETS = 128;

/**
 * Backoff before re-offering WebTransport after a transport-level demotion.
 *
 * A phone moving between Wi-Fi and cellular, a NAT rebinding or one failed
 * write closes the datagram session, and the capture then stayed on the
 * WebSocket fallback until the control socket happened to re-register. The
 * same capture-scoped offer is retried instead. A recovery quarantine is not
 * retried here: media recovery releases it once the fallback has proven
 * healthy for a while (see DEFAULT_WEBTRANSPORT_QUARANTINE_RELEASE_OBSERVATIONS).
 */
const DEFAULT_WEBTRANSPORT_RETRY_DELAYS_MS = Object.freeze([2_000, 5_000, 15_000, 30_000]);
/** A short, bounded name for a WebTransport failure, for uplink health. */
function webTransportErrorName(error) {
  const name = typeof error?.name === 'string' && error.name ? error.name : 'Error';
  const source = typeof error?.source === 'string' && error.source ? `/${error.source}` : '';
  return `${name}${source}`.replace(/[^A-Za-z0-9/_-]/g, '').slice(0, 48) || 'Error';
}

const AUDIO_PACKET_MAGIC = 0x4c52;
const AUDIO_PACKET_HEADER_BYTES = 24;

/** Generation and sequence of an AudioPacket v2, or null for anything else. */
function audioPacketIdentity(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < AUDIO_PACKET_HEADER_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0, true) !== AUDIO_PACKET_MAGIC || ![2, 3].includes(view.getUint8(2))) return null;
  return { generation: view.getUint32(4, true), sequence: view.getUint32(8, true) };
}

/**
 * WebSocket fallback must stay a realtime path too. 256 KiB at 48 kHz mono
 * PCM16 is about 2.7 seconds of stale voice, so keep a hard duration-derived
 * ceiling even when a legacy caller supplies a much larger byte threshold.
 */
export const DEFAULT_WEBSOCKET_BACKLOG_MS = 200;
export const DEFAULT_WEBSOCKET_PCM_SAMPLE_RATE = 48_000;
const PCM16_BYTES_PER_SAMPLE = 2;
const MEDIA_PATH_PACKET_COVERAGE_MIN_TOTAL = 32;

export function realtimeWebSocketBacklogBytes(
  sampleRate = DEFAULT_WEBSOCKET_PCM_SAMPLE_RATE,
  backlogMs = DEFAULT_WEBSOCKET_BACKLOG_MS,
) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError('sampleRate must be positive');
  }
  if (!Number.isFinite(backlogMs) || backlogMs <= 0) {
    throw new RangeError('backlogMs must be positive');
  }
  return Math.max(1, Math.round(
    (sampleRate * PCM16_BYTES_PER_SAMPLE * backlogMs) / 1000,
  ));
}

function monotonicNowMs() {
  const value = globalThis.performance?.now?.();
  return Number.isFinite(value) ? value : Date.now();
}

function base64Bytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function outgoingByteLength(value) {
  if (typeof value === 'string') return new TextEncoder().encode(value).byteLength;
  const byteLength = Number(value?.byteLength);
  return Number.isFinite(byteLength) && byteLength > 0 ? byteLength : 0;
}

function nonNegativeSafeInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/**
 * Media-plane boundary used by microphone capture.
 */
export class AudioTransport {
  maxPacketBytes() {
    return Number.POSITIVE_INFINITY;
  }

  send(_packet) {
    throw new Error('AudioTransport.send() must be implemented by an adapter.');
  }
}

export class WebSocketAudioTransport extends AudioTransport {
  constructor({
    maxBufferedBytes = 256 * 1024,
    realtimeBufferedBytes = realtimeWebSocketBacklogBytes(),
    nowMs = monotonicNowMs,
  } = {}) {
    super();
    if (!Number.isFinite(maxBufferedBytes) || maxBufferedBytes < 0) {
      throw new RangeError('maxBufferedBytes must be non-negative');
    }
    if (!Number.isFinite(realtimeBufferedBytes) || realtimeBufferedBytes <= 0) {
      throw new RangeError('realtimeBufferedBytes must be positive');
    }
    this.configuredMaxBufferedBytes = maxBufferedBytes;
    this.realtimeBufferedBytes = realtimeBufferedBytes;
    this.maxBufferedBytes = Math.min(maxBufferedBytes, realtimeBufferedBytes);
    this.socket = null;
    this.nowMs = nowMs;
    this.queuedWrites = [];
    this.queuedBytes = 0;
  }

  setRealtimePcmSampleRate(sampleRate) {
    const realtimeBufferedBytes = this.encodedBitrate
      ? Math.ceil((this.encodedBitrate / 8 + 28 * 50) * DEFAULT_WEBSOCKET_BACKLOG_MS / 1000)
      : realtimeWebSocketBacklogBytes(sampleRate);
    this.realtimeBufferedBytes = realtimeBufferedBytes;
    this.maxBufferedBytes = Math.min(this.configuredMaxBufferedBytes, realtimeBufferedBytes);
    return this.maxBufferedBytes;
  }

  setEncodedBitrate(bitrate = null) {
    this.encodedBitrate = bitrate;
    this.setRealtimePcmSampleRate(DEFAULT_WEBSOCKET_PCM_SAMPLE_RATE);
  }

  bind(socket, { sampleRate } = {}) {
    if (sampleRate !== undefined) this.setRealtimePcmSampleRate(sampleRate);
    this.socket = socket;
    this.queuedWrites = [];
    this.queuedBytes = 0;
  }

  unbind(socket = this.socket) {
    if (this.socket === socket) this.socket = null;
  }

  state() {
    const socket = this.socket;
    if (!socket || socket.readyState !== WEB_SOCKET_OPEN) {
      return {
        ready: false,
        reason: 'disconnected',
        bufferedAmount: 0,
        maxPacketBytes: this.maxPacketBytes(),
        path: 'websocket',
      };
    }

    const bufferedAmount = Number(socket.bufferedAmount) || 0;
    const now = Number(this.nowMs());
    // bufferedAmount is bytes still owned by the browser. Reconcile it with
    // accepted writes in FIFO order so slow drain cannot keep old bytes alive
    // forever just by making occasional progress. Include untracked control
    // writes conservatively from the first observation that can see them.
    let drained = Math.max(0, this.queuedBytes - bufferedAmount);
    while (drained > 0 && this.queuedWrites.length) {
      const entry = this.queuedWrites[0];
      const amount = Math.min(drained, entry.bytes);
      entry.bytes -= amount;
      drained -= amount;
      this.queuedBytes -= amount;
      if (entry.bytes === 0) this.queuedWrites.shift();
    }
    if (bufferedAmount > this.queuedBytes) {
      this.queuedWrites.push({ bytes: bufferedAmount - this.queuedBytes, atMs: now });
      this.queuedBytes = bufferedAmount;
    }
    const queueStalled = this.queuedWrites.length > 0
      && now - this.queuedWrites[0].atMs > 1000;
    if (queueStalled || bufferedAmount >= this.maxBufferedBytes) {
      return {
        ready: false,
        reason: 'congested',
        queueStalled,
        queueAgeMs: now - this.queuedWrites[0].atMs,
        bufferedAmount,
        maxPacketBytes: this.maxPacketBytes(),
        path: 'websocket',
      };
    }

    return {
      ready: true,
      reason: null,
      bufferedAmount,
      queueAgeMs: this.queuedWrites.length ? now - this.queuedWrites[0].atMs : 0,
      maxPacketBytes: this.maxPacketBytes(),
      path: 'websocket',
    };
  }

  send(packet, { control = false } = {}) {
    const state = this.state();
    if (!state.ready) return { ...state, sent: false };

    const packetBytes = outgoingByteLength(packet);
    // Control shares the physical FIFO with voice. Keep space for the next
    // 20 ms encoded frame instead of allowing a large report to overfill it.
    const byteLimit = control ? this.controlByteLimit() : this.maxBufferedBytes;
    if (packetBytes > 0 && state.bufferedAmount + packetBytes > byteLimit) {
      return {
        ...state,
        ready: false,
        sent: false,
        reason: 'congested',
      };
    }

    try {
      this.socket.send(packet);
      if (packetBytes > 0) {
        this.queuedWrites.push({ bytes: packetBytes, atMs: Number(this.nowMs()) });
        this.queuedBytes += packetBytes;
      }
      return { ...state, sent: true };
    } catch {
      return {
        ready: false,
        sent: false,
        reason: 'disconnected',
        bufferedAmount: state.bufferedAmount,
        maxPacketBytes: this.maxPacketBytes(),
        path: 'websocket',
      };
    }
  }

  controlByteLimit() {
    return Math.max(0, this.maxBufferedBytes - (this.encodedBitrate
      ? Math.ceil(this.encodedBitrate / 8 / 50) + 28 : 0));
  }
}

/**
 * Prefers direct HTTP/3 datagrams when the control plane offers them, while
 * keeping the WebSocket binary path as the compatibility fallback.
 *
 * There is one packet sequence for the capture regardless of which physical
 * path sends it. A packet is never duplicated onto both transports: if an
 * active datagram writer is backpressured the packet is dropped as timeline
 * evidence, and if the writer fails the *next* packet falls back to WebSocket.
 */
export class PreferredAudioTransport extends AudioTransport {
  constructor({
    maxBufferedBytes = 256 * 1024,
    minimumPacketBytes = 1,
    datagramPacketBytesCeiling = DEFAULT_DATAGRAM_PACKET_BYTES_CEILING,
    datagramQueuePackets = DEFAULT_DATAGRAM_QUEUE_PACKETS,
    datagramWriteTimeoutMs = DEFAULT_DATAGRAM_WRITE_TIMEOUT_MS,
    datagramBacklogPackets = DEFAULT_DATAGRAM_BACKLOG_PACKETS,
    datagramBacklogMs = DEFAULT_DATAGRAM_BACKLOG_MS,
    datagramOutgoingMaxAgeMs = DEFAULT_DATAGRAM_OUTGOING_MAX_AGE_MS,
    retransmitBufferPackets = DEFAULT_RETRANSMIT_BUFFER_PACKETS,
    webTransportRetryDelaysMs = DEFAULT_WEBTRANSPORT_RETRY_DELAYS_MS,
    webTransportHandshakeTimeoutMs = 5_000,
    // A retry is no reason to keep a process alive: under Node a pending
    // retry kept a test file from ever exiting (browsers have no unref).
    setTimer = (callback, delayMs) => {
      const timer = globalThis.setTimeout(callback, delayMs);
      timer?.unref?.();
      return timer;
    },
    clearTimer = (handle) => globalThis.clearTimeout(handle),
    holdMediaUntilPreference = false,
    initialPreferenceHoldMs = 1_500,
    WebTransportClass = globalThis.WebTransport,
    nowMs = monotonicNowMs,
  } = {}) {
    super();
    if (!Number.isInteger(minimumPacketBytes) || minimumPacketBytes < 1) {
      throw new RangeError('minimumPacketBytes must be a positive integer');
    }
    if (
      !Number.isInteger(datagramPacketBytesCeiling)
      || datagramPacketBytesCeiling < minimumPacketBytes
    ) {
      throw new RangeError('datagramPacketBytesCeiling must be an integer at least minimumPacketBytes');
    }
    if (!Number.isInteger(datagramQueuePackets) || datagramQueuePackets < 1) {
      throw new RangeError('datagramQueuePackets must be a positive integer');
    }
    if (!Number.isFinite(datagramWriteTimeoutMs) || datagramWriteTimeoutMs <= 0) {
      throw new RangeError('datagramWriteTimeoutMs must be positive');
    }
    if (!Number.isInteger(datagramBacklogPackets) || datagramBacklogPackets < 0) {
      throw new RangeError('datagramBacklogPackets must be a non-negative integer');
    }
    if (!Number.isFinite(datagramBacklogMs) || datagramBacklogMs <= 0) {
      throw new RangeError('datagramBacklogMs must be positive');
    }
    if (!Number.isInteger(retransmitBufferPackets) || retransmitBufferPackets < 0) {
      throw new RangeError('retransmitBufferPackets must be a non-negative integer');
    }
    if (
      !Array.isArray(webTransportRetryDelaysMs)
      || webTransportRetryDelaysMs.some((delay) => !Number.isFinite(delay) || delay <= 0)
    ) {
      throw new RangeError('webTransportRetryDelaysMs must be positive delays');
    }
    if (typeof holdMediaUntilPreference !== 'boolean') {
      throw new TypeError('holdMediaUntilPreference must be boolean');
    }
    if (!Number.isFinite(webTransportHandshakeTimeoutMs) || webTransportHandshakeTimeoutMs <= 0) {
      throw new RangeError('webTransportHandshakeTimeoutMs must be positive');
    }
    if (!Number.isFinite(initialPreferenceHoldMs) || initialPreferenceHoldMs <= 0) {
      throw new RangeError('initialPreferenceHoldMs must be positive');
    }
    if (typeof nowMs !== 'function') {
      throw new TypeError('nowMs must be a function');
    }
    this.fallback = new WebSocketAudioTransport({ maxBufferedBytes, nowMs });
    this.minimumPacketBytes = minimumPacketBytes;
    this.datagramPacketBytesCeiling = datagramPacketBytesCeiling;
    this.datagramQueuePackets = datagramQueuePackets;
    this.datagramWriteTimeoutMs = datagramWriteTimeoutMs;
    this.datagramBacklogPackets = datagramBacklogPackets;
    this.datagramBacklogMs = datagramBacklogMs;
    this.datagramOutgoingMaxAgeMs = datagramOutgoingMaxAgeMs;
    /** What the browser reports for outgoingMaxAge after it was set, or null. */
    this.webTransportOutgoingMaxAgeMs = null;
    /** @type {{ bytes: Uint8Array, enqueuedAt: number, retransmit?: boolean, release?: () => void }[]} */
    this.datagramBacklog = [];
    this.retransmitBufferPackets = retransmitBufferPackets;
    /** Sent packets of `retransmitGeneration`, by sequence, oldest first. */
    this.retransmitBuffer = new Map();
    this.retransmitGeneration = null;
    /**
     * Highest request attempt answered per sequence. An answer counts from the
     * moment its repeat is handed to a live path; a repeat that expires in the
     * backlog or whose write fails withdraws it, so the next copy of the
     * request (the other path, or Relay's retry) is answered again.
     */
    this.retransmitAnswered = new Map();
    this.webTransportRetryDelaysMs = [...webTransportRetryDelaysMs];
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    /** The offer a demotion or a released quarantine may retry, while it still applies. */
    this.retryableOffer = null;
    this.webTransportRetryAttempt = 0;
    this.webTransportRetryTimer = null;
    this.webTransportHandshakeTimeoutMs = webTransportHandshakeTimeoutMs;
    this.pendingWebTransport = null;
    /**
     * Why the latest WebTransport attempt did not become the media path, or
     * null while none has failed: `connect:<error>` (ready rejected),
     * `setup:<error>` (failed after ready), or `packet-budget:<bytes>`. On
     * 2026-10-09 an iPhone repeatedly opened a session Relay saw and then fell
     * back to WebSocket, and nothing said which step failed.
     */
    this.lastWebTransportFailure = null;
    this.holdMediaUntilPreference = holdMediaUntilPreference;
    this.initialPreferenceHoldMs = initialPreferenceHoldMs;
    // Phone publisher capture starts before Relay's registered/media offer can
    // return. In opt-in mode, preserve the sample timeline but do not let that
    // negotiation window leak PCM onto WebSocket before the first path choice.
    // The hold is bounded so a stalled WebTransport handshake cannot suppress
    // microphone media beyond the server's startup deadline.
    this.initialPreferenceResolved = !holdMediaUntilPreference;
    this.initialPreferenceHoldStartedAt = null;
    this.nowMs = nowMs;
    this.outstandingDatagramWrites = 0;
    this.pendingDatagramWrites = new Map();
    this.nextDatagramWriteId = 1;
    this.WebTransportClass = WebTransportClass;
    this.webTransport = null;
    this.datagramWriter = null;
    this.preferredUrl = null;
    this.lastWebTransportMaxPacketBytes = Number.POSITIVE_INFINITY;
    this.preferenceGeneration = 0;
    this.mediaPathRecovery = new MicMediaPathRecovery();
    this.publisherSocketEpoch = 0;
    this.publisherSocketListener = null;
    this.pendingPublisherHealth = [];
    this.latestCaptureHealth = null;
    this.sourceEligibilityEpoch = 0;
    this.lastMediaRecoveryDecision = null;
    this.resetStats();
  }

  resetStats() {
    this.telemetry = {
      webTransportAttempts: 0,
      webTransportConnections: 0,
      webTransportDemotions: 0,
      webTransportPacketsSubmitted: 0,
      webTransportCongestedRejects: 0,
      webTransportPacketTooLargeRejects: 0,
      webTransportSendFailures: 0,
      webTransportBacklogQueued: 0,
      webTransportBacklogExpired: 0,
      webTransportRetries: 0,
      retransmittedPackets: 0,
      retransmitCacheMisses: 0,
      retransmitSendRejects: 0,
      retransmitDatagramRequests: 0,
      webSocketPacketsSent: 0,
      webSocketCongestedRejects: 0,
      webSocketDisconnectedRejects: 0,
      webSocketSendFailures: 0,
      webSocketControlMessagesSent: 0,
      webSocketControlCongestedRejects: 0,
      webSocketControlDisconnectedRejects: 0,
      webSocketControlSendFailures: 0,
    };
    this.minWebTransportMaxPacketBytes = null;
    this.maxWebTransportMaxPacketBytes = null;
    this.mediaPathRecovery?.reset();
    this.pendingPublisherHealth = [];
    this.latestCaptureHealth = null;
    this.lastMediaRecoveryDecision = null;
    this.recoverySequence = 0;
    this.lastRecoveryAction = null;
    this.ackRoundTripMs = null;
    this.lastControlAckAt = null;
    this.controlWaitingSince = null;
    this.lastAudioBacklogMs = null;
    this.lastAudioBacklogAt = null;
    this.lastMixerEvidence = null;
    this.recoveryEvents = [];
    this.unmatchedHealthAcks = 0;
    this.legacyAckAmbiguous = false;
  }

  resolveInitialPreference() {
    this.initialPreferenceResolved = true;
    this.initialPreferenceHoldStartedAt = null;
  }

  noteSourceIneligibleBoundary() {
    // Health ACKs are request-ordered but may arrive after a visibility edge.
    // Advance a local epoch so any snapshot sent before this source boundary is
    // consumed from the FIFO without being allowed to re-open diagnosis.
    this.sourceEligibilityEpoch += 1;
    this.controlWaitingSince = null;
    this.lastControlAckAt = null;
    this.ackRoundTripMs = null;
    this.lastAudioBacklogAt = null;
    this.lastMixerEvidence = null;
    this.mediaPathRecovery.noteSourceIneligibleBoundary();
  }

  resetOutstandingDatagramWrites() {
    this.pendingDatagramWrites.clear();
    this.outstandingDatagramWrites = 0;
  }

  /**
   * Datagrams that never reached the retired writer were never sent, so moving
   * them to the socket is not duplication. Still-fresh ones keep their place in
   * the capture order; stale ones become the same hole congestion would leave.
   */
  takeDatagramBacklog() {
    const backlog = this.datagramBacklog;
    this.datagramBacklog = [];
    return backlog;
  }

  expireDatagramBacklog(nowMs = Number(this.nowMs())) {
    // Scan the whole queue: a repeat is placed at the front with its own
    // enqueue time, so the head is not always the oldest entry.
    if (this.datagramBacklog.length === 0) return;
    const fresh = [];
    for (const entry of this.datagramBacklog) {
      if (nowMs - entry.enqueuedAt <= this.datagramBacklogMs) {
        fresh.push(entry);
        continue;
      }
      // A repeat is not a capture packet: its loss is not congestion evidence.
      // It was never sent, so a later request for it must be answered again.
      if (entry.retransmit) {
        entry.release?.();
        continue;
      }
      this.telemetry.webTransportBacklogExpired += 1;
      this.telemetry.webTransportCongestedRejects += 1;
    }
    if (fresh.length !== this.datagramBacklog.length) this.datagramBacklog = fresh;
  }

  flushDatagramBacklogToFallback(backlog) {
    const nowMs = Number(this.nowMs());
    for (const entry of backlog) {
      if (nowMs - entry.enqueuedAt > this.datagramBacklogMs) {
        if (entry.retransmit) {
          entry.release?.();
          continue;
        }
        this.telemetry.webTransportBacklogExpired += 1;
        this.telemetry.webTransportCongestedRejects += 1;
        continue;
      }
      const result = this.fallback.send(entry.bytes);
      if (!entry.retransmit) this.recordFallbackResult(result);
      else if (!result.sent) entry.release?.();
    }
  }

  /** Repeats in a backlog that is being thrown away were never sent. */
  releaseDiscardedBacklog(backlog) {
    for (const entry of backlog) {
      if (entry.retransmit) entry.release?.();
    }
  }

  pumpDatagramBacklog() {
    if (!this.datagramWriter) return;
    this.expireDatagramBacklog();
    while (
      this.datagramWriter
      && this.datagramBacklog.length > 0
      && this.outstandingDatagramWrites < this.datagramQueuePackets
    ) {
      const entry = this.datagramBacklog.shift();
      if (
        !this.writeDatagram(entry.bytes, { original: !entry.retransmit, onFailure: entry.release })
        && entry.retransmit
      ) entry.release?.();
    }
  }

  oldestOutstandingDatagramWriteAgeMs() {
    if (this.pendingDatagramWrites.size === 0) return null;
    let oldestStartedAt = Number.POSITIVE_INFINITY;
    for (const startedAt of this.pendingDatagramWrites.values()) {
      oldestStartedAt = Math.min(oldestStartedAt, startedAt);
    }
    if (!Number.isFinite(oldestStartedAt)) return null;
    return Math.max(0, Number(this.nowMs()) - oldestStartedAt);
  }

  demoteStalledWebTransport() {
    if (!this.datagramWriter) return false;
    const oldestAgeMs = this.oldestOutstandingDatagramWriteAgeMs();
    if (oldestAgeMs === null || oldestAgeMs < this.datagramWriteTimeoutMs) return false;
    this.demoteWebTransport();
    return true;
  }

  observeWebTransportPacketBudget(value) {
    if (!Number.isInteger(value) || value <= 0) return;
    this.minWebTransportMaxPacketBytes = this.minWebTransportMaxPacketBytes === null
      ? value
      : Math.min(this.minWebTransportMaxPacketBytes, value);
    this.maxWebTransportMaxPacketBytes = this.maxWebTransportMaxPacketBytes === null
      ? value
      : Math.max(this.maxWebTransportMaxPacketBytes, value);
  }

  recordFallbackResult(result) {
    if (result.sent) {
      this.telemetry.webSocketPacketsSent += 1;
      return;
    }
    if (result.reason === 'congested') this.telemetry.webSocketCongestedRejects += 1;
    else if (result.reason === 'disconnected') this.telemetry.webSocketDisconnectedRejects += 1;
    else this.telemetry.webSocketSendFailures += 1;
  }

  recordControlFallbackResult(result) {
    if (result.sent) {
      this.telemetry.webSocketControlMessagesSent += 1;
      return;
    }
    if (result.reason === 'congested') this.telemetry.webSocketControlCongestedRejects += 1;
    else if (result.reason === 'disconnected') this.telemetry.webSocketControlDisconnectedRejects += 1;
    else this.telemetry.webSocketControlSendFailures += 1;
  }

  stats() {
    const path = this.datagramWriter ? 'webtransport' : 'websocket';
    const maxPacketBytes = this.datagramWriter
      ? this.currentWebTransportMaxPacketBytes()
      : null;
    return {
      path,
      maxPacketBytes: Number.isFinite(maxPacketBytes) ? maxPacketBytes : null,
      // The browser-reported min/max stay raw so a clamped run still shows what
      // the path claimed, next to the ceiling that was actually packetized to.
      minWebTransportMaxPacketBytes: this.minWebTransportMaxPacketBytes,
      maxWebTransportMaxPacketBytes: this.maxWebTransportMaxPacketBytes,
      datagramPacketBytesCeiling: this.datagramPacketBytesCeiling,
      datagramQueuePackets: this.datagramQueuePackets,
      webTransportLastFailure: this.lastWebTransportFailure,
      datagramOutgoingMaxAgeMs: this.webTransportOutgoingMaxAgeMs,
      datagramBacklogPackets: this.datagramBacklogPackets,
      datagramBacklogMs: this.datagramBacklogMs,
      retransmitBufferPackets: this.retransmitBufferPackets,
      // ProductStatus may surface the terminal bounded-recovery verdict while
      // keeping server flow freshness as the room Mic state authority.
      mediaRecoveryDegraded: this.mediaPathRecovery.status().degraded,
      recovery: {
        sequence: this.recoverySequence,
        events: this.recoveryEvents.map(({ atMs, ...event }) => ({ ...event,
          ageMs: Math.max(0, Number(this.nowMs()) - atMs) })),
        action: this.lastRecoveryAction?.action ?? null,
        reason: this.lastRecoveryAction?.reason ?? null,
        phase: this.mediaPathRecovery.status().phase,
        webTransportDemotionUsed: this.mediaPathRecovery.status().webTransportDemotionUsed,
        webSocketReplacementUsed: this.mediaPathRecovery.status().webSocketReplacementUsed,
        ackRoundTripMs: this.ackRoundTripMs,
        controlSilenceMs: this.controlWaitingSince === null ? null
          : Math.max(0, Number(this.nowMs()) - (this.lastControlAckAt ?? this.controlWaitingSince)),
        audioBacklogMs: this.lastAudioBacklogAt !== null
          && Number(this.nowMs()) - this.lastAudioBacklogAt < 1500 ? this.lastAudioBacklogMs : null,
        queueAgeMs: this.fallback.state().queueAgeMs ?? null,
        mixPlayable: this.lastMixerEvidence && Number(this.nowMs()) - this.lastMixerEvidence.atMs < 1500
          ? this.lastMixerEvidence.playable : null,
        mixHeadroomMs: this.lastMixerEvidence && Number(this.nowMs()) - this.lastMixerEvidence.atMs < 1500
          ? this.lastMixerEvidence.headroomMs : null,
        pendingHealth: this.pendingPublisherHealth.length,
        unmatchedHealthAcks: this.unmatchedHealthAcks,
      },
      datagramWriteTimeoutMs: this.datagramWriteTimeoutMs,
      ...this.telemetry,
    };
  }

  detachPublisherSocketListener() {
    const listener = this.publisherSocketListener;
    this.publisherSocketListener = null;
    if (!listener) return;
    try {
      listener.socket.removeEventListener?.('message', listener.handler);
    } catch {}
  }

  bind(socket, options) {
    this.detachPublisherSocketListener();
    this.pendingPublisherHealth = [];
    this.controlWaitingSince = null;
    this.lastControlAckAt = null;
    this.ackRoundTripMs = null;
    this.lastAudioBacklogAt = null;
    this.lastMixerEvidence = null;
    this.legacyAckAmbiguous = false;
    this.fallback.bind(socket, options);
    if (
      this.holdMediaUntilPreference
      && !this.initialPreferenceResolved
      && this.initialPreferenceHoldStartedAt === null
    ) {
      this.initialPreferenceHoldStartedAt = Number(this.nowMs());
    }
    const epoch = ++this.publisherSocketEpoch;
    if (typeof socket?.addEventListener === 'function') {
      const handler = (event) => this.observePublisherSocketMessage(socket, epoch, event);
      socket.addEventListener('message', handler);
      this.publisherSocketListener = { socket, handler };
    }
  }

  unbind(socket) {
    if (this.publisherSocketListener?.socket === socket) {
      this.detachPublisherSocketListener();
      this.pendingPublisherHealth = [];
    }
    this.fallback.unbind(socket);
  }

  observePublisherSocketMessage(socket, epoch, event) {
    if (
      socket?.readyState !== WEB_SOCKET_OPEN
      || epoch !== this.publisherSocketEpoch
      || this.fallback.socket !== socket
      || typeof event?.data !== 'string'
    ) return;
    // Cheap prefilter: only the two media-control messages are parsed here.
    if (
      !event.data.includes('"audio-retransmit-request"')
      && (
        this.pendingPublisherHealth.length < 1
        || !event.data.includes('"audio-uplink-health-ack"')
      )
    ) return;

    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message?.type === 'audio-retransmit-request' && message?.version === 1) {
      this.answerRetransmitRequest(message);
      return;
    }
    if (this.pendingPublisherHealth.length < 1) return;
    if (message?.type !== 'audio-uplink-health-ack' || message?.version !== 1) return;

    if (message.healthRequestId === undefined && this.legacyAckAmbiguous) {
      this.unmatchedHealthAcks += 1;
      return;
    }
    const requestId = message.healthRequestId === undefined ? null
      : nonNegativeSafeInteger(message.healthRequestId);
    const match = message.healthRequestId === undefined ? 0
      : requestId === null ? -1
      : this.pendingPublisherHealth.findIndex(h => h.healthRequestId === requestId);
    if (match < 0) { this.unmatchedHealthAcks += 1; return; }
    const publisherHealth = this.pendingPublisherHealth[match];
    const ackGeneration = nonNegativeSafeInteger(message.captureGeneration);
    const acceptedFrameSerial = nonNegativeSafeInteger(message.pcm?.acceptedFrameSerial);
    const receivedPacketSerial = nonNegativeSafeInteger(message.pcm?.receivedPacketSerial);
    const receivedSampleSerial = nonNegativeSafeInteger(message.pcm?.receivedSampleSerial);
    if (
      ackGeneration === null
      || ackGeneration > 0xffff_ffff
      || acceptedFrameSerial === null
      || ackGeneration !== publisherHealth.captureGeneration
      || publisherHealth.socketEpoch !== epoch
    ) return;
    this.pendingPublisherHealth.splice(0, match + 1);
    this.ackRoundTripMs = Math.max(0, Number(this.nowMs()) - publisherHealth.sentAtMs);
    if (this.ackRoundTripMs < 6000) {
      this.lastControlAckAt = Number(this.nowMs());
      this.controlWaitingSince = this.pendingPublisherHealth.length
        ? this.pendingPublisherHealth[0].sentAtMs : null;
    }
    // Retiring an old request is bookkeeping, not recent control progress.
    // Keep the original deadline even if this was the final queued old ACK.

    if (publisherHealth.sourceEligibilityEpoch !== this.sourceEligibilityEpoch) {
      // This ACK describes a health snapshot captured before a synchronous
      // source-suspension boundary (for example visibilitychange:hidden).
      // It is still valid control traffic, but it cannot consume the new
      // media-diagnosis baseline.
      return;
    }

    const serverMediaPath = message.pcm?.mediaPath === 'webtransport'
      || message.pcm?.mediaPath === 'websocket'
      ? message.pcm.mediaPath
      : null;
    const newestHealth = this.latestCaptureHealth;
    const endSample = nonNegativeSafeInteger(message.pcm?.receivedEndSample);
    const sampleRate = Number(message.pcm?.sampleRate);
    const audioBacklogMs = Number(this.nowMs()) - publisherHealth.sentAtMs < 1500
      && newestHealth?.captureGeneration === ackGeneration
      && Number(this.nowMs()) - newestHealth.atMs < 1500
      && endSample !== null && Number.isFinite(sampleRate) && sampleRate > 0
      ? Math.max(0, (newestHealth.capturedSamples - endSample) * 1000 / sampleRate)
      : null;
    const mix = message.pcm?.mix;
    this.lastMixerEvidence = this.ackRoundTripMs < 1500
      && typeof mix?.playable === 'boolean' && Number.isFinite(mix?.headroomMs)
      ? { playable: mix.playable, headroomMs: mix.headroomMs, atMs: Number(this.nowMs()) } : null;
    this.lastAudioBacklogMs = audioBacklogMs;
    this.lastAudioBacklogAt = Number(this.nowMs());
    const decision = this.mediaPathRecovery.observe({
      // Old ACKs still describe delivery history, but cannot certify recovery
      // now. A current negative Mixer result also rules out recovery.
      recoveryAllowed: this.ackRoundTripMs < 1500 && mix?.playable !== false,
      audioBacklogMs,
      captureGeneration: ackGeneration,
      capturedSamples: publisherHealth.capturedSamples,
      serverAcceptedFrameSerial: acceptedFrameSerial,
      senderSubmittedPackets: publisherHealth.senderSubmittedPackets,
      senderFailedPackets: publisherHealth.senderFailedPackets,
      serverReceivedPacketSerial: receivedPacketSerial,
      serverReceivedSampleSerial: receivedSampleSerial,
      localCaptureBacklogDroppedSamples: publisherHealth.captureBacklogDroppedSamples,
      serverMediaPath,
      path: publisherHealth.path,
      socketEpoch: epoch,
      eligible: publisherHealth.eligible && newestHealth?.eligible !== false,
    });
    this.recordRecoveryDecision(decision);

    if (decision.action === 'demote-webtransport') {
      this.demoteWebTransport();
      return;
    }
    if (decision.action === 'retry-webtransport') {
      this.retryQuarantinedWebTransport();
      return;
    }
    if (decision.action !== 'replace-websocket') return;

    // Fence every late ACK from the retiring physical socket immediately. The
    // existing app close/reconnect lifecycle owns the actual same-generation
    // registration that follows; media recovery only requests that one bounded
    // replacement and never touches the capture graph.
    this.publisherSocketEpoch += 1;
    try {
      socket.close(4001, 'server PCM stalled');
    } catch {
      try { socket.close(); } catch {}
    }
  }

  sendControlJson(payload) {
    if (payload?.type === 'audio-uplink-health' && payload?.version === 1) {
      const previousHealth = this.latestCaptureHealth;
      if (previousHealth?.captureGeneration === payload.captureGeneration
        && (payload.capturedSamples <= previousHealth.capturedSamples
          || Number(this.nowMs()) - previousHealth.atMs >= 1500)) {
        this.controlWaitingSince = null;
        this.lastControlAckAt = null;
      }
      this.latestCaptureHealth = {
        advancing: previousHealth?.captureGeneration === payload.captureGeneration
          && payload.capturedSamples > previousHealth.capturedSamples,
        captureGeneration: payload.captureGeneration, capturedSamples: payload.capturedSamples,
        atMs: Number(this.nowMs()), eligible: globalThis.document?.visibilityState !== 'hidden'
          && payload.inputMuted !== true && payload.inputGapActive !== true
          && payload.captureDispatch?.backlogActive !== true,
      };
    }
    if (this.latestCaptureHealth?.eligible === false) {
      this.controlWaitingSince = null;
      this.lastControlAckAt = null;
    }
    let wire = JSON.stringify(payload);
    if (this.fallback.encodedBitrate && payload?.type === 'audio-uplink-health' && payload?.version === 1) {
      let snapshot = payload;
      wire = encodeAudioUplinkHealth(payload);
      // Event history is optional evidence. Keep the newest entries that fit;
      // never omit the current recovery state or change the original snapshot
      // used locally to correlate the server's ACK.
      let events = payload.transport?.recovery?.events;
      while (outgoingByteLength(wire) > this.fallback.controlByteLimit() && events?.length) {
        events = events.slice(1);
        snapshot = { ...payload, transport: { ...payload.transport,
          recovery: { ...payload.transport.recovery, events } } };
        wire = encodeAudioUplinkHealth(snapshot);
      }
      if (outgoingByteLength(wire) > this.fallback.controlByteLimit()) {
        // Long UTF-8 device names are display-only. Keep all timing, drop,
        // input-state and recovery facts sendable at the lowest trial bitrate.
        snapshot = { ...snapshot, capture: snapshot.capture ? {
          ...snapshot.capture, inputLabel: undefined, device: undefined,
        } : snapshot.capture, transport: { ...snapshot.transport, webTransportLastFailure: undefined } };
        wire = encodeAudioUplinkHealth(snapshot);
      }
    }
    const result = this.fallback.send(wire, { control: true });
    this.recordControlFallbackResult(result);
    if (result.sent && payload?.type === 'audio-uplink-health' && payload?.version === 1) {
      const captureGeneration = nonNegativeSafeInteger(payload.captureGeneration);
      const capturedSamples = nonNegativeSafeInteger(payload.capturedSamples);
      const captureBacklogDroppedSamples = nonNegativeSafeInteger(
        payload.droppedSamples?.captureBacklog,
      );
      // Coverage starts at the browser transport decision boundary. A media
      // packet rejected by the bounded realtime queue is a final timeline hole,
      // not an in-flight packet: app.js never replays congestion rejects.
      // Control-message congestion has separate counters and is not included.
      const submittedPacketTotal = this.telemetry.webSocketPacketsSent
        + this.telemetry.webTransportPacketsSubmitted
        + this.telemetry.webSocketCongestedRejects
        + this.telemetry.webTransportCongestedRejects;
      const quantitativeReady = Number.isSafeInteger(submittedPacketTotal)
        && submittedPacketTotal >= MEDIA_PATH_PACKET_COVERAGE_MIN_TOTAL;
      const senderSubmittedPackets = quantitativeReady ? submittedPacketTotal : null;
      const senderFailedPackets = quantitativeReady ? this.telemetry.webTransportSendFailures : null;
      const payloadPath = payload.transport?.path;
      const path = payloadPath === 'webtransport' || payloadPath === 'websocket'
        ? payloadPath
        : this.datagramWriter ? 'webtransport' : 'websocket';
      if (
        captureGeneration !== null
        && captureGeneration <= 0xffff_ffff
        && capturedSamples !== null
      ) {
        if (this.controlWaitingSince === null && this.latestCaptureHealth?.eligible) {
          this.controlWaitingSince = Number(this.nowMs());
          this.lastControlAckAt = null;
        }
        this.pendingPublisherHealth.push({
          captureGeneration,
          healthRequestId: nonNegativeSafeInteger(payload.healthRequestId),
          sentAtMs: Number(this.nowMs()),
          capturedSamples,
          captureBacklogDroppedSamples,
          senderSubmittedPackets,
          senderFailedPackets,
          path,
          socketEpoch: this.publisherSocketEpoch,
          sourceEligibilityEpoch: this.sourceEligibilityEpoch,
          // Local source/capture failures are not media-path evidence. A muted
          // MediaStreamTrack or a sustained worklet input gap can keep sample
          // time advancing with zero PCM, just as capture-dispatch backlog
          // advances the source cursor while intentionally dropping stale
          // chunks. Rebaseline WT/WS recovery across these boundaries instead
          // of spending bounded transport actions on a known non-live source.
          eligible: globalThis.document?.visibilityState !== 'hidden'
            && payload.inputMuted !== true
            && payload.inputGapActive !== true
            && payload.captureDispatch?.backlogActive !== true,
        });
        if (this.pendingPublisherHealth.length > 64) {
          this.pendingPublisherHealth.shift();
          this.legacyAckAmbiguous = true;
        }
      }
    }
    return result;
  }

  recordRecoveryDecision(decision) {
    this.lastMediaRecoveryDecision = decision;
    if (decision.action !== 'none' && (decision.action !== this.lastRecoveryAction?.action
      || decision.reason !== this.lastRecoveryAction?.reason)) {
      this.recoverySequence += 1;
      this.lastRecoveryAction = { action: decision.action, reason: decision.reason };
      this.recoveryEvents.push({ atMs: Number(this.nowMs()), sequence: this.recoverySequence,
        action: decision.action, reason: decision.reason });
      if (this.recoveryEvents.length > 8) this.recoveryEvents.shift();
    }
  }

  checkControlProgress() {
    const now = Number(this.nowMs());
    const local = this.latestCaptureHealth;
    if (!local?.eligible || !local.advancing || now - local.atMs >= 1500
      || globalThis.document?.visibilityState === 'hidden'
      || this.controlWaitingSince === null
      || now - (this.lastControlAckAt ?? this.controlWaitingSince) < 6000
      || this.fallback.socket?.readyState !== WEB_SOCKET_OPEN) return false;
    // Control silence does not prove upstream audio lateness. Recover only
    // the control socket, with the same one-replacement capture budget.
    this.mediaPathRecovery.beginGeneration(local.captureGeneration);
    const decision = this.mediaPathRecovery.recoverLatePath('websocket');
    decision.reason = decision.action === 'replace-websocket'
      ? 'control-ack-timeout' : 'control-ack-timeout-after-bounded-recovery';
    this.recordRecoveryDecision(decision);
    if (decision.action === 'replace-websocket') {
      this.publisherSocketEpoch += 1;
      try { this.fallback.socket.close(4001, 'health ack timeout'); } catch {}
    }
    return decision.action === 'replace-websocket';
  }

  /**
   * The datagram budget this transport will actually packetize to.
   *
   * `maxDatagramSize` is what the browser is willing to accept from the page,
   * not what the QUIC path can carry: Chrome reports 65535 on a path whose
   * packets are ~1200 bytes. Believing it means a 20 ms PCM chunk goes out as
   * one ~1944-byte datagram, `writer.write()` rejects asynchronously, and the
   * generic write-failure handler demotes to WebSocket for the rest of the
   * capture. The rejection never reaches the `packet-too-large` path that
   * would have re-split it, because the synchronous size guard compared
   * against 65535 and let it through.
   *
   * So cap the budget at something a path MTU can hold. The raw browser value
   * is still recorded for diagnostics; only what we packetize to is clamped.
   */
  currentWebTransportMaxPacketBytes() {
    const live = Number(this.webTransport?.datagrams?.maxDatagramSize);
    if (Number.isInteger(live) && live > 0) {
      this.lastWebTransportMaxPacketBytes = live;
      this.observeWebTransportPacketBudget(live);
      return Math.min(live, this.datagramPacketBytesCeiling);
    }
    return Math.min(this.lastWebTransportMaxPacketBytes, this.datagramPacketBytesCeiling);
  }

  maxPacketBytes() {
    if (this.demoteStalledWebTransport()) return this.fallback.maxPacketBytes();
    if (!this.datagramWriter) return this.fallback.maxPacketBytes();
    const maxPacketBytes = this.currentWebTransportMaxPacketBytes();
    if (maxPacketBytes < this.minimumPacketBytes) {
      this.demoteWebTransport();
      return this.fallback.maxPacketBytes();
    }
    return maxPacketBytes;
  }

  state() {
    if (this.demoteStalledWebTransport()) return this.fallback.state();
    if (this.datagramWriter) {
      const maxPacketBytes = this.maxPacketBytes();
      if (!this.datagramWriter) return this.fallback.state();
      this.expireDatagramBacklog();
      const ready = this.outstandingDatagramWrites < this.datagramQueuePackets
        || this.datagramBacklog.length < this.datagramBacklogPackets;
      return {
        ready,
        reason: ready ? null : 'congested',
        bufferedAmount: 0,
        maxPacketBytes,
        path: 'webtransport',
      };
    }
    return this.fallback.state();
  }

  async prefer(offer, { retry = false } = {}) {
    if (!retry) {
      // A fresh offer from Relay restarts the retry schedule for that offer.
      this.cancelWebTransportRetry();
      this.webTransportRetryAttempt = 0;
      this.retryableOffer = offer?.preferred === 'webtransport' && offer.url ? offer : null;
    }
    if (this.mediaPathRecovery.quarantineWebTransport()) {
      // Keep the offer: it is the one tried when the quarantine is released.
      this.closeWebTransport();
      this.resolveInitialPreference();
      return false;
    }
    if (!offer || offer.preferred !== 'webtransport' || !offer.url) {
      this.closeWebTransport();
      this.resolveInitialPreference();
      return false;
    }
    if (!this.WebTransportClass) {
      this.closeWebTransport();
      this.resolveInitialPreference();
      return false;
    }
    // A control WebSocket reconnect for the same capture re-advertises the
    // same media ticket. Keeping that live session must also keep its write
    // generation: bumping the generation before this early return would orphan
    // in-flight writes from the very writer/transport we are retaining.
    if (
      this.datagramWriter
      && this.webTransport
      && this.preferredUrl === offer.url
    ) {
      this.resolveInitialPreference();
      return true;
    }

    const generation = ++this.preferenceGeneration;
    this.closeWebTransport(false);
    this.telemetry.webTransportAttempts += 1;

    const hashes = Array.isArray(offer.serverCertificateHashes)
      ? offer.serverCertificateHashes
        .filter((hash) => hash?.algorithm === 'sha-256' && typeof hash.valueBase64 === 'string')
        .map((hash) => ({ algorithm: 'sha-256', value: base64Bytes(hash.valueBase64) }))
      : [];
    const options = {
      requireUnreliable: true,
      congestionControl: 'low-latency',
      ...(hashes.length > 0 ? { serverCertificateHashes: hashes } : {}),
    };

    let transport;
    let candidate;
    let stage = 'connect';
    try {
      transport = new this.WebTransportClass(offer.url, options);
      // A cancelled handshake can reject `closed` before a writer is installed.
      // The active-path demotion handler is attached only after setup succeeds.
      Promise.resolve(transport.closed).catch(() => {});
      // Keep the candidate cancellable before it has a writer. Closing the Mic
      // or replacing an offer must also close sessions still in the handshake.
      let cancel;
      const cancelled = new Promise((resolve) => { cancel = () => resolve(false); });
      candidate = { transport, cancel, timer: null };
      this.pendingWebTransport = candidate;
      const deadline = new Promise((_, reject) => {
        candidate.timer = this.setTimer(() => {
          const error = new Error('WebTransport handshake timed out');
          error.name = 'TimeoutError';
          reject(error);
        }, this.webTransportHandshakeTimeoutMs);
      });
      const ready = await Promise.race([
        transport.ready, cancelled, deadline,
      ]);
      if (ready === false || generation !== this.preferenceGeneration) return false;
      this.clearTimer(candidate.timer);
      candidate.timer = null;
      if (this.pendingWebTransport === candidate) this.pendingWebTransport = null;
      stage = 'setup';

      const maxPacketBytes = Number(transport.datagrams?.maxDatagramSize);
      if (!Number.isInteger(maxPacketBytes) || maxPacketBytes < this.minimumPacketBytes) {
        try { transport.close(); } catch {}
        this.lastWebTransportFailure = `packet-budget:${Number.isFinite(maxPacketBytes) ? maxPacketBytes : 'unknown'}`;
        if (generation === this.preferenceGeneration) {
          this.resolveInitialPreference();
          if (!retry) this.scheduleWebTransportRetry();
        }
        return false;
      }

      // One 20 ms chunk is packetized to several datagrams and written in one
      // synchronous pass. The default outgoing high-water mark is 1, so the
      // first write takes the only slot and every later datagram of the same
      // chunk sees desiredSize 0 and is dropped as congested - exactly half the
      // capture at two datagrams per chunk, with nothing actually congested.
      //
      // Queue depth is latency for realtime audio, so keep it just past one
      // chunk's burst rather than generous: still shallow enough that a truly
      // backpressured path drops promptly instead of buffering stale voice.
      // Best effort only, and deliberately not depended on. outgoingHighWaterMark
      // sizes the user agent's own datagram buffer; the writable stream's
      // queuing strategy stays at one, so writer.desiredSize reports whether a
      // write is in flight rather than whether the path is congested. Raising
      // this was accepted by the browser and changed nothing, which is why
      // backpressure is now counted here instead of read from the stream.
      try {
        transport.datagrams.outgoingHighWaterMark = this.datagramQueuePackets;
      } catch {}
      // Only where the browser defines it: assigning an unknown property to
      // the datagrams object would just store it and read back as though it
      // were honoured.
      // Nothing here may fail the path: whatever the browser does with this
      // setting, an exception from it must leave WebTransport up.
      this.webTransportOutgoingMaxAgeMs = null;
      try {
        if (transport.datagrams && 'outgoingMaxAge' in transport.datagrams) {
          transport.datagrams.outgoingMaxAge = this.datagramOutgoingMaxAgeMs;
          const reportedMaxAge = Number(transport.datagrams.outgoingMaxAge);
          if (Number.isFinite(reportedMaxAge) && reportedMaxAge > 0) {
            this.webTransportOutgoingMaxAgeMs = reportedMaxAge;
          }
        }
      } catch {}

      const writable = transport.datagrams.writable ?? transport.datagrams.createWritable();
      const writer = writable.getWriter();
      this.webTransport = transport;
      this.datagramWriter = writer;
      this.resetOutstandingDatagramWrites();
      this.preferredUrl = offer.url;
      this.lastWebTransportMaxPacketBytes = maxPacketBytes;
      this.observeWebTransportPacketBudget(maxPacketBytes);
      this.telemetry.webTransportConnections += 1;
      this.resolveInitialPreference();
      void this.readInboundDatagrams(transport);
      Promise.resolve(transport.closed).then(
        () => this.demoteWebTransport(transport),
        () => this.demoteWebTransport(transport),
      );
      return true;
    } catch (error) {
      if (generation === this.preferenceGeneration) {
        this.lastWebTransportFailure = `${stage}:${webTransportErrorName(error)}`;
      }
      // A candidate can become a live HTTP/3 session before its datagram writer
      // is installed. If setup fails after `ready`, it is not `this.webTransport`
      // yet, so demoting the active slot alone would leave that candidate alive
      // on the server while the browser has already fallen back to WebSocket.
      if (transport && transport !== this.webTransport) {
        try { transport.close(); } catch {}
      }
      if (generation === this.preferenceGeneration) {
        this.demoteWebTransport();
        this.resolveInitialPreference();
        // Demotion schedules a retry only for a path that was carrying audio.
        // A first attempt that never got there was not retried at all, and the
        // capture stayed on WebSocket until the control socket re-registered.
        if (!retry) this.scheduleWebTransportRetry();
      }
      return false;
    } finally {
      if (candidate?.timer !== null && candidate?.timer !== undefined) {
        this.clearTimer(candidate.timer);
      }
      if (this.pendingWebTransport === candidate) this.pendingWebTransport = null;
    }
  }

  demoteWebTransport(transport = this.webTransport) {
    if (transport && this.webTransport && transport !== this.webTransport) return;
    const writer = this.datagramWriter;
    const demoted = this.webTransport;
    const wasActive = Boolean(this.webTransport || this.datagramWriter);
    this.webTransport = null;
    this.datagramWriter = null;
    this.preferredUrl = null;
    this.lastWebTransportMaxPacketBytes = Number.POSITIVE_INFINITY;
    this.resetOutstandingDatagramWrites();
    if (wasActive) this.telemetry.webTransportDemotions += 1;
    if (writer) {
      try { writer.releaseLock(); } catch {}
    }
    this.flushDatagramBacklogToFallback(this.takeDatagramBacklog());
    if (wasActive) this.scheduleWebTransportRetry();
    // Releasing the writer stops this page sending datagrams, but it leaves the
    // session open, and the server reads liveness from the session rather than
    // from traffic. Without this close, micMediaPath() keeps answering
    // 'webtransport' for a capture whose PCM has entirely moved to the socket.
    if (demoted) {
      try { demoted.close(); } catch {}
    }
  }

  retryQuarantinedWebTransport() {
    const offer = this.retryableOffer;
    if (!offer || this.datagramWriter || !this.fallback.socket) return;
    this.cancelWebTransportRetry();
    this.webTransportRetryAttempt = 0;
    this.telemetry.webTransportRetries += 1;
    void this.prefer(offer, { retry: true }).then((preferred) => {
      if (!preferred && this.retryableOffer === offer && !this.datagramWriter) {
        this.scheduleWebTransportRetry();
      }
    });
  }

  cancelWebTransportRetry() {
    if (this.webTransportRetryTimer !== null) {
      try { this.clearTimer(this.webTransportRetryTimer); } catch {}
    }
    this.webTransportRetryTimer = null;
  }

  scheduleWebTransportRetry() {
    if (
      this.webTransportRetryTimer !== null
      || !this.retryableOffer
      || this.mediaPathRecovery.quarantineWebTransport()
      || this.webTransportRetryDelaysMs.length === 0
    ) return;
    const index = Math.min(this.webTransportRetryAttempt, this.webTransportRetryDelaysMs.length - 1);
    const offer = this.retryableOffer;
    const generation = this.preferenceGeneration;
    this.webTransportRetryAttempt += 1;
    this.webTransportRetryTimer = this.setTimer(() => {
      this.webTransportRetryTimer = null;
      // A newer offer, a close or an explicit preference change owns the path.
      if (
        this.retryableOffer !== offer
        || this.preferenceGeneration !== generation
        || this.datagramWriter
        || !this.fallback.socket
      ) return;
      this.telemetry.webTransportRetries += 1;
      void this.prefer(offer, { retry: true }).then((preferred) => {
        if (!preferred && this.retryableOffer === offer && !this.datagramWriter) {
          this.scheduleWebTransportRetry();
        }
      });
    }, this.webTransportRetryDelaysMs[index]);
  }

  closeWebTransport(incrementGeneration = true, { flushBacklog = true } = {}) {
    if (incrementGeneration) this.preferenceGeneration += 1;
    const candidate = this.pendingWebTransport;
    this.pendingWebTransport = null;
    if (candidate) {
      this.clearTimer(candidate.timer);
      candidate.cancel();
      try { candidate.transport.close(); } catch {}
    }
    const transport = this.webTransport;
    const writer = this.datagramWriter;
    this.webTransport = null;
    this.datagramWriter = null;
    this.preferredUrl = null;
    this.lastWebTransportMaxPacketBytes = Number.POSITIVE_INFINITY;
    this.resetOutstandingDatagramWrites();
    const backlog = this.takeDatagramBacklog();
    if (flushBacklog) this.flushDatagramBacklogToFallback(backlog);
    else this.releaseDiscardedBacklog(backlog);
    if (writer) {
      try { writer.releaseLock(); } catch {}
    }
    if (transport) {
      try { transport.close(); } catch {}
    }
  }

  close() {
    this.detachPublisherSocketListener();
    this.initialPreferenceResolved = !this.holdMediaUntilPreference;
    this.initialPreferenceHoldStartedAt = null;
    this.publisherSocketEpoch += 1;
    this.mediaPathRecovery.reset();
    this.pendingPublisherHealth = [];
    this.lastMediaRecoveryDecision = null;
    // Capture teardown: nothing queued belongs to a live capture any more.
    this.retryableOffer = null;
    this.webTransportRetryAttempt = 0;
    this.cancelWebTransportRetry();
    this.closeWebTransport(true, { flushBacklog: false });
    this.fallback.unbind();
    this.clearRetransmitBuffer();
  }

  clearRetransmitBuffer() {
    this.retransmitBuffer.clear();
    this.retransmitAnswered.clear();
    this.retransmitGeneration = null;
  }

  /**
   * Keeps a capture packet long enough to answer a repeat request. False when
   * there is no history to keep it in.
   */
  rememberForRetransmit(bytes) {
    if (this.retransmitBufferPackets <= 0) return false;
    const identity = audioPacketIdentity(bytes);
    if (!identity) return false;
    if (identity.generation !== this.retransmitGeneration) {
      this.clearRetransmitBuffer();
      this.retransmitGeneration = identity.generation;
    }
    this.retransmitBuffer.delete(identity.sequence);
    this.retransmitBuffer.set(identity.sequence, bytes);
    while (this.retransmitBuffer.size > this.retransmitBufferPackets) {
      const oldest = this.retransmitBuffer.keys().next().value;
      this.retransmitBuffer.delete(oldest);
      this.retransmitAnswered.delete(oldest);
    }
    return true;
  }

  /**
   * Repeats packets Relay reports missing on whatever path is active now. A
   * repeat carries the original sequence and capture position, so Relay places
   * it exactly where the lost packet belonged.
   *
   * Relay sends each request on both paths and may retry it with a higher
   * attempt number when the repeat itself is lost. Each attempt is answered
   * once, whichever copy lands first; an answer that never left the phone is
   * withdrawn so the next copy is answered instead of ignored.
   */
  answerRetransmitRequest(message) {
    const generation = nonNegativeSafeInteger(message.captureGeneration);
    if (
      generation === null
      || generation !== this.retransmitGeneration
      || !Array.isArray(message.sequences)
    ) return 0;
    const attempt = nonNegativeSafeInteger(message.attempt) ?? 0;

    let answered = 0;
    for (const value of message.sequences.slice(0, MAX_RETRANSMIT_REQUEST_SEQUENCES)) {
      const sequence = nonNegativeSafeInteger(value);
      if (sequence === null) continue;
      const previous = this.retransmitAnswered.get(sequence);
      if (previous !== undefined && previous >= attempt) continue;
      const bytes = this.retransmitBuffer.get(sequence);
      if (!bytes) {
        this.telemetry.retransmitCacheMisses += 1;
        continue;
      }
      this.retransmitAnswered.set(sequence, attempt);
      const release = () => {
        if (this.retransmitAnswered.get(sequence) !== attempt) return;
        if (previous === undefined) this.retransmitAnswered.delete(sequence);
        else this.retransmitAnswered.set(sequence, previous);
      };
      if (this.resendPacket(bytes, release)) {
        answered += 1;
        this.telemetry.retransmittedPackets += 1;
      } else {
        this.telemetry.retransmitSendRejects += 1;
        release();
      }
    }
    return answered;
  }

  /**
   * Relay sends retransmission requests down the same direct session the
   * repeats travel back on. The loop ends with the session; anything that is
   * not a request is ignored.
   */
  async readInboundDatagrams(transport) {
    const readable = transport?.datagrams?.readable;
    if (!readable || typeof readable.getReader !== 'function') return;
    let reader;
    try {
      reader = readable.getReader();
    } catch {
      return;
    }
    try {
      while (transport === this.webTransport) {
        const { done, value } = await reader.read();
        if (done || transport !== this.webTransport) break;
        const request = decodeRetransmitRequest(value);
        if (request) {
          this.telemetry.retransmitDatagramRequests += 1;
          this.answerRetransmitRequest(request);
        }
      }
    } catch {
      // The session closed or failed; its demotion is handled elsewhere.
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }

  /**
   * Hands a repeat to the active path. `release` runs if the repeat is later
   * found never to have left: it expired in the backlog, the backlog was
   * discarded, or its datagram write failed.
   */
  resendPacket(bytes, release = undefined) {
    if (this.datagramWriter && !this.demoteStalledWebTransport()) {
      if (
        this.datagramBacklog.length === 0
        && this.outstandingDatagramWrites < this.datagramQueuePackets
      ) {
        return this.writeDatagram(bytes, { original: false, onFailure: release });
      }
      if (this.datagramBacklog.length >= this.datagramBacklogPackets) return false;
      // A repeat is already late: it goes ahead of fresh audio that still has
      // its whole budget.
      this.datagramBacklog.unshift({
        bytes,
        enqueuedAt: Number(this.nowMs()),
        retransmit: true,
        release,
      });
      return true;
    }
    return this.fallback.send(bytes).sent;
  }

  /**
   * Sends one capture packet. `retained` says an unsent packet was kept to
   * answer a repeat request, so its sequence is spent: the caller must number
   * the next packet after it, or Relay never sees the hole it would ask for.
   */
  send(packet) {
    const bytes = packet instanceof Uint8Array ? packet : new Uint8Array(packet);
    const result = this.sendMedia(packet);
    // Keep what could not go out right now as well. A socket that reconnects,
    // or a path saturated for a moment, drops packets Relay will find missing
    // and ask for once the path is back; a short blip is still inside the
    // live hold. Not a packet too large for every path, and not one captured
    // before the first path was chosen: Relay's receiver starts at the
    // sequence registered before that wait, so those were never part of the
    // stream it can repair.
    let retained = false;
    if (result.sent) {
      this.rememberForRetransmit(bytes);
    } else if (
      !result.awaitingPath
      && (result.reason === 'disconnected' || result.reason === 'congested')
    ) {
      retained = this.rememberForRetransmit(bytes);
    }
    return { ...result, retained };
  }

  sendMedia(packet) {
    this.checkControlProgress();
    if (!this.initialPreferenceResolved && !this.datagramWriter) {
      const startedAt = this.initialPreferenceHoldStartedAt;
      const holdAgeMs = startedAt === null
        ? 0
        : Math.max(0, Number(this.nowMs()) - startedAt);
      if (holdAgeMs >= this.initialPreferenceHoldMs) {
        this.resolveInitialPreference();
      } else {
        return {
          ready: false,
          sent: false,
          reason: 'disconnected',
          awaitingPath: true,
          bufferedAmount: 0,
          maxPacketBytes: this.fallback.maxPacketBytes(),
          path: 'websocket',
        };
      }
    }

    if (!this.datagramWriter && this.latestCaptureHealth?.eligible
      && Number(this.nowMs()) - this.latestCaptureHealth.atMs < 1500
      && globalThis.document?.visibilityState !== 'hidden'
      && this.fallback.state().queueStalled) {
      this.mediaPathRecovery.beginGeneration(this.latestCaptureHealth.captureGeneration);
      const decision = this.mediaPathRecovery.recoverLatePath('websocket');
      this.recordRecoveryDecision(decision);
      if (decision.action === 'replace-websocket') {
        this.publisherSocketEpoch += 1;
        try { this.fallback.socket?.close(4001, 'audio queue stalled'); } catch {}
      }
      return { sent: false, ready: false, reason: 'congested', path: 'websocket', maxPacketBytes: this.fallback.maxPacketBytes(), bufferedAmount: this.fallback.socket?.bufferedAmount ?? 0 };
    }
    if (this.demoteStalledWebTransport()) {
      const result = this.fallback.send(packet);
      this.recordFallbackResult(result);
      return result;
    }

    const writer = this.datagramWriter;
    if (!writer) {
      const result = this.fallback.send(packet);
      this.recordFallbackResult(result);
      return result;
    }

    const maxPacketBytes = this.currentWebTransportMaxPacketBytes();
    if (maxPacketBytes < this.minimumPacketBytes) {
      this.telemetry.webTransportPacketTooLargeRejects += 1;
      this.demoteWebTransport();
      return {
        ready: false,
        sent: false,
        reason: 'packet-too-large',
        bufferedAmount: 0,
        maxPacketBytes,
        path: 'webtransport',
      };
    }

    const packetBytes = Number(packet?.byteLength);
    if (!Number.isFinite(packetBytes) || packetBytes < 1 || packetBytes > maxPacketBytes) {
      this.telemetry.webTransportPacketTooLargeRejects += 1;
      return {
        ready: false,
        sent: false,
        reason: 'packet-too-large',
        bufferedAmount: 0,
        maxPacketBytes,
        path: 'webtransport',
      };
    }

    const bytes = packet instanceof Uint8Array ? packet : new Uint8Array(packet);
    this.expireDatagramBacklog();
    if (
      this.datagramBacklog.length > 0
      || this.outstandingDatagramWrites >= this.datagramQueuePackets
    ) {
      // Order matters to the receiver's reorder window: once anything waits,
      // every later datagram waits behind it.
      if (this.datagramBacklog.length >= this.datagramBacklogPackets) {
        this.telemetry.webTransportCongestedRejects += 1;
        return {
          ready: false,
          sent: false,
          reason: 'congested',
          bufferedAmount: 0,
          maxPacketBytes,
          path: 'webtransport',
        };
      }
      this.datagramBacklog.push({ bytes, enqueuedAt: Number(this.nowMs()) });
      this.telemetry.webTransportBacklogQueued += 1;
      return {
        ready: true,
        sent: true,
        queued: true,
        reason: null,
        bufferedAmount: 0,
        maxPacketBytes,
        path: 'webtransport',
      };
    }

    if (!this.writeDatagram(bytes)) {
      return {
        ready: false,
        sent: false,
        reason: 'disconnected',
        bufferedAmount: 0,
        maxPacketBytes,
        path: 'webtransport',
      };
    }
    return {
      ready: true,
      sent: true,
      reason: null,
      bufferedAmount: 0,
      maxPacketBytes,
      path: 'webtransport',
    };
  }

  /**
   * Hands one datagram to the active writer. False means the path just failed.
   * Repeats are not `original`: coverage telemetry counts each capture packet
   * once, however many times it had to be sent.
   */
  writeDatagram(bytes, { original = true, onFailure = undefined } = {}) {
    const writer = this.datagramWriter;
    if (!writer) return false;
    try {
      const transport = this.webTransport;
      const generation = this.preferenceGeneration;
      const writeId = this.nextDatagramWriteId++;
      if (original) this.telemetry.webTransportPacketsSubmitted += 1;
      this.pendingDatagramWrites.set(writeId, Number(this.nowMs()));
      this.outstandingDatagramWrites = this.pendingDatagramWrites.size;
      // A write belongs to the transport generation that submitted it. The
      // promise may settle after Mic teardown/restart has already installed a
      // newer WebTransport; that stale completion must not demote the new
      // capture, contaminate its transport-health evidence, or decrement an
      // in-flight count that now belongs to a different session.
      const ownsCapture = () => generation === this.preferenceGeneration
        && writer === this.datagramWriter
        && transport === this.webTransport;
      const settle = () => {
        if (!ownsCapture()) return;
        this.pendingDatagramWrites.delete(writeId);
        this.outstandingDatagramWrites = this.pendingDatagramWrites.size;
      };
      Promise.resolve(writer.write(bytes)).then(() => {
        settle();
        if (ownsCapture()) this.pumpDatagramBacklog();
      }, () => {
        // Whichever session it belonged to, this datagram never left.
        onFailure?.();
        if (!ownsCapture()) return;
        settle();
        this.telemetry.webTransportSendFailures += 1;
        this.demoteWebTransport(transport);
      });
      return true;
    } catch {
      this.telemetry.webTransportSendFailures += 1;
      this.demoteWebTransport();
      return false;
    }
  }
}
