import { decodeAudioUplinkHealth } from '../shared/audio-uplink-health-wire.js';

export type AudioCaptureAppliedSettings = {
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  audioSessionType: string | null;
  /** The browser's name for the microphone, such as a headset's. Older pages omit it. */
  inputLabel: string | null;
  /** Short device and browser name, for telling singers' phones apart. Older pages omit it. */
  device: string | null;
};

export type AudioCaptureLevel = {
  peakDbfs: number;
  rmsDbfs: number;
};

export type AudioCaptureClipping = {
  /** Capture-generation cumulative samples at the near-full-scale input rail. */
  railSamples: number;
  /** Longest capture-generation run of consecutive near-full-scale samples. */
  maxConsecutiveRailSamples: number;
  /** True when at least one flat-top run occurred since the preceding accepted health report. */
  recentDetected?: boolean;
};

export type AudioCaptureDispatchHealth = {
  lagMs: number;
  maxLagMs: number;
  backlogMs: number;
  backlogActive: boolean;
};

export type MicRecoveryEvent = { sequence: number; action: string; reason: string; ageMs?: number };
export type MicRecoveryEvidence = {
  events?: MicRecoveryEvent[];
  mixPlayable?: boolean | null;
  mixHeadroomMs?: number | null;
  sequence: number;
  action: string | null;
  reason: string | null;
  phase: string;
  webTransportDemotionUsed: boolean;
  webSocketReplacementUsed: boolean;
  ackRoundTripMs: number | null;
  controlSilenceMs: number | null;
  audioBacklogMs: number | null;
  queueAgeMs: number | null;
  pendingHealth: number;
  unmatchedHealthAcks: number;
};

export type AudioUplinkTransportHealth = {
  codec?: 'pcm16' | 'opus';
  codecBitrate?: number;
  codecBitrateReason?: string;
  recovery?: MicRecoveryEvidence;

  path: 'websocket' | 'webtransport';
  maxPacketBytes: number | null;
  minWebTransportMaxPacketBytes: number | null;
  maxWebTransportMaxPacketBytes: number | null;
  /** Relay's application packet ceiling after clamping the browser-reported budget. */
  datagramPacketBytesCeiling: number | null;
  /** Relay's bounded local outstanding-write budget, in packets. */
  datagramQueuePackets: number | null;
  /** Why the page's latest WebTransport attempt did not become the media path; null if none failed. Older pages omit it. */
  webTransportLastFailure?: string | null;
  /** outgoingMaxAge as the browser reports it after the page set it; null if unsupported. Older pages omit it. */
  datagramOutgoingMaxAgeMs?: number | null;
  /** Browser media recovery exhausted its bounded same-capture actions. Older v1 pages omit it. */
  mediaRecoveryDegraded?: boolean;
  webTransportAttempts: number;
  webTransportConnections: number;
  webTransportDemotions: number;
  webTransportPacketsSubmitted: number;
  webTransportCongestedRejects: number;
  webTransportPacketTooLargeRejects: number;
  webTransportSendFailures: number;
  /** Datagrams that waited for a write slot instead of being dropped. Older pages omit it. */
  webTransportBacklogQueued?: number;
  /** Waiting datagrams dropped for exceeding the realtime backlog age. Older pages omit it. */
  webTransportBacklogExpired?: number;
  /**
   * Sent packets the page keeps for retransmission. Present and positive means
   * the page answers audio-retransmit-request; older pages omit it.
   */
  retransmitBufferPackets?: number;
  /** Packets repeated in answer to retransmission requests. Older pages omit it. */
  retransmittedPackets?: number;
  /** Valid requested sequences missing from cache; repeated requests can count again. */
  retransmitCacheMisses?: number;
  /** Cached repeats refused synchronously by the selected transport, not later network loss. */
  retransmitSendRejects?: number;
  /** WebTransport re-offers attempted after a transport-level demotion. Older pages omit it. */
  webTransportRetries?: number;
  /** Retransmission requests that arrived on the direct session. Older pages omit it. */
  retransmitDatagramRequests?: number;
  webSocketPacketsSent: number;
  webSocketCongestedRejects: number;
  webSocketDisconnectedRejects: number;
  webSocketSendFailures: number;
};

export type AudioUplinkHealth = {
  version: 1;
  captureGeneration: number;
  /** Why the current capture clock began; absent on older pages. Observation only. */
  captureGenerationReason?: string;
  /** Optional browser-generated correlation token. Older v1 pages omit it. */
  healthRequestId?: number;
  /** Sender monotonic time paired with capturedSamples, independent of network delay. */
  capturedAtPerformanceMs?: number;
  /** Optional capture-stage clocks; observation only, never calibration authority. */
  captureClock?: Partial<Record<'contextSeconds' | 'originContextSeconds'
    | 'lastChunkContextSeconds' | 'lastChunkSampleIndex'
    | 'lastChunkObservedAtMs' | 'sampleRate', number | null>>;
  capturedSamples: number;
  inputGapSamples: number;
  /** True while the capture worklet has positively identified a sustained missing input channel. */
  inputGapActive?: boolean;
  /**
   * Parser provenance only: false means this v1 snapshot predates explicit
   * active-gap telemetry and inputGapActive is the compatibility default.
   * Defined non-enumerably so wire/status shapes stay unchanged.
   */
  inputGapActiveObserved?: boolean;
  inputMuted: boolean;
  /**
   * Parser provenance only: false means this v1 snapshot predates explicit
   * source mute telemetry and inputMuted is the legacy compatibility default.
   * The parser defines this property non-enumerably so wire/status shapes stay
   * unchanged. Hand-constructed typed health fixtures may omit it.
   */
  inputMutedObserved?: boolean;
  /** Browser-reported facts about the applied MediaStreamTrack. Diagnostic only. */
  capture: AudioCaptureAppliedSettings | null;
  /** Capture-worklet level before packetization/transport. Diagnostic only. */
  captureLevel: AudioCaptureLevel | null;
  /** Raw capture flat-top evidence. Optional for older v1 pages; quality guidance only, never timing authority. */
  captureClipping?: AudioCaptureClipping | null;
  /** Main-thread dispatch freshness for worklet PCM. Diagnostic only. */
  captureDispatch?: AudioCaptureDispatchHealth | null;
  /**
   * The highest frequency the Mic carries when it is narrowband (a headset
   * in call mode), measured on the page before any encoder. Absent when full
   * band, not yet known, or from an older page.
   */
  captureNarrowbandHz?: number;
  droppedSamples: {
    total: number;
    disconnected: number;
    congested: number;
    packetTooLarge: number;
    captureBacklog?: number;
  };
  controlReconnects: number;
  transport: AudioUplinkTransportHealth;
};

const MAX_AUDIO_SESSION_TYPE_LENGTH = 64;
export const MAX_INPUT_LABEL_LENGTH = 64;
const MAX_DEVICE_LENGTH = 96;

function uint32(value: unknown): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 0xffff_ffff
    ? number >>> 0
    : null;
}

function strictUint32(value: unknown): number | null {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value <= 0xffff_ffff
    ? value >>> 0
    : null;
}

function nonNegativeSafeInteger(value: unknown): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function strictNonNegativeSafeInteger(value: unknown): number | null {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    ? value
    : null;
}

function positiveSafeIntegerOrNull(value: unknown): number | null | undefined {
  if (value === null) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function nullableBoolean(value: unknown): boolean | null | undefined {
  if (value === null) return null;
  return typeof value === 'boolean' ? value : undefined;
}

function nullableAudioSessionType(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_AUDIO_SESSION_TYPE_LENGTH
    ? value
    : undefined;
}

/**
 * Display-only text: anything unusable becomes null rather than rejecting the
 * whole health report, which also carries the uplink facts that matter.
 */
export function displayText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text.slice(0, maxLength) : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function parseCaptureAppliedSettings(value: unknown): AudioCaptureAppliedSettings | null | undefined {
  if (value === null) return null;
  const capture = record(value);
  if (!capture) return undefined;

  const echoCancellation = nullableBoolean(capture.echoCancellation);
  const noiseSuppression = nullableBoolean(capture.noiseSuppression);
  const autoGainControl = nullableBoolean(capture.autoGainControl);
  const audioSessionType = nullableAudioSessionType(capture.audioSessionType);
  if (
    echoCancellation === undefined
    || noiseSuppression === undefined
    || autoGainControl === undefined
    || audioSessionType === undefined
  ) return undefined;

  return {
    echoCancellation,
    noiseSuppression,
    autoGainControl,
    audioSessionType,
    inputLabel: displayText(capture.inputLabel, MAX_INPUT_LABEL_LENGTH),
    device: displayText(capture.device, MAX_DEVICE_LENGTH),
  };
}

export function parseCaptureLevel(value: unknown): AudioCaptureLevel | null | undefined {
  if (value === null) return null;
  const level = record(value);
  if (!level) return undefined;

  const peakDbfs = level.peakDbfs;
  const rmsDbfs = level.rmsDbfs;
  if (
    typeof peakDbfs !== 'number'
    || typeof rmsDbfs !== 'number'
    || !Number.isFinite(peakDbfs)
    || !Number.isFinite(rmsDbfs)
    || peakDbfs > 0
    || rmsDbfs > peakDbfs
  ) return undefined;
  return { peakDbfs, rmsDbfs };
}

function parseCaptureClipping(value: unknown): AudioCaptureClipping | null | undefined {
  if (value === null) return null;
  const clipping = record(value);
  if (!clipping) return undefined;

  const railSamples = strictNonNegativeSafeInteger(clipping.railSamples);
  const maxConsecutiveRailSamples = strictNonNegativeSafeInteger(clipping.maxConsecutiveRailSamples);
  const recentDetected = clipping.recentDetected === undefined
    ? undefined
    : clipping.recentDetected;
  if (
    railSamples === null
    || maxConsecutiveRailSamples === null
    || maxConsecutiveRailSamples > railSamples
    || (recentDetected !== undefined && typeof recentDetected !== 'boolean')
  ) return undefined;

  return {
    railSamples,
    maxConsecutiveRailSamples,
    ...(recentDetected === undefined ? {} : { recentDetected }),
  };
}

function parseCaptureDispatch(value: unknown): AudioCaptureDispatchHealth | null | undefined {
  if (value === null) return null;
  const dispatch = record(value);
  if (!dispatch) return undefined;

  const lagMs = nonNegativeSafeInteger(dispatch.lagMs);
  const maxLagMs = nonNegativeSafeInteger(dispatch.maxLagMs);
  const backlogMs = nonNegativeSafeInteger(dispatch.backlogMs);
  const backlogActive = dispatch.backlogActive;
  if (
    lagMs === null
    || maxLagMs === null
    || backlogMs === null
    || backlogMs <= 0
    || typeof backlogActive !== 'boolean'
    || maxLagMs < lagMs
  ) return undefined;

  return { lagMs, maxLagMs, backlogMs, backlogActive };
}

function parseRecoveryEvidence(value: unknown): MicRecoveryEvidence | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const actions = ['none', 'demote-webtransport', 'replace-websocket', 'recovered', 'retry-webtransport', 'degraded-latched'];
  if (v.action !== null && !actions.includes(String(v.action))) return null;
  if (v.reason !== null && (typeof v.reason !== 'string' || !/^[a-z][a-z-]{0,95}$/.test(v.reason))) return null;
  if (typeof v.phase !== 'string' || !/^[a-z][a-z-]{0,47}$/.test(v.phase)) return null;
  for (const k of ['sequence', 'pendingHealth', 'unmatchedHealthAcks']) {
    if (!Number.isSafeInteger(v[k]) || (v[k] as number) < 0) return null;
  }
  if ((v.pendingHealth as number) > 64) return null;
  for (const k of ['ackRoundTripMs', 'controlSilenceMs', 'audioBacklogMs', 'queueAgeMs']) {
    if (v[k] !== null && (typeof v[k] !== 'number' || !Number.isFinite(v[k]) || (v[k] as number) < 0)) return null;
  }
  if (typeof v.webTransportDemotionUsed !== 'boolean' || typeof v.webSocketReplacementUsed !== 'boolean') return null;
  if (v.mixPlayable !== undefined && v.mixPlayable !== null && typeof v.mixPlayable !== 'boolean') return null;
  if (v.mixHeadroomMs !== undefined && v.mixHeadroomMs !== null
    && (typeof v.mixHeadroomMs !== 'number' || !Number.isFinite(v.mixHeadroomMs))) return null;
  let events: MicRecoveryEvent[] | undefined;
  if (v.events !== undefined) {
    if (!Array.isArray(v.events) || v.events.length > 8) return null;
    events = [];
    let previous = 0;
    for (const entry of v.events) {
      if (!entry || typeof entry !== 'object' || !Number.isSafeInteger(entry.sequence)
        || entry.sequence <= previous || entry.sequence > (v.sequence as number)
        || typeof entry.action !== 'string' || !actions.includes(entry.action)
        || typeof entry.reason !== 'string' || !/^[a-z][a-z-]{0,95}$/.test(entry.reason)) return null;
      if (entry.ageMs !== undefined && (typeof entry.ageMs !== 'number'
        || !Number.isFinite(entry.ageMs) || entry.ageMs < 0)) return null;
      events.push({ sequence: entry.sequence, action: entry.action, reason: entry.reason,
        ...(entry.ageMs === undefined ? {} : { ageMs: entry.ageMs }) });
      previous = entry.sequence;
    }
  }

  return { ...(events === undefined ? {} : { events }),
    ...(v.mixPlayable === undefined ? {} : { mixPlayable: v.mixPlayable }),
    ...(v.mixHeadroomMs === undefined ? {} : { mixHeadroomMs: v.mixHeadroomMs }), sequence: v.sequence, action: v.action, reason: v.reason, phase: v.phase,
    webTransportDemotionUsed: v.webTransportDemotionUsed, webSocketReplacementUsed: v.webSocketReplacementUsed,
    ackRoundTripMs: v.ackRoundTripMs, controlSilenceMs: v.controlSilenceMs,
    audioBacklogMs: v.audioBacklogMs, queueAgeMs: v.queueAgeMs,
    pendingHealth: v.pendingHealth, unmatchedHealthAcks: v.unmatchedHealthAcks } as MicRecoveryEvidence;
}

export function parseAudioUplinkHealth(value: unknown): AudioUplinkHealth | null {
  const payload = record(decodeAudioUplinkHealth(value));
  if (!payload || payload.version !== 1) return null;

  const captureGeneration = uint32(payload.captureGeneration);
  const captureGenerationReason = payload.captureGenerationReason;
  if (captureGenerationReason !== undefined && (typeof captureGenerationReason !== 'string'
    || !/^[a-z][a-z-]{0,63}$/.test(captureGenerationReason))) return null;
  const healthRequestId = payload.healthRequestId === undefined
    ? undefined
    : strictUint32(payload.healthRequestId);
  const capturedAtPerformanceMs = payload.capturedAtPerformanceMs;
  if (capturedAtPerformanceMs !== undefined && (typeof capturedAtPerformanceMs !== 'number'
    || !Number.isFinite(capturedAtPerformanceMs) || capturedAtPerformanceMs < 0)) return null;
  let captureClock: AudioUplinkHealth['captureClock'];
  if (payload.captureClock !== undefined) {
    const raw = record(payload.captureClock);
    if (!raw) return null;
    captureClock = {};
    for (const key of ['contextSeconds', 'originContextSeconds', 'lastChunkContextSeconds',
      'lastChunkSampleIndex', 'lastChunkObservedAtMs', 'sampleRate'] as const) {
      const n = raw[key];
      if (n !== null && (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e12)) return null;
      captureClock[key] = n;
    }
  }
  const capturedSamples = nonNegativeSafeInteger(payload.capturedSamples);
  const inputGapSamples = nonNegativeSafeInteger(payload.inputGapSamples);
  // Added after health v1 shipped. Missing means an older page that cannot
  // publish this source-level failure fact; a supplied value must be boolean.
  const inputGapActive = payload.inputGapActive === undefined ? false : payload.inputGapActive;
  const controlReconnects = nonNegativeSafeInteger(payload.controlReconnects);
  const inputMuted = payload.inputMuted === undefined ? false : payload.inputMuted;
  const capture = payload.capture === undefined ? null : parseCaptureAppliedSettings(payload.capture);
  const captureLevel = payload.captureLevel === undefined ? null : parseCaptureLevel(payload.captureLevel);
  const captureClipping = payload.captureClipping === undefined
    ? null
    : parseCaptureClipping(payload.captureClipping);
  const captureDispatch = payload.captureDispatch === undefined
    ? null
    : parseCaptureDispatch(payload.captureDispatch);
  const captureNarrowbandHz = payload.captureNarrowbandHz === undefined || payload.captureNarrowbandHz === null
    ? null
    : typeof payload.captureNarrowbandHz === 'number' && Number.isInteger(payload.captureNarrowbandHz)
      && payload.captureNarrowbandHz >= 1_000 && payload.captureNarrowbandHz <= 24_000
      ? payload.captureNarrowbandHz
      : undefined;
  const dropped = record(payload.droppedSamples);
  const transport = record(payload.transport);
  if (
    captureGeneration === null
    || healthRequestId === null
    || capturedSamples === null
    || inputGapSamples === null
    || typeof inputGapActive !== 'boolean'
    || controlReconnects === null
    || typeof inputMuted !== 'boolean'
    || capture === undefined
    || captureLevel === undefined
    || captureClipping === undefined
    || captureDispatch === undefined
    || captureNarrowbandHz === undefined
    || !dropped
    || !transport
  ) return null;

  const total = nonNegativeSafeInteger(dropped.total);
  const disconnected = nonNegativeSafeInteger(dropped.disconnected);
  const congested = nonNegativeSafeInteger(dropped.congested);
  const packetTooLarge = nonNegativeSafeInteger(dropped.packetTooLarge);
  // Added after v1 shipped. Older pages omit it and therefore contributed zero
  // pre-transport capture-backlog drops to the cumulative total.
  const captureBacklog = dropped.captureBacklog === undefined
    ? 0
    : nonNegativeSafeInteger(dropped.captureBacklog);
  if (
    total === null
    || disconnected === null
    || congested === null
    || packetTooLarge === null
    || captureBacklog === null
    || total !== disconnected + congested + packetTooLarge + captureBacklog
  ) return null;

  const path = transport.path;
  if (path !== 'websocket' && path !== 'webtransport') return null;

  const maxPacketBytes = positiveSafeIntegerOrNull(transport.maxPacketBytes);
  const minWebTransportMaxPacketBytes = positiveSafeIntegerOrNull(transport.minWebTransportMaxPacketBytes);
  const maxWebTransportMaxPacketBytes = positiveSafeIntegerOrNull(transport.maxWebTransportMaxPacketBytes);
  // These fields were added after the original v1 payload. Missing means an
  // older page, not a malformed report; a present invalid value is rejected.
  const datagramPacketBytesCeiling = transport.datagramPacketBytesCeiling === undefined
    ? null
    : positiveSafeIntegerOrNull(transport.datagramPacketBytesCeiling);
  const datagramQueuePackets = transport.datagramQueuePackets === undefined
    ? null
    : positiveSafeIntegerOrNull(transport.datagramQueuePackets);
  // Diagnostic text from the page: kept short and to a plain character set.
  const webTransportLastFailure = typeof transport.webTransportLastFailure === 'string'
    ? transport.webTransportLastFailure.replace(/[^A-Za-z0-9:/_-]/g, '').slice(0, 64) || null
    : null;
  const outgoingMaxAge = transport.datagramOutgoingMaxAgeMs;
  const datagramOutgoingMaxAgeMs = typeof outgoingMaxAge === 'number' && Number.isFinite(outgoingMaxAge) && outgoingMaxAge > 0
    ? outgoingMaxAge
    : null;
  // Added after v1 shipped. Older pages omit it and are healthy by default;
  // a supplied non-boolean value is malformed rather than truthy telemetry.
  const recovery = transport.recovery === undefined ? undefined : parseRecoveryEvidence(transport.recovery);
  if (recovery === null) return null;
  const mediaRecoveryDegraded = transport.mediaRecoveryDegraded === undefined
    ? false
    : transport.mediaRecoveryDegraded;
  if (
    maxPacketBytes === undefined
    || minWebTransportMaxPacketBytes === undefined
    || maxWebTransportMaxPacketBytes === undefined
    || datagramPacketBytesCeiling === undefined
    || datagramQueuePackets === undefined
    || typeof mediaRecoveryDegraded !== 'boolean'
  ) return null;
  if (
    minWebTransportMaxPacketBytes !== null
    && maxWebTransportMaxPacketBytes !== null
    && minWebTransportMaxPacketBytes > maxWebTransportMaxPacketBytes
  ) return null;

  const counterNames = [
    'webTransportAttempts',
    'webTransportConnections',
    'webTransportDemotions',
    'webTransportPacketsSubmitted',
    'webTransportCongestedRejects',
    'webTransportPacketTooLargeRejects',
    'webTransportSendFailures',
    'webSocketPacketsSent',
    'webSocketCongestedRejects',
    'webSocketDisconnectedRejects',
    'webSocketSendFailures',
  ] as const;
  const counters = Object.fromEntries(
    counterNames.map((name) => [name, nonNegativeSafeInteger(transport[name])]),
  ) as Record<(typeof counterNames)[number], number | null>;
  if (counterNames.some((name) => counters[name] === null)) return null;

  // Datagram backlog and retransmission counters arrived after v1 shipped. They stay absent from
  // the parsed shape for older pages rather than inventing a zero history.
  const optionalCounterNames = [
    'webTransportBacklogQueued',
    'webTransportBacklogExpired',
    'retransmitBufferPackets',
    'retransmittedPackets',
    'retransmitCacheMisses',
    'retransmitSendRejects',
    'webTransportRetries',
    'retransmitDatagramRequests',
  ] as const;
  const backlogCounters: Partial<Record<(typeof optionalCounterNames)[number], number>> = {};
  for (const name of optionalCounterNames) {
    if (transport[name] === undefined) continue;
    const value = nonNegativeSafeInteger(transport[name]);
    if (value === null) return null;
    backlogCounters[name] = value;
  }

  const parsed: AudioUplinkHealth = {
    version: 1,
    captureGeneration,
    ...(captureGenerationReason === undefined ? {} : { captureGenerationReason }),
    ...(healthRequestId === undefined ? {} : { healthRequestId }),
    capturedSamples,
    ...(capturedAtPerformanceMs === undefined ? {} : { capturedAtPerformanceMs }),
    ...(captureClock === undefined ? {} : { captureClock }),
    inputGapSamples,
    inputGapActive,
    inputMuted,
    capture,
    captureLevel,
    captureClipping,
    captureDispatch,
    ...(captureNarrowbandHz === null ? {} : { captureNarrowbandHz }),
    droppedSamples: { total, disconnected, congested, packetTooLarge, captureBacklog },
    controlReconnects,
    transport: {
      ...(transport.codec === 'opus' || transport.codec === 'pcm16' ? { codec: transport.codec } : {}),
      ...(typeof transport.codecBitrate === 'number' && Number.isFinite(transport.codecBitrate)
        && transport.codecBitrate > 0 && transport.codecBitrate <= 2_000_000
        ? { codecBitrate: transport.codecBitrate } : {}),
      ...(['startup', 'stable-delivery', 'congestion', 'media-backlog'].includes(String(transport.codecBitrateReason))
        ? { codecBitrateReason: String(transport.codecBitrateReason) } : {}),
      path,
      maxPacketBytes,
      minWebTransportMaxPacketBytes,
      maxWebTransportMaxPacketBytes,
      datagramPacketBytesCeiling,
      datagramQueuePackets,
      webTransportLastFailure,
      datagramOutgoingMaxAgeMs,
      mediaRecoveryDegraded,
      ...(recovery === undefined ? {} : { recovery }),
      ...counters as Record<(typeof counterNames)[number], number>,
      ...backlogCounters,
    },
  };
  Object.defineProperty(parsed, 'inputGapActiveObserved', {
    value: payload.inputGapActive !== undefined,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  Object.defineProperty(parsed, 'inputMutedObserved', {
    value: payload.inputMuted !== undefined,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return parsed;
}
