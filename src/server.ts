import { FallbackPlacement, FallbackTargetJournal, SampleSongFallback } from './sample-song-fallback.js';
import { FallbackPathOffset } from './fallback-path-offset.js';
import { MicPathMemory } from './mic-path-memory.js';
import { CalibrationAuthorityJournal } from './calibration-authority-journal.js';
import { RobotOffsetDelay } from './robot-offset-delay.js';
import { ChoirRuntime, refuseChoirMessage } from './choir-runtime.js';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import WebSocket from 'ws';

import type { loadRelayConfig } from './config.js';
import { AudioSession, MIC_WALK_LIMIT_MS } from './audio-session.js';
import { BackingRuntime } from './backing-runtime.js';
import { SoundAdjustments, type ClosedSoundAdjustments } from './sound-adjustments.js';
import { SourceRuntime } from './source-runtime.js';
import { loadAudioTransportConfig } from './audio-transport-config.js';
import { MAX_INPUT_LABEL_LENGTH, displayText, parseAudioUplinkHealth, type AudioUplinkHealth } from './audio-uplink-health.js';
import { sanitizeProbeTimingDiagnostics } from './probe-timing-diagnostics.js';
import { parseMicPresenceTelemetry } from './mic-presence-telemetry.js';
import { micPresenceDisplayValues } from '../shared/mic-presence-precision.js';
import { monitorBacklogBudgetBytes } from './monitor-backpressure.js';
import { BootProbeCoordinator } from './boot-probe-coordinator.js';
import { CalibrationAlignment } from './calibration-alignment.js';
import { PROBE_REFERENCE_MS } from './calibration-probe.js';
import {
  MAX_CAPTURE_GAP_MS,
  type CalibrationContext,
} from './calibration-session.js';
import { CalibrationCoordinator } from './calibration-coordinator.js';
import { ContentCalibrationCoordinator } from './content-calibration-coordinator.js';
import { analyzeTimingCalibrationInWorker } from './timing-calibration-worker-client.js';
import { applyMicOwnerTransitionEffects } from './mic-owner-transition-application.js';
import { MicAudibilityMonitor, type MicAudibilityResult } from './mic-audibility-monitor.js';
import { MicLevelMonitor } from './mic-level-monitor.js';
import { MicClockDriftEstimator } from './mic-clock-drift-estimator.js';
import { MicCaptureDeliveryMonitor } from './mic-capture-delivery.js';
import { MicUplinkBacklog } from './mic-uplink-backlog.js';
import { MicWebTransportReport } from './mic-webtransport-report.js';
import { ProductMicSteadiness } from './product-mic-steadiness.js';
import { youtubeErrorMeansUnplayable } from '../shared/robot-player-errors.js';
import { RobotPlayerErrorReport } from './robot-player-error-report.js';
import { normalizeDisplayText } from '../shared/display-text.js';
import { ProbeSilenceHold } from './probe-silence-hold.js';
import { PROBE_PAUSE_HISTORY_MS, ProbeVoiceHold } from './probe-voice-hold.js';
import { ProbeTakeStandIn } from './probe-take-stand-in.js';
import { MicRuntime } from './mic-runtime.js';
import { MicTransportGraceRuntime } from './mic-transport-grace-runtime.js';
import { watchEventLoopStalls } from './event-loop-stall.js';
import { TimingRuntime } from './timing-runtime.js';
import { authorizeMicOwnerCommand, type MicOwnerCommand } from './command-authority.js';
import { decodePcmFrame, type PcmFrame } from './pcm-frame.js';
import { buildReadiness } from './readiness.js';
import {
  projectObservationStatusV1,
  projectProductStatus,
  projectRemoteStatus,
  type ProductStatusFacts,
  type RemoteStatusFacts,
  type RobotPlayerError,
} from './relay-status-projection.js';
import { createRelayHttpServer } from './relay-http-server.js';
import { createSongLyricsLookup } from './song-lyrics.js';
import { SocketMessageBudget } from './socket-message-budget.js';
import { createRelayBuildTracker, validPageBuild } from './relay-build.js';
import { createRelayQueryProtocol } from './relay-query-protocol.js';
import { loadMonitorOpusEncoder } from './monitor-opus.js';
import { createRelayCommandProtocol } from './relay-command-protocol.js';
import { createRelayInfrastructureEventProtocol } from './relay-infrastructure-event-protocol.js';
import { createRelayAuthenticationProtocol } from './relay-authentication-protocol.js';
import { createRelayRegistrationProtocol } from './relay-registration-protocol.js';
import { createRelayRobotLifecycleProtocol } from './relay-robot-lifecycle-protocol.js';
import {
  createMonitorSocketTransport,
  createRelaySocketTransport,
  createRelayWebSocketServer,
  parseBroadcastTypes,
  type RelaySocket,
} from './relay-socket-server.js';
import { RobotPlayerOffsetTracker } from './robot-player-offset.js';
import { RobotContentTimelineMapper } from './robot-content-timeline.js';
import { robotContentAnchorEvidenceUsable } from './robot-content-transition.js';
import { RobotContentTransitionRuntime } from './robot-content-transition-runtime.js';
import {
  ParticipantSession,
  normalizeParticipantId,
} from './participant-session.js';
import {
  participantIdentityFromAuthentication,
  type ParticipantIdentityResult,
  upgradeRequestNamesParticipant,
} from './participant-identity.js';
import { PlaybackTransportRuntime } from './playback-transport-runtime.js';
import { InfrastructureCapabilityRuntime } from './infrastructure-capability-runtime.js';
import { parseRoomSongCommand } from './room-song-command.js';
import type { AcceptedRoomSongCommand } from './room-song-command-session.js';
import { RoomSongCommandRuntime } from './room-song-command-runtime.js';
import {
  SongSession,
  normalizePlaybackGeneration,
  normalizePlaybackTransportId,
  type PlaybackIdentity,
  type SongHandoffPlan,
} from './song-session.js';
import { takeFrameBoundaryAtOrAfter } from './take-boundary.js';
import { TakeController, type TakeSongSnapshot } from './take-controller.js';
import { TakeLateVoice } from './take-late-voice.js';
import { TakeStemRecorder } from './take-stems.js';
import { BackingFollow } from './backing-follow.js';
import { VoiceLoudnessMemory } from './voice-loudness-memory.js';
import { YoutubeLoudness, playedLoudnessLkfs } from './youtube-loudness.js';
import { createTakeCommandHandlers } from './take-command-handlers.js';
import { TakeReadinessJournal } from './take-readiness-journal.js';
import { takeSongSnapshotForMic } from './take-song-snapshot.js';
import { SERVER_INCARNATION } from './server-incarnation.js';
import {
  WebTransportMediaRuntime,
  webTransportMediaConfig,
} from './webtransport-media-server.js';
import { createDirectSocketServer, directSocketConfig } from './direct-socket.js';
import { micControlClosedRecord, micEndedReason } from './mic-drop-log.js';

type RelayConfig = ReturnType<typeof loadRelayConfig>;

export async function startRelayServer(relayConfig: RelayConfig) {
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../public');
const relayBuild = createRelayBuildTracker([publicDir, path.resolve(publicDir, '../shared')]);
const takeDir = path.resolve(relayConfig.takeDir);
const port = relayConfig.port;
const relayKey = relayConfig.relayKey;

const MIX_SAMPLE_RATE = 48_000;
const MIX_FRAME_MS = 20;
const MONITOR_BACKLOG_MS = relayConfig.monitorBacklogMs;
const MONITOR_BACKLOG_BYTES = monitorBacklogBudgetBytes(MIX_SAMPLE_RATE, MONITOR_BACKLOG_MS);
/**
 * Room audio a Listen page may have outstanding - sent but not confirmed - on
 * top of its round trip, before it is dropped to rejoin the live edge. The
 * byte backlog above only sees this process's own socket buffer.
 */
const MONITOR_UNACKNOWLEDGED_SAMPLES = Math.round(
  (MIX_SAMPLE_RATE * relayConfig.monitorUnacknowledgedMs) / 1_000,
);
/** The same time budget for an Opus listener, at the Opus bitrate. */
const MONITOR_OPUS_BACKLOG_BYTES = Math.max(
  1,
  Math.round((relayConfig.listenOpusBitrate / 8) * (MONITOR_BACKLOG_MS / 1_000)),
);
const LIVE_MIX_PREBUFFER_MS = relayConfig.livePrebufferMs;
const LIVE_BACKING_GAIN = 0.65;
const MIC_RETENTION_MS = relayConfig.micRetentionMs;
/**
 * How far either side of the estimated position a probe is searched for.
 *
 * This bounds the latency a probe can find at all, so it has to cover the
 * whole plausible range of a path rather than just the round-trip estimate's
 * error. The robot's browser-to-PipeWire path measured close to two seconds,
 * which a 400 ms window would have silently missed.
 */
const PROBE_SEARCH_MARGIN_MS = relayConfig.probeSearchMarginMs;
/**
 * Captured-song history kept, sized by the probe rather than by the mixer.
 *
 * The mixer reads the song at the read head and would be happy with a second.
 * The probe analysis is the demanding reader: it waits for the timeline to
 * cover its whole search window and only then looks back across it, so every
 * sample it will examine has to still be there. A hardcoded second was enough
 * only while the backing path was two seconds slow and the probe landed near
 * the frontier; bounding the capture latency moved it back into the discarded
 * region, and the leg started correlating at -1 against a window of zeros.
 */
const BACKING_RETENTION_MS = PROBE_SEARCH_MARGIN_MS + PROBE_REFERENCE_MS + 2_000;
const TIMING_CALIBRATION_MS = 6_000;
const TIMING_CALIBRATION_TIMEOUT_MS = relayConfig.calibrationTimeoutMs;
const MAX_VOCAL_FINE_TUNE_MS = 100;
const MAX_MIC_GAIN_DB = 40;
const FIXED_SONG_LEVEL = 100;
const HEARTBEAT_MS = relayConfig.heartbeatMs;
const MIX_HEALTH_INTERVAL_MS = 1_000;
/**
 * How often the room timeline goes out while a Song has telemetry. The
 * leader's page samples its player every 250 ms and each accepted packet
 * already broadcasts a fresh snapshot, so the timer only fills in when that
 * stops. Sending its own copy as well doubled the most frequent status on
 * every socket - about 60 kbps per page - and told nobody anything new.
 */
const TIMELINE_STATUS_REFRESH_MS = 250;
const PARTICIPANT_GRACE_MS = relayConfig.participantGraceMs;
const MIC_TRANSPORT_GRACE_MS = relayConfig.micTransportGraceMs;
const BACKING_GRACE_MS = relayConfig.backingGraceMs;
const MIC_FIRST_FRAME_TIMEOUT_MS = relayConfig.micFirstFrameTimeoutMs;
const AUDIO_TRANSPORT_CONFIG = loadAudioTransportConfig();
const PLAYBACK_MIC_INTENT_MS = 10_000;

const directMediaConfig = webTransportMediaConfig();
const directSocket = directSocketConfig(directMediaConfig);
let directSocketServer: ReturnType<typeof createDirectSocketServer> | null = null;
if (directSocket) {
  try {
    directSocketServer = createDirectSocketServer(directSocket);
  } catch (error) {
    console.warn('Relay direct socket is unavailable; Mics keep the tunnel socket.', error);
  }
}

const server = createRelayHttpServer({
  directSocketUrl: () => (directSocketServer?.listening && directSocket ? directSocket.publicUrl.toString() : null),
  publicDir,
  build: () => relayBuild.current(),
  takeDir,
  relayKey,
  remoteStatus: () => remoteStatusPayload(),
  observationStatusV1: () => observationStatusV1Payload(),
  readiness: () => readinessPayload(),
  micOpusTrial: relayConfig.micOpusTrial,
  // The same state driver CI screenshots the Live page with. Drafts to
  // compare live outside the repository, in RELAY_DESIGN_LAB_VARIANTS.
  designLab: {
    bootstrapPath: path.resolve(publicDir, '../test/fixtures/live-visual-bootstrap.js'),
    variantsDir: relayConfig.designLabVariantsDir,
  },
  songLyrics: {
    currentVideoId: () => {
      const { videoId } = youtubeTimeline.roomStatusPayload();
      return typeof videoId === 'string' ? videoId : null;
    },
    lookup: createSongLyricsLookup(),
  },
});
const wss = createRelayWebSocketServer(directSocketServer ? [server, directSocketServer] : server, {
  relayKey,
  heartbeatMs: HEARTBEAT_MS,
  statusDeflate: relayConfig.statusDeflate,
});
const {
  sendJson,
  broadcastJson,
  subscribeBroadcasts,
  retire: retireSocket,
  canClaimSocketRole,
  commitSocketRole,
} = createRelaySocketTransport(wss);
const monitorTransport = createMonitorSocketTransport(wss, {
  backlogBytes: MONITOR_BACKLOG_BYTES,
  unacknowledgedSamples: MONITOR_UNACKNOWLEDGED_SAMPLES,
  opusBacklogBytes: MONITOR_OPUS_BACKLOG_BYTES,
});
const infrastructureCapability = new InfrastructureCapabilityRuntime<RelaySocket>({
  key: relayConfig.infrastructureKey,
});
const playbackTransport = new PlaybackTransportRuntime<RelaySocket>({
  clients: () => Array.from(wss.clients, (client) => client as RelaySocket),
  isOpen: (socket) => socket.readyState === WebSocket.OPEN,
  send: (socket, payload) => sendJson(socket, payload),
  micIntentMs: PLAYBACK_MIC_INTENT_MS,
});
const participants = new ParticipantSession(PARTICIPANT_GRACE_MS);
const youtubeTimeline = new SongSession({ reportTravelTime: relayConfig.songReportTravelTime });
const roomSongCommands = new RoomSongCommandRuntime();

type TimelineStatus = {
  connected?: boolean;
  videoId?: string;
  state?: number;
  serverTime?: number;
  playbackRate?: number;
  transportEstimateMs?: number;
};

const webTransportMedia = new WebTransportMediaRuntime();
const songLevel = FIXED_SONG_LEVEL;
let lastMixHealthAt = 0;
let lastTelemetryTimelineBroadcastAtMs = Number.NEGATIVE_INFINITY;

const session = new AudioSession({
  sampleRate: MIX_SAMPLE_RATE,
  frameMs: MIX_FRAME_MS,
  prebufferMs: LIVE_MIX_PREBUFFER_MS,
  backingGain: LIVE_BACKING_GAIN,
  retentionMs: MIC_RETENTION_MS,
  // Sized by its hungriest reader rather than by the mixer, which needs almost
  // none of it. The probe analysis cannot run until the timeline covers its
  // whole search window, so anything it will look at has to survive that wait.
  backingRetentionMs: BACKING_RETENTION_MS,
  // Browser voice processing is off, and its high-pass with it.
  micLowCutHz: relayConfig.micLowCutHz,
  voiceCompressor: relayConfig.voiceCompressor,
  voiceReverb: relayConfig.voiceReverb,
  mixOutputLoudness: relayConfig.mixOutputLoudness
    ? {
        targetLufs: relayConfig.mixOutputTargetLufs,
        maxBoostDb: relayConfig.mixOutputMaxBoostDb,
        maxCutDb: relayConfig.mixOutputMaxCutDb,
        rateDbPerSecond: relayConfig.mixOutputRateDbPerSecond,
      }
    : null,
  duetAutoBalance: relayConfig.duetAutoBalance,
  ...(relayConfig.takeLateVoice ? { onLateVoice: (run) => takeLateVoice.accept(run) } : {}),
});
/** Voice that arrived too late for the room, for the Take; `RELAY_TAKE_LATE_VOICE=0` turns it off. */
const takeLateVoice = new TakeLateVoice({ sampleRate: MIX_SAMPLE_RATE, recorder: () => session.lateVoice });

/**
 * Diagnostics for the "Mic shows live but the room hears no voice" class. It
 * logs and feeds /statusz only; see MicAudibilityMonitor for why micPlayable
 * cannot see these shapes.
 */
const micAudibility = new MicAudibilityMonitor({ sampleRate: MIX_SAMPLE_RATE });
/** Holds a Mic probe while the capture is exact zeros (probe-silence-hold.ts). */
const probeSilenceHold = new ProbeSilenceHold();
/** Holds a Mic probe while the singer is speaking (probe-voice-hold.ts). */
const probeVoiceHold = new ProbeVoiceHold(relayConfig.probeVoiceHoldMs);
const micLevel = new MicLevelMonitor({ sampleRate: MIX_SAMPLE_RATE });
/**
 * A new Mic owner starts from the gain its own device last chose, sent with
 * its registration, so a handoff does not inherit the previous singer's.
 * The device keeps that choice, so a Relay restart does not forget it.
 */
const DEFAULT_MIC_GAIN_DB = session.micGainDb;
/** Diagnostic only: how far the phone capture clock drifts from the mix clock. */
const micClockDrift = new MicClockDriftEstimator();
/**
 * How much real time the phone's own Mic capture has lost. Confirmed loss is
 * what lets AudioSession fold a growing frontier correction into the timeline.
 */
const micCaptureDelivery = new MicCaptureDeliveryMonitor();
const micUplinkBacklog = new MicUplinkBacklog();
const productMic = new ProductMicSteadiness();
let micCaptureFallingBehind = false;
let reportedMicTimelineFolds = 0;
let reportedMicTimelineUnfolds = 0;
let micAudibilityReceiverBaseline: ReturnType<MicRuntime['receiverStats']> = null;

// Read here rather than beside the other calibration constants because the
// Take quality policy needs it too: it is the line between the mixer's own
// hysteresis and a correction a recording actually blocked.
const BOOT_DELTA_REAPPLY_MS = relayConfig.calibrationDeltaReapplyMs;

const takeController = new TakeController({
  directory: takeDir,
  sampleRate: MIX_SAMPLE_RATE,
  timingDivergenceToleranceMs: BOOT_DELTA_REAPPLY_MS,
  patchesFor: async (takeId) => (await takeLateVoice.patchesFor(takeId)).mix,
  onChange: (status) => broadcastJson(takeStatusMessage(status)),
});
/**
 * Take status as sent to pages: with this server's wall clock, against which
 * a page measures a recording's elapsed time (`take.startedAtMs` is on the
 * same clock), so a phone's own clock being off does not show in it. Each
 * recording also says where its voice and music download apart, or null.
 */
function takeStatusMessage(status = takeController.statusPayload()) {
  const history = status.history.map((item) => ({ ...item, tracks: takeStems.tracksFor(item.takeId) }));
  return { ...status, history, serverNowMs: Date.now() };
}
/** Voice and song stems beside each Take, to analyse and to download; `RELAY_TAKE_STEMS=0` turns them off. */
const takeStems = new TakeStemRecorder({
  takeDir,
  sampleRate: MIX_SAMPLE_RATE,
  voicePatchesFor: async (takeId) => (await takeLateVoice.patchesFor(takeId)).voice,
  onTracksChange: () => broadcastJson(takeStatusMessage()),
});

const logBackingFollow = (event: Record<string, unknown>) => console.log('[backing-follow]', JSON.stringify(event));
/** The song's gain follows the voice (`RELAY_BACKING_FOLLOWS_VOICE=1`); null leaves the fixed song gain alone. */
const backingFollow = relayConfig.backingFollowsVoice
  ? new BackingFollow({
      targetDb: relayConfig.backingFollowTargetDb,
      maxCutDb: relayConfig.backingFollowMaxCutDb,
      maxBoostDb: relayConfig.backingFollowMaxBoostDb,
      rateDbPerSecond: relayConfig.backingFollowRateDbPerSecond,
      baseSongGainDb: 20 * Math.log10(LIVE_BACKING_GAIN),
    })
  : null;
const youtubeLoudness = backingFollow && relayConfig.backingFollowYoutubeLoudness
  ? new YoutubeLoudness({ cacheFile: path.join(takeDir, 'balance', 'youtube-loudness.json'), log: logBackingFollow })
  : null;
const voiceLoudnessMemory = backingFollow
  ? new VoiceLoudnessMemory({ file: path.join(takeDir, 'balance', 'voices.json'), log: logBackingFollow })
  : null;

const sourceRuntime = new SourceRuntime<RelaySocket>({
  isConnected: (socket) => socket.readyState === WebSocket.OPEN,
});
const AUTO_CALIBRATE = relayConfig.autoCalibrate;
const AUTO_CALIBRATION_RETRY_MS = relayConfig.autoCalibrationRetryMs;
const CALIBRATION_AGREEMENT = relayConfig.calibrationAgreement;
const CALIBRATION_TOLERANCE_MS = relayConfig.calibrationToleranceMs;
const CALIBRATION_PROVISIONAL_CONFIDENCE = relayConfig.calibrationProvisionalConfidence;
const CALIBRATION_MAX_LAG_MS = relayConfig.calibrationMaxLagMs;
const CONTENT_VALIDATION_ENABLED = relayConfig.contentValidation;
const CONTENT_VALIDATION_INTERVAL_MS = relayConfig.contentValidationIntervalMs;
const CONTENT_VALIDATION_RETRY_MS = relayConfig.contentValidationRetryMs;
const CONTENT_VALIDATION_DEVIATION_MS = relayConfig.contentValidationDeviationMs;
const timingRuntime = new TimingRuntime({
  autoCalibrationRetryMs: AUTO_CALIBRATION_RETRY_MS,
});

const PROBE_CALIBRATE = relayConfig.probeCalibrate;
const PROBE_RETRY_MS = relayConfig.probeRetryMs;
const PROBE_LEAD_MS = relayConfig.probeLeadMs;
const PROBE_MIN_CORRELATION = relayConfig.probeMinCorrelation;
const PROBE_DEBUG = relayConfig.probeDebug;
const PROBE_REPLY_TIMEOUT_MS = relayConfig.probeReplyTimeoutMs;
const PROBE_MAX_ATTEMPTS = relayConfig.probeMaxAttempts;
/**
 * Long enough for the probe to play, be captured and reach the server.
 *
 * Derived from the search window rather than set independently: the analysis
 * cannot run until the timeline has covered its whole window, so a timeout
 * shorter than that rejects every probe before it is even looked at. Raising
 * `RELAY_CALIBRATION_PROBE_SEARCH_MARGIN_MS` to 10 s did exactly that, and the
 * only symptom was every leg reporting `analysis dropped ... timedOut=true`.
 */
const PROBE_ANALYSIS_TIMEOUT_MS = Math.max(
  relayConfig.probeAnalysisTimeoutMs,
  PROBE_SEARCH_MARGIN_MS + PROBE_REFERENCE_MS + 5_000,
);
/**
 * The Robot route's own boot probe leg (Robot plays → Robot capture), kept
 * apart from whoever sings: the main Mic's calibration is cleared when the
 * Mic changes hands, but this holds until the backing capture restarts. The
 * second Mic's test tone is measured against it.
 */
let robotBackingPath: { latencyMs: number; backingGeneration: number | null } | null = null;
function robotBackingLatencyMs() {
  return robotBackingPath && robotBackingPath.backingGeneration === session.backingGeneration
    ? robotBackingPath.latencyMs : null;
}
function keepRobotBackingPath(latencyMs: number) {
  robotBackingPath = { latencyMs, backingGeneration: session.backingGeneration };
}

/** The second singer (docs/CHOIR.md); null with Choir off. */
const choir = relayConfig.choir ? new ChoirRuntime({
  session,
  contentMinConfidence: relayConfig.calibrationProvisionalConfidence,
  probe: {
    leadMs: PROBE_LEAD_MS,
    searchMarginMs: PROBE_SEARCH_MARGIN_MS,
    minCorrelation: PROBE_MIN_CORRELATION,
    replyTimeoutMs: PROBE_REPLY_TIMEOUT_MS,
    analysisTimeoutMs: PROBE_ANALYSIS_TIMEOUT_MS,
  },
  opusAllowed: relayConfig.micOpusTrial,
  mic: {
    ownerId: () => participants.micOwnerId,
    mediaOwnerId: () => micRuntime.mediaOwnerId,
    controlConnected: () => micRuntime.controlConnected(),
  },
  participantConnected: (id) => participants.participant(id)?.connected === true,
  nickname: (id) => participants.participant(id)?.nickname ?? null,
  logLabel: participantLogLabel,
  send: sendJson,
  isInfrastructure: (socket) => infrastructureCapability.authenticated(socket),
  song: {
    room: (nowMs) => youtubeTimeline.roomStatusPayload(nowMs) as Record<string, unknown>,
    videoId: (nowMs) => {
      const videoId = (youtubeTimeline.statusPayload(nowMs) as Record<string, unknown>).videoId;
      return typeof videoId === 'string' ? videoId : null;
    },
    playing: roomSongPlaying,
    playbackRate: currentPlaybackRate,
  },
  audibleProbeBlockReason: () => takeIsActive() ? 'take-active' : !bootProbe.idle ? 'calibration-active' : null,
  robot: {
    // Never across the boot probe's own Robot request: the Robot page answers
    // one request at a time.
    available: () => backingRuntime.isRobot && sourceRuntime.connected()
      && sourceRuntime.socket !== null && bootProbe.idle,
    cancelProbe: (requestId) => {
      if (sourceRuntime.socket) sendJson(sourceRuntime.socket, { type: 'choir-probe-retired', requestId });
    },
    playProbe: (request) => {
      if (!sourceRuntime.socket) return false;
      sendJson(sourceRuntime.socket, { type: 'play-calibration-probe', target: 'backing', owner: 'choir', ...request });
      return true;
    },
    backingLatencyMs: robotBackingLatencyMs,
    keepBackingPath: keepRobotBackingPath,
    playerOffsetMs: currentDeltaMs,
  },
  productStatusChanged: () => broadcastProductStatus(),
  requestedGainDb: requestedMicGainDb,
}) : null;

const ROBOT_OFFSET_FRESH_MS = 2_000;
const ROBOT_OFFSET_WINDOW_MS = relayConfig.robotOffsetWindowMs;
// robot-player-offset is a residual tracking measurement, not an arbitrary
// media-position gap. Source seeks at 450 ms; keep a generous server-side
// sanity fence so a bootstrap gap can never become timing authority.
const ROBOT_PLAYER_OFFSET_MAX_ABS_MS = 5_000;
const robotPlayerOffset = new RobotPlayerOffsetTracker({
  freshForMs: ROBOT_OFFSET_FRESH_MS,
  windowMs: ROBOT_OFFSET_WINDOW_MS,
  maxAbsOffsetMs: 450,
  settleMs: relayConfig.robotOffsetSettleMs,
});
const robotContentTimeline = new RobotContentTimelineMapper({
  sampleRate: MIX_SAMPLE_RATE,
  freshForMs: ROBOT_OFFSET_FRESH_MS,
});
const ROBOT_CONTENT_TRANSITION_HISTORY_SAMPLES = Math.round(MIX_SAMPLE_RATE * 3);
const ROBOT_CONTENT_TRANSITION_WINDOW_SAMPLES = Math.round(MIX_SAMPLE_RATE * 0.65);
const ROBOT_CONTENT_TRANSITION_LIFETIME_MS = relayConfig.robotContentTransitionLifetimeMs;
const ROBOT_CONTENT_TRANSITION_MAX_WINDOWS = relayConfig.robotContentTransitionMaxWindows;
const ROBOT_CONTENT_TRANSITION_MAX_WORKER_FAILURES = relayConfig.robotContentTransitionMaxWorkerFailures;
const ROBOT_CONTENT_TRANSITION_BOUNDS_CONFIG = {
  lifetimeMs: ROBOT_CONTENT_TRANSITION_LIFETIME_MS,
  maxWindows: ROBOT_CONTENT_TRANSITION_MAX_WINDOWS,
  maxWorkerFailures: ROBOT_CONTENT_TRANSITION_MAX_WORKER_FAILURES,
};

type RobotContentTransitionCommitPlan = {
  context: CalibrationContext;
  boundarySample: number;
  discardWorkingEvidence: boolean;
  confirmedPreChunks: Array<{ start: number; samples: Int16Array }>;
  postChunks: Array<{ start: number; samples: Int16Array }>;
};

/**
 * Applies a Robot content-transition plan that RobotContentTransitionRuntime
 * has already accepted. Returns false when the timeline refuses the boundary.
 */
function commitRobotContentTransition(plan: RobotContentTransitionCommitPlan, nowMs: number) {
  if (!robotContentTimeline.noteBackingBoundary(plan.boundarySample, plan.context, nowMs)) return false;

  if (plan.discardWorkingEvidence) {
    choir?.robotContentTransition();
    calibration.restartWorkingEvidence(nowMs);
    if (contentCalibrationValidator.collecting) contentCalibrationValidator.cancel(nowMs);
  }

  for (const chunk of plan.confirmedPreChunks) {
    feedContentBackingEvidence(chunk.samples, chunk.start, nowMs);
  }
  for (const chunk of plan.postChunks) {
    const mapped = robotContentTimeline.mapBackingStart(chunk.start, plan.context, nowMs);
    if (mapped !== null) feedContentBackingEvidence(chunk.samples, mapped, nowMs);
  }
  return true;
}

const robotContentTransitionRuntime = new RobotContentTransitionRuntime({
  sampleRate: MIX_SAMPLE_RATE,
  historySamples: ROBOT_CONTENT_TRANSITION_HISTORY_SAMPLES,
  windowSamples: ROBOT_CONTENT_TRANSITION_WINDOW_SAMPLES,
  maxLagMs: CALIBRATION_MAX_LAG_MS,
  maxEvidenceGapMs: MAX_CAPTURE_GAP_MS,
  toleranceMs: CALIBRATION_TOLERANCE_MS,
  retentionSamples: BACKING_RETENTION_MS * MIX_SAMPLE_RATE / 1_000,
  bounds: ROBOT_CONTENT_TRANSITION_BOUNDS_CONFIG,
  host: {
    context: calibrationContext,
    currentDeltaMs: () => robotContentTimeline.currentDeltaMs,
    backingTotalSamples: () => session.backingTotalSamples,
    micTotalSamples: () => session.micTotalSamples,
    readBacking: (start, length) => session.readBacking(start, length),
    readMic: (start, length) => session.readMic(start, length),
    readBackingEvidence: (start, length) => session.readBackingEvidence(start, length),
    readMicEvidence: (start, length) => session.readMicEvidence(start, length),
    transitionEvidence: (maxSamples) => calibration.transitionEvidence(maxSamples),
    commit: (plan, nowMs) => commitRobotContentTransition(plan, nowMs),
    onDegraded: (status) => {
      console.warn(
        '[robot-content-transition] degraded fail-closed:'
        + ` reason=${status.degradedReason ?? 'unknown'}`
        + ` windows=${status.windowsStarted}/${status.maxWindows}`
        + ` workerFailures=${status.workerFailures}/${status.maxWorkerFailures}`
        + ` ageMs=${status.ageMs}`,
      );
      // A verifying transition may temporarily pause an existing content
      // collection while its backing PCM is quarantined. Once the verifier
      // degrades, however, there is no commit that can ever release that PCM.
      // Tear down both halves of that failed transaction: leaving the runtime
      // degraded *or* the mapper awaiting a boundary would keep content
      // evidence quarantined forever. A fresh Robot delta can then establish a
      // new bootstrap mapping, while the source-generation bump makes the old
      // reference-frame calibration fail closed.
      revokeRobotContentMapping({
        reason: 'Robot backing content mapping could not be verified.'
          + ' Rebuilding the Robot content mapping before calibration retries.',
      });
    },
  },
});

const STREAM_LIVE_MS = 1_000;
const COLLECTION_SILENCE_GRACE_MS = 1_500;

const backingRuntime = new BackingRuntime<RelaySocket>({
  graceMs: BACKING_GRACE_MS,
  isConnected: (socket) => socket.readyState === WebSocket.OPEN,
  onGraceExpired: expireBackingGrace,
});

const micRuntime = new MicRuntime({
  audioTransportConfig: AUDIO_TRANSPORT_CONFIG,
  firstFrameTimeoutMs: MIC_FIRST_FRAME_TIMEOUT_MS,
  streamLiveMs: STREAM_LIVE_MS,
  createDirectMediaTicket: () => webTransportMedia.createTicket(),
  directMediaConnected: (ticket) => webTransportMedia.hasSession(ticket),
  offerDirectMedia: (ticket) => webTransportMedia.offer(ticket),
  sendDirectMedia: (ticket, bytes) => webTransportMedia.sendDatagram(ticket, bytes),
});

const micTransportGrace = new MicTransportGraceRuntime({
  graceMs: MIC_TRANSPORT_GRACE_MS,
  onExpired: expireMicTransportGrace,
});

function noteMicFrame(nowMs: number, frame: PcmFrame) {
  micRuntime.noteFrame(nowMs, frame);
}

function micFlowObserved() {
  return micRuntime.flowObserved();
}

function micStartupTimedOut(nowMs = performance.now()) {
  return micRuntime.startupTimedOut(nowMs);
}

function micStreaming(nowMs = performance.now()) {
  return micRuntime.streaming(nowMs);
}

function backingStreaming(nowMs = performance.now()) {
  return backingRuntime.streaming(nowMs, STREAM_LIVE_MS);
}

/**
 * Packet freshness answers whether transport is moving. Product/calibration
 * freshness additionally requires the live mixer frontier to have caught up:
 * stale queued PCM can arrive continuously while the emitted frame is silence.
 */
function micPlayable(nowMs = performance.now()) {
  return micStreaming(nowMs) && session.micPlayable;
}

function backingPlayable(nowMs = performance.now()) {
  return backingStreaming(nowMs) && session.backingPlayable;
}

function bothStreamsFlowing(nowMs: number) {
  return silentSides(nowMs).length === 0;
}

function silentSides(nowMs: number) {
  const silent: string[] = [];
  if (!micPlayable(nowMs)) silent.push('microphone');
  if (!backingPlayable(nowMs)) silent.push('desktop capture');
  return silent;
}

function webTransportMicConnected() {
  return micRuntime.directMediaConnected();
}

function micMediaConnected() {
  return micRuntime.connected();
}

/** Where Mic audio is arriving, for status and logs (MicRuntime.mediaArrivalPath). */
function micMediaPath(nowMs = performance.now()) {
  return micRuntime.mediaArrivalPath(nowMs);
}

function clearMicMediaAuthority() {
  micRuntime.clearMediaAuthority(performance.now());
  session.setMicExpected(false);
  // Premixed belongs to the capture that declared it.
  session.setMicPremixed(false);
  localFileTitle = null;
  localFilePlaying = false;
  // An audibility or level verdict belongs to one capture, never to the next singer.
  resetMicAudibility();
  micLevel.reset();
}

function expireMicTransportGrace(expectedOwnerId: string) {
  if (participants.micOwnerId !== expectedOwnerId) return;
  if (
    micRuntime.controlConnected()
    && micRuntime.publisher?.participantId === expectedOwnerId
  ) return;

  const directMediaStillFlowing = micRuntime.mediaOwnerId === expectedOwnerId
    && webTransportMicConnected()
    && micStreaming(performance.now());
  console.log('[mic-transport]', JSON.stringify({
    event: directMediaStillFlowing ? 'grace-extended' : 'grace-expired',
    participant: participantLogLabel(expectedOwnerId),
  }));
  if (directMediaStillFlowing) {
    // Control-plane loss must not revoke a Mic whose independent media plane
    // is still carrying the same capture. Keep checking until control returns
    // or the direct media path actually stops carrying fresh PCM.
    micTransportGrace.schedule(expectedOwnerId);
    return;
  }

  const released = participants.releaseMic(expectedOwnerId, 'transport-expired');
  if (!released.ok) return;
  clearMicMediaAuthority();
  applyMicOwnerEffects(released.effects);
  // A backing grace that expired while this one was pending kept the room
  // voice-only for this singer. With the singer gone too, nothing is left.
  maybeStopLiveSourceWhenUnarmed();
  broadcastSessionStatus();
}

/**
 * The Mic control socket closed. The lease owner keeps the microphone for
 * the transport grace, so a reconnect continues the same capture; any other
 * publisher (one whose lease already went) gives up its media at once.
 *
 * Returns whether the socket was the Mic publisher.
 */
function micControlClosed(socket: RelaySocket, closeCode?: number) {
  if (!micRuntime.isPublisher(socket)) return false;

  takeController.noteQualityEvent('mic-transport-disconnected');
  const reconnectingOwnerId = socket.participantId
    && participants.micOwnerId === socket.participantId
    ? socket.participantId
    : null;
  micRuntime.detachPublisher(socket);
  console.log('[mic-transport]', JSON.stringify(micControlClosedRecord({
    participant: socket.participantId ? participantLogLabel(socket.participantId) : null,
    closeCode,
    held: reconnectingOwnerId !== null,
    graceMs: MIC_TRANSPORT_GRACE_MS,
    directMedia: webTransportMicConnected(),
  })));

  if (reconnectingOwnerId) {
    // The control plane may reconnect while an independent HTTP/3 media
    // session is still carrying the same capture. Keep the capture and
    // sample rate authoritative until the existing grace expires.
    session.setMicExpected(webTransportMicConnected());
    micTransportGrace.schedule(reconnectingOwnerId);
  } else {
    clearMicMediaAuthority();
    maybeStopLiveSourceWhenUnarmed();
  }

  calibrationCoordinator.interruptContent('Microphone disconnected during calibration.', performance.now());
  broadcastStatus();
  return true;
}

/**
 * Applies a Mic release that ParticipantSession has already committed.
 *
 * Keeps the order an explicit release has always had: the Take records the
 * owner change and the transport grace is cancelled, then the released
 * owner's transport is cleaned, exactly once, then timing is invalidated. A
 * release whose effects skip timing invalidation still gets its transport
 * cleaned.
 */
function releaseMicLease(
  socket: RelaySocket,
  participantId: string,
  effects: Parameters<typeof applyMicOwnerTransitionEffects>[0],
) {
  let transportCleaned = false;
  const cleanReleasedTransport = () => {
    if (transportCleaned) return;
    transportCleaned = true;
    if (micRuntime.publisher?.participantId === participantId) {
      revokePublisherTransport('You released the microphone.');
    } else if (micRuntime.mediaOwnerId === participantId) {
      clearMicMediaAuthority();
    }
  };

  applyMicOwnerEffects(effects, performance.now(), {
    afterQualityEvent: () => micTransportGrace.cancel(),
    beforeTimingInvalidation: cleanReleasedTransport,
  });
  cleanReleasedTransport();
  // The publisher is detached here, so its socket closing later is no
  // longer a Mic close: a voice-only room has to stop on the release itself.
  maybeStopLiveSourceWhenUnarmed();
  broadcastSessionStatus();
  sendJson(socket, { type: 'mic-released' });
}

function calibrationContext(): CalibrationContext {
  return {
    sessionGeneration: session.generation,
    micGeneration: session.micGeneration,
    backingGeneration: session.backingGeneration,
    micSourceRate: micRuntime.sampleRate,
    backingSourceRate: backingRuntime.sampleRate,
    sourceGeneration: sourceRuntime.generation,
  };
}

/**
 * Whether this room's backing and Source are the Robot pair.
 *
 * A physical fact about the topology, and deliberately nothing else. Turning
 * off a *strategy* cannot make a Robot stop being a Robot: content authority,
 * mapping readiness and Robot Take quality semantics all describe the route
 * that exists, not the measurement anyone happens to prefer. Reading a
 * strategy flag for those made `RELAY_CALIBRATION_PROBE=0` silently retire the
 * Robot content mapping and report `robotRoute: false` for a room plainly on
 * one - see docs/ARCHITECTURE_BOUNDARIES.md section 7.
 */
function robotRouteActive() {
  return backingRuntime.isRobot || sourceRuntime.connected();
}

/**
 * Whether the boot probe is the strategy a *new* measurement would use here.
 *
 * Route AND configuration: the audible probe is opt-out, so this is the only
 * question `RELAY_CALIBRATION_PROBE` is allowed to answer.
 */
function robotProbeTimingActive() {
  return PROBE_CALIBRATE && robotRouteActive();
}

/** The current Robot route has spent its bounded probe attempts. */
function probeCalibrationExhausted(nowMs = performance.now()) {
  return robotProbeTimingActive() && probeStatus(nowMs).error !== null;
}

/**
 * Whether the bounded boot probe has stopped being the preferred strategy.
 *
 * Boot probe is a fast baseline, not the terminal strategy, so the question
 * every content gate needs to ask is "has boot finished?", not "has boot
 * failed?". It finishes either way: by producing a usable path baseline for the
 * current capture context, or by spending its bounded attempts. Only *before*
 * that must content calibration wait its turn.
 *
 * Asking the failure question instead is what left content permanently
 * un-appliable and drift validation permanently unarmed on a successful boot:
 * a probe that succeeds never reports an error, so a gate keyed on error stays
 * shut forever.
 */
function bootProbeSettled(nowMs = performance.now()) {
  if (!robotProbeTimingActive()) return true;
  if (probeCalibrationExhausted(nowMs)) return true;
  if (probeTakeStandIn.active(bootProbeContext())) return true;
  return bootProbe.pathDifferenceMs !== null
    && bootProbe.completedContextMatches(bootProbeContext());
}

/** A Take keeps the chime from being played; content goes ahead without it. */
const probeTakeStandIn = new ProbeTakeStandIn();

function observeProbeTakeStandIn(nowMs: number) {
  const context = bootProbeContext();
  probeTakeStandIn.observe({
    context,
    takeActive: takeIsActive(),
    probeIdle: bootProbe.idle,
    probeFinished: probeCalibrationExhausted(nowMs)
      || (bootProbe.pathDifferenceMs !== null && bootProbe.completedContextMatches(context)),
    contentCollecting: calibration.collecting,
    contentConfirmed: calibration.confirmedResult !== null && appliedCalibrationKind() === 'content'
      && !calibration.transactionActive && !calibrationIsStale(),
    hasResult: calibration.result !== null,
  });
}

function robotContentFallbackPrimingActive(nowMs = performance.now()) {
  if (
    !AUTO_CALIBRATE
    || !robotProbeTimingActive()
    || bootProbeSettled(nowMs)
    || !robotContentEvidenceMappingReady(nowMs)
  ) return false;
  const timeline = currentTimelineStatus(nowMs);
  return Boolean(timeline.connected) && Number(timeline.state) === 1;
}

function robotDeltaIsFresh(nowMs = performance.now()) {
  return sourceRuntime.connected()
    && robotPlayerOffset.settled
    && robotPlayerOffset.offsetMs(nowMs) !== null
    && robotPlayerOffset.isFresh(nowMs);
}

/**
 * Whether the Robot has reported a player offset at all in the current mapping.
 *
 * The discriminator between a heartbeat that has gone quiet and one that never
 * started. Every path that genuinely invalidates the mapping resets the
 * tracker, so "something was reported since the last reset" is exactly "the
 * applied total already carries a player-relative term measured in this
 * mapping".
 */
/**
 * The room's playback rate, as the mixer must read it.
 *
 * The single source for every media-to-wall conversion in the timing domain.
 * A room with no Song, or one whose Source has not reported yet, is 1x by
 * definition: there is no media clock running at any other speed.
 */
function currentPlaybackRate(nowMs = performance.now()) {
  const rate = Number(currentTimelineStatus(nowMs).playbackRate);
  return Number.isFinite(rate) && rate > 0 ? rate : 1;
}

function robotDeltaEverEstablished() {
  // A run that has not settled has granted nothing to hold on to.
  return robotPlayerOffset.settled && Number.isFinite(robotPlayerOffset.lastReportedAtMs);
}

function robotContentMappingReady(nowMs = performance.now()) {
  if (!robotRouteActive()) return true;
  return sourceRuntime.connected()
    && robotContentTimeline.isReady(calibrationContext(), nowMs);
}

// A fresh timeline can still be intentionally withholding backing PCM while a
// follower correction waits for its capture/content boundary. That mapping is
// safe for the already-applied live authority (which keeps using committed
// content), but it is not usable as new correlation evidence: mapBackingStart()
// will return null until the boundary is committed.
function robotContentEvidenceMappingReady(nowMs = performance.now()) {
  if (!robotContentMappingReady(nowMs)) return false;
  return !robotContentTimeline.needsBackingBoundary(calibrationContext());
}

function mappedContentBackingStart(startSample: number, nowMs = performance.now()) {
  if (!backingRuntime.isRobot) return startSample;
  return robotContentTimeline.mapBackingStart(startSample, calibrationContext(), nowMs);
}

/**
 * Whether a concrete Robot follower seek may preserve the existing content
 * mapping rather than becoming a destructive bootstrap remap.
 *
 * Confirmed content authority is sufficient even while a prior correction is
 * still waiting for its PCM boundary: repeated finite corrections intentionally
 * carry that proven pre-seek reference forward. Before first promotion, an
 * in-flight content collection may also preserve a small correction when it
 * already owns enough common pre-seek PCM to launch the anchor worker
 * immediately. With neither source of evidence, preservation would recreate
 * the windows=0 catch-22, so the seek must reset mapping instead.
 */
function robotFollowerSeekMayPreserveMapping(nowMs = performance.now()) {
  if (!backingRuntime.isRobot && !sourceRuntime.connected()) return true;
  const context = calibrationContext();
  if (!sourceRuntime.connected() || !robotContentTimeline.isReady(context, nowMs)) return false;

  const confirmedContentAuthority = appliedCalibrationKind() === 'content'
    && calibration.confirmedResult !== null
    && !calibrationIsStale();
  if (confirmedContentAuthority) return true;

  if (timingRuntime.calibrationKind !== 'content' || !calibration.collecting) return false;
  // Preserving is only safe against evidence the correlator could actually use.
  // Anything worse falls through to a clean destructive remap, which recovers,
  // rather than to a doomed anchor worker, which does not.
  return robotContentAnchorEvidenceUsable(
    calibration.transitionEvidence(ROBOT_CONTENT_TRANSITION_HISTORY_SAMPLES),
    MIX_SAMPLE_RATE,
    MAX_CAPTURE_GAP_MS,
  );
}

/**
 * Retires the whole Robot content-transition transaction.
 *
 * This is intentionally stronger than `clearPendingBoundary()`: lifecycle
 * discontinuities must abort any anchor/compare worker and discard quarantined
 * transition state, not merely forget an outstanding sample-boundary request.
 */
function clearRobotContentTransition() {
  robotContentTransitionRuntime.clear();
}

/**
 * The single way to revoke Robot content mapping.
 *
 * This used to be an open-coded checklist repeated at every event that could
 * invalidate the mapping, and no two copies cleared the same subset - which is
 * why fixing one path kept leaving the others holding state that had just been
 * proven wrong. `reason` is what an in-flight calibration reports when it
 * cannot survive the revocation; anything else that later needs to differ per
 * caller belongs in an option here, not in which lines somebody remembered to
 * write at the call site.
 */
function revokeRobotContentMapping({ reason }: { reason: string }) {
  robotPlayerOffset.reset();
  robotContentTimeline.reset();
  clearRobotContentTransition();

  // Clearing the current mapping is not enough: the reference frame itself
  // is void. The Source generation must advance before old content evidence
  // can become eligible again, otherwise a previously confirmed result can
  // still match the live context and be re-applied after a fresh delta.
  sourceRuntime.invalidateMapping();

  calibrationCoordinator.mappingRevoked(reason);
}

/**
 * Retires a Robot content mapping the room's playback rate has invalidated.
 *
 * The mapper folds media-time player deltas into a wall-time reference frame,
 * so the rate is part of the mapping, not a parameter of reading it. Every
 * delta already folded in was converted at the old rate; nothing can be
 * rescaled in place. That makes a rate change the same class of event as a
 * destructive seek, and it takes the same single revocation transaction.
 *
 * Boot-probe authority deliberately survives: a measured pipeline latency is
 * wall time and says nothing about how fast the song is playing.
 * `CalibrationAlignment.reapplyBoot()` folds the delta back in at the new rate.
 */
function revokeContentMappingOnRateChange(playbackRate: unknown) {
  const rate = Number(playbackRate);
  if (!Number.isFinite(rate) || rate <= 0) return false;
  if (robotContentTimeline.matchesPlaybackRate(rate)) return false;

  revokeRobotContentMapping({
    reason: 'The room changed playback rate during calibration.'
      + ' Rebuilding the Robot content mapping before calibration retries.',
  });
  return true;
}

function robotContentTransitionStatus(nowMs = performance.now()) {
  return robotContentTransitionRuntime.status(nowMs);
}

function sweepRobotContentTransition(nowMs: number) {
  return robotContentTransitionRuntime.sweep(nowMs);
}

function feedContentBackingEvidence(samples: Int16Array, start: number, nowMs: number) {
  if (samples.length === 0) return;
  if (robotContentFallbackPrimingActive(nowMs)) {
    calibration.primeBacking(samples, start);
  }
  calibration.observeBacking(samples, start);
  contentCalibrationValidator.observeBacking(samples, start);
}

function beginRobotContentTransition(
  fromMediaTime: number,
  toMediaTime: number,
  preDeltaMs: number,
  referenceDeltaMs: number,
  context: CalibrationContext,
  nowMs = performance.now(),
) {
  const confirmedReferenceLagMs = appliedCalibrationKind() === 'content'
    && !calibrationIsStale()
    ? calibration.confirmedResult?.micLagMs ?? null
    : null;
  robotContentTransitionRuntime.begin({
    fromMediaTime,
    toMediaTime,
    preDeltaMs,
    referenceDeltaMs,
    context,
    confirmedReferenceLagMs,
    playbackRate: currentPlaybackRate(nowMs),
  }, nowMs);
}

function reconcileRobotContentTransitionWithFreshDelta(
  context: CalibrationContext,
  nowMs = performance.now(),
) {
  const confirmedReferenceLagMs = appliedCalibrationKind() === 'content'
    && !calibrationIsStale()
    ? calibration.confirmedResult?.micLagMs ?? null
    : null;
  return robotContentTransitionRuntime.reconcileWithFreshDelta({
    context,
    committedDeltaMs: robotContentTimeline.committedDeltaMs,
    freshDeltaMs: robotContentTimeline.currentDeltaMs,
    referenceDeltaMs: robotContentTimeline.referenceDeltaMs,
    confirmedReferenceLagMs,
    playbackRate: currentPlaybackRate(nowMs),
  }, nowMs);
}

function noteRobotTransitionBackingFrame(
  frame: PcmFrame,
  samples: Int16Array,
  start: number,
  nowMs: number,
) {
  robotContentTransitionRuntime.noteBackingFrame({
    frameGeneration: frame.generation,
    firstSampleIndex: frame.firstSampleIndex,
    sourceSampleCount: Math.floor(frame.pcm.byteLength / 2),
    sourceSampleRate: backingRuntime.sampleRate,
    samples,
    start,
    backingTotalSamples: session.backingTotalSamples,
  }, nowMs);
}

function requestRobotBackingBoundary(nowMs = performance.now()) {
  const context = calibrationContext();
  if (!robotContentTimeline.needsBackingBoundary(context)) return false;
  if (!reconcileRobotContentTransitionWithFreshDelta(context, nowMs)) return false;
  const target = backingRuntime.socket;
  const backingGeneration = session.backingGeneration;
  if (
    !backingRuntime.isRobot
    || target?.readyState !== WebSocket.OPEN
    || backingGeneration === null
  ) return false;

  const request = robotContentTransitionRuntime.requestBackingBoundary(backingGeneration);
  if (request === null) return false;
  sendJson(target, {
    type: 'backing-sample-boundary-request',
    requestId: request.requestId,
  });
  return true;
}

const contentCalibration = new ContentCalibrationCoordinator({
  automatic: AUTO_CALIBRATE,
  measurement: {
    sampleRate: MIX_SAMPLE_RATE,
    durationMs: TIMING_CALIBRATION_MS,
    timeoutMs: TIMING_CALIBRATION_TIMEOUT_MS,
    context: calibrationContext,
    agreementWindows: CALIBRATION_AGREEMENT,
    agreementToleranceMs: CALIBRATION_TOLERANCE_MS,
    provisionalConfidence: CALIBRATION_PROVISIONAL_CONFIDENCE,
    maxLagMs: CALIBRATION_MAX_LAG_MS,
    analyze: analyzeTimingCalibrationInWorker,
  },
  validation: {
    sampleRate: MIX_SAMPLE_RATE,
    durationMs: TIMING_CALIBRATION_MS,
    timeoutMs: TIMING_CALIBRATION_TIMEOUT_MS,
    intervalMs: CONTENT_VALIDATION_INTERVAL_MS,
    retryMs: CONTENT_VALIDATION_RETRY_MS,
    deviationThresholdMs: CONTENT_VALIDATION_DEVIATION_MS,
    agreementToleranceMs: CALIBRATION_TOLERANCE_MS,
    enabled: CONTENT_VALIDATION_ENABLED,
    maxLagMs: CALIBRATION_MAX_LAG_MS,
    analyze: analyzeTimingCalibrationInWorker,
  },
}, {
  timing: timingRuntime,
  authority: {
    kind: appliedCalibrationKind,
    stale: calibrationIsStale,
    apply: syncAppliedCalibration,
  },
  route: {
    robotActive: robotRouteActive,
    bootSettled: bootProbeSettled,
    bootExhausted: probeCalibrationExhausted,
    evidenceMappingReady: robotContentEvidenceMappingReady,
    bootReclaimPending: (nowMs) => calibrationAlignment.bootReclaimPending(nowMs),
  },
  media: {
    active: () => session.active,
    backingConnected: () => backingRuntime.connected(),
    micControlConnected: () => micRuntime.controlConnected(),
    streamsFlowing: bothStreamsFlowing,
    timeline: currentTimelineStatus,
    noteMicMeasured: () => session.noteMicCalibrationMeasured(),
  },
  timingChanged: () => broadcastJson(timingCalibrationStatusPayload()),
  sourceChanged: () => broadcastJson(sourceStatusPayload()),
});
const calibration = contentCalibration.measurement;
const contentCalibrationValidator = contentCalibration.validation;

const bootProbe = new BootProbeCoordinator({
  sampleRate: MIX_SAMPLE_RATE,
  maxAttempts: PROBE_MAX_ATTEMPTS,
  retryMs: PROBE_RETRY_MS,
  leadMs: PROBE_LEAD_MS,
  searchMarginMs: PROBE_SEARCH_MARGIN_MS,
  minCorrelation: PROBE_MIN_CORRELATION,
  replyTimeoutMs: PROBE_REPLY_TIMEOUT_MS,
  analysisTimeoutMs: PROBE_ANALYSIS_TIMEOUT_MS,
  debug: PROBE_DEBUG,
  pageClockWaitMs: relayConfig.probePageClockWaitMs,
}, {
  audio: session,
  calibration,
  timing: timingRuntime,
  context: bootProbeContext,
  sourceRate: (target) => target === 'mic' ? micRuntime.sampleRate : backingRuntime.sampleRate,
  enabled: robotProbeTimingActive,
  audibleProbeBlocked: () => takeIsActive() || choir?.probeRunning === true
    || probeTakeStandIn.active(bootProbeContext()),
  calibrationStale: calibrationIsStale,
  robotRouteActive,
  topology: () => ({ backingIsRobot: backingRuntime.isRobot, robotSourceConnected: sourceRuntime.connected() }),
  pathReady: (target, nowMs) => target === 'mic'
    ? micRuntime.controlConnected() && micPlayable(nowMs) && !probeSilenceHold.holds(nowMs)
      && !probeWaitsForPause(nowMs)
    : backingRuntime.connected() && backingPlayable(nowMs) && sourceRuntime.connected(),
  deltaMs: currentDeltaMs,
  playbackRate: currentPlaybackRate,
  // The singer's page plays both the song and the probe: its playback reports
  // already tell the room clock how its clock sits against the server's.
  micPageClockOffsetMs: (nowMs) => {
    const clock = youtubeTimeline.leaderPageClock(nowMs);
    return clock && clock.participantId === participants.micOwnerId ? clock.offsetMs : null;
  },
  micPageClockExpected: () => {
    const owner = participants.micOwnerId;
    return owner !== null && (youtubeTimeline.leaderIdentity()?.participantId === owner
      || youtubeTimeline.handoffTarget()?.participantId === owner);
  },
  sendClockMs: () => performance.now(),
  send: (target, request) => {
    if (target === 'mic') {
      const waitedMs = probeVoiceHold.waitedMs(performance.now());
      if (PROBE_DEBUG && waitedMs > 0) console.log(`[probe] mic waited ${Math.round(waitedMs)} ms for a pause`);
      probeVoiceHold.reset();
    }
    const socket = target === 'mic' ? micRuntime.publisher : sourceRuntime.socket;
    if (socket) sendJson(socket, request);
  },
  changed: () => broadcastJson(timingCalibrationStatusPayload()),
  onBackingMeasured: keepRobotBackingPath,
});

const calibrationAlignment = new CalibrationAlignment(BOOT_DELTA_REAPPLY_MS, {
  measurement: calibration,
  audio: session,
  timing: timingRuntime,
  probe: bootProbe,
  context: calibrationContext,
  probeContext: bootProbeContext,
  route: {
    robotActive: robotRouteActive,
    probeTimingActive: robotProbeTimingActive,
    bootSettled: bootProbeSettled,
    sourceConnected: () => sourceRuntime.connected(),
  },
  mapping: {
    roomHasSong,
    deltaFresh: robotDeltaIsFresh,
    deltaEverEstablished: robotDeltaEverEstablished,
    contentReady: robotContentMappingReady,
    deltaMs: currentDeltaMs,
    playbackRate: currentPlaybackRate,
    contentLiveLag: (referenceLagMs, nowMs) => robotContentTimeline.liveLagMs(
      referenceLagMs, calibrationContext(), nowMs,
    ),
  },
  bootReapplied: (reason, previousMs, nextMs) => {
    if (!PROBE_DEBUG) return;
    const why = reason === 'reclaim' ? 'reclaimed by boot baseline'
      : reason === 'new-result' ? 'new result applied' : 'delta moved';
    console.log(`[probe] ${why}; advanceMs ${previousMs?.toFixed(0) ?? 'none'} -> ${nextMs.toFixed(0)}`);
  },
});

const calibrationCoordinator = new CalibrationCoordinator(COLLECTION_SILENCE_GRACE_MS, {
  content: contentCalibration,
  probe: bootProbe,
  timing: timingRuntime,
  route: {
    robotActive: robotRouteActive,
    bootSettled: bootProbeSettled,
    sweepContentTransition: sweepRobotContentTransition,
  },
  alignment: {
    apply: syncAppliedCalibration,
    reapplyBoot: maybeReapplyBootCalibration,
    sessionStopped: () => calibrationAlignment.sessionStopped(),
  },
  silentSides,
  timingChanged: () => broadcastJson(timingCalibrationStatusPayload()),
  sourceChanged: () => broadcastJson(sourceStatusPayload()),
});

function cancelActiveContentValidation(nowMs = performance.now()) {
  return contentCalibration.cancelValidation(nowMs);
}

function rejectInfrastructure(socket: RelaySocket, message: string) {
  sendJson(socket, { type: 'infrastructure-auth-rejected', message });
  socket.close(1008, 'Infrastructure authentication required.');
}

function attachParticipantIdentity(
  socket: RelaySocket,
  identity: Extract<ParticipantIdentityResult, { kind: 'valid' }>,
) {
  if (infrastructureCapability.authenticated(socket)) return false;
  if (socket.participantId) return socket.participantId === identity.participantId;
  socket.participantId = identity.participantId;
  socket.participantConnectionId = `connection-${socket.connectionIncarnation}`;
  const changed = participants.attach({
    connectionId: socket.participantConnectionId,
    participantId: identity.participantId,
    nickname: identity.nickname,
    nowMs: Date.now(),
  });
  if (changed) broadcastSessionStatus();
  else sendJson(socket, sessionStatusPayload());
  // The second Mic is offered to authenticated Presence/control sockets only.
  choir?.welcome(socket);
  return true;
}

function sessionStatusPayload() {
  const snapshot = participants.snapshot();
  const ownerId = snapshot.micOwnerId;
  return {
    type: 'session-status',
    ...snapshot,
    // Presence reports whether the owner's Mic media is available. The control
    // WebSocket can reconnect independently while WebTransport keeps PCM live.
    micConnected: ownerId !== null
      && micRuntime.mediaOwnerId === ownerId
      && micMediaConnected(),
  };
}

function broadcastSessionStatus() {
  broadcastJson(sessionStatusPayload());
}

function participantPayload(participantId: string | null) {
  return participantId ? participants.participant(participantId) : null;
}

function requireMicOwnerCommand(socket: RelaySocket, command: MicOwnerCommand) {
  const decision = authorizeMicOwnerCommand(
    { participantId: socket.participantId ?? null },
    participants.micOwnerId,
  );
  if (decision.ok) return true;

  sendJson(socket, {
    type: 'command-rejected',
    command,
    reason: decision.reason,
    owner: participantPayload(participants.micOwnerId),
    revision: participants.revision,
  });
  return false;
}

function roomSongCommandStatusPayload(nowMs = performance.now()) {
  return {
    ...roomSongCommands.statusPayload(nowMs),
    serverIncarnation: SERVER_INCARNATION,
  };
}

function roomSongCommandApplyPayload(command: AcceptedRoomSongCommand) {
  return {
    type: 'room-song-command-apply',
    commandId: command.commandId,
    revision: command.revision,
    supersedesCommandId: command.supersedesCommandId,
    issuedByParticipantId: command.issuedByParticipantId,
    targetPlaybackTransportId: command.target.transportId,
    targetPlaybackGeneration: command.target.generation,
    ...command.body,
  };
}

function rejectRoomSongCommand(socket: RelaySocket, commandId: unknown, reason: string) {
  sendJson(socket, {
    type: 'room-song-command-rejected',
    commandId: typeof commandId === 'string' ? commandId : null,
    reason,
    revision: roomSongCommands.revision,
    room: youtubeTimeline.roomStatusPayload(),
  });
}

function broadcastRoomSongCommandFailure(
  commandId: string,
  reason: string,
  nowMs = performance.now(),
) {
  broadcastJson({
    type: 'room-song-command-failed-ack',
    commandId,
    revision: roomSongCommands.revision,
    reason,
    room: youtubeTimeline.roomStatusPayload(nowMs),
  });
}

function cancelPendingRoomSongCommand(reason: string, nowMs = performance.now()) {
  const cancelled = roomSongCommands.cancelPending();
  if (!cancelled) return false;
  broadcastRoomSongCommandFailure(cancelled.commandId, reason, nowMs);
  broadcastJson(roomSongCommandStatusPayload(nowMs));
  return true;
}

function takeSongSnapshot(nowMs = performance.now()): TakeSongSnapshot {
  // Local file mode: the song is in the Mic itself; say which, and whether
  // it is playing (a loaded file can sit silent under the whole Take). A
  // YouTube video only cued in the room is not this Take's song.
  return takeSongSnapshotForMic(
    youtubeTimeline.roomStatusPayload(nowMs) as Record<string, unknown>,
    session.micPremixed ? { title: localFileTitle, heard: localFilePlaying } : null,
  );
}

function takeFrameBoundary(nowMs = performance.now()) {
  return takeFrameBoundaryAtOrAfter({
    generation: session.generation,
    sessionSampleIndex: session.sessionSampleAt(nowMs),
    frameSamples: session.frameSamples,
    sampleRate: session.sampleRate,
    nowMs,
  });
}

function handoffPayload(type: 'song-handoff-prepare' | 'song-handoff-commit', plan: SongHandoffPlan) {
  return {
    type,
    handoffId: plan.handoffId,
    revision: plan.revision,
    videoId: plan.videoId,
    state: plan.state,
    serverTime: plan.serverTime,
    playbackRate: plan.playbackRate,
  };
}

function sendHandoffPlan(type: 'song-handoff-prepare' | 'song-handoff-commit', plan: SongHandoffPlan) {
  return playbackTransport.send(plan.target, handoffPayload(type, plan));
}

/**
 * Ends a handoff that has stopped being able to complete.
 *
 * A live handoff must not outlive its target or proof deadline. Registration
 * can resume it on a newer generation of the same logical transport while
 * preserving the original total deadline; a missing target is abandoned.
 */
function refreshPreparedSongHandoff(nowMs: number) {
  const target = youtubeTimeline.handoffTarget();
  if (!target || youtubeTimeline.handoffSweepReason(playbackTransport.connected(target), nowMs)) return;
  const refreshed = youtubeTimeline.refreshHandoff(nowMs);
  if (!refreshed) return;
  logSongHandoff('target-updated', { handoffId: refreshed.plan.handoffId, state: refreshed.plan.state });
  sendHandoffPlan(refreshed.phase === 'committing' ? 'song-handoff-commit' : 'song-handoff-prepare', refreshed.plan);
}

function sweepPreparedSongHandoff(nowMs: number) {
  const target = youtubeTimeline.handoffTarget();
  if (!target) return false;
  const handoffId = youtubeTimeline.handoffId();
  const reason = youtubeTimeline.handoffSweepReason(playbackTransport.connected(target), nowMs);
  if (!youtubeTimeline.sweepHandoff(
    playbackTransport.connected(target),
    nowMs,
    participants.micOwnerId,
  )) return false;

  logSongHandoff('abandoned', { handoffId, to: playbackLogLabel(target), reason });
  playbackTransport.send(target, { type: 'song-handoff-cancelled' });
  broadcastJson(youtubeTimeline.statusPayload(nowMs));
  broadcastJson(youtubeTimeline.roomStatusPayload(nowMs));
  return true;
}

function beginPreparedSongHandoff(participantId: string, nowMs = performance.now()) {
  const target = playbackTransport.selectHandoffTarget(participantId, nowMs);
  if (!target) {
    // With no recent Mic intent, several tabs are ambiguous and none is guessed.
    const tabs = playbackTransport.openTabCount(participantId);
    logSongHandoff('not-started', {
      to: participantLogLabel(participantId),
      reason: tabs === 0 ? 'no-playback-tab' : 'several-playback-tabs',
      tabs,
    });
    return false;
  }
  const plan = youtubeTimeline.beginHandoff(target, participants.micOwnerId, nowMs);
  if (!plan) {
    logSongHandoff('not-started', {
      to: playbackLogLabel(target),
      reason: youtubeTimeline.handoffRefusal(target, participants.micOwnerId),
    });
    return false;
  }
  const room = youtubeTimeline.roomStatusPayload(nowMs);
  logSongHandoff('prepare', {
    handoffId: plan.handoffId,
    from: playbackLogLabel(youtubeTimeline.leaderIdentity()),
    to: playbackLogLabel(plan.target),
    videoId: plan.videoId,
    state: plan.state,
    position: plan.serverTime,
    roomState: room.state,
    roomTime: room.serverTime,
    duration: room.duration,
  });
  sendHandoffPlan('song-handoff-prepare', plan);
  broadcastJson(youtubeTimeline.statusPayload(nowMs));
  broadcastJson(youtubeTimeline.roomStatusPayload(nowMs));
  return true;
}

function applyMicOwnerEffects(
  effects: Parameters<typeof applyMicOwnerTransitionEffects>[0],
  nowMs = performance.now(),
  options: {
    afterQualityEvent?: () => void;
    beforeTimingInvalidation?: () => void;
    publishFullHandoffStatus?: boolean;
    invalidateTiming?: (reason: string) => void;
    prepareSongHandoff?: (participantId: string) => void;
    /** The gain the registering owner's device asked for, if it named one. */
    requestedMicGainDb?: number | null;
  } = {},
) {
  if (effects.changed) youtubeTimeline.retireFailedHandoffHoldover();
  return applyMicOwnerTransitionEffects(effects, {
    noteQualityEvent: (event) => {
      takeController.noteQualityEvent(event);
      options.afterQualityEvent?.();
    },
    cancelRoomSongCommand: (reason) => cancelPendingRoomSongCommand(reason, nowMs),
    cancelSongHandoff: () => {
      const handoffId = youtubeTimeline.handoffId();
      const cancelled = youtubeTimeline.cancelHandoff();
      if (handoffId) logSongHandoff('cancelled', { handoffId, reason: 'mic-released' });
      return cancelled;
    },
    publishSongHandoffCancellation: () => {
      if (options.publishFullHandoffStatus !== false) {
        broadcastJson(youtubeTimeline.statusPayload(nowMs));
      }
      broadcastJson(youtubeTimeline.roomStatusPayload(nowMs));
    },
    invalidateTiming: (reason) => {
      options.beforeTimingInvalidation?.();
      if (options.invalidateTiming) options.invalidateTiming(reason);
      else invalidateMicTiming(reason);
    },
    restoreMicGain: (participantId) => restoreMicGainFor(participantId, options.requestedMicGainDb ?? null),
    prepareSongHandoff: (participantId) => {
      if (options.prepareSongHandoff) options.prepareSongHandoff(participantId);
      else beginPreparedSongHandoff(participantId, nowMs);
    },
  });
}

/**
 * Tells a playback page why its telemetry is being ignored.
 *
 * Rejection used to be a bare `return`, which is indistinguishable from a lost
 * connection: the page keeps sending several times a second and its server
 * timeline readout simply never advances. Telemetry is far too frequent to
 * answer every time, so only a *change* of reason is reported, and an accepted
 * packet clears the memory so the next problem is reported again.
 */
/**
 * The same discipline for the room-command gate's refusals.
 *
 * Shares `telemetryRejectedReason` with the authority refusals above so that
 * switching between the two kinds still notifies, and one accepted packet
 * clears both.
 */
function reportRoomSongTelemetryRejected(socket: RelaySocket, reason: string) {
  const key = `room-song:${reason}`;
  if (socket.telemetryRejectedReason === key) return;
  socket.telemetryRejectedReason = key;
  sendJson(socket, {
    type: 'room-song-telemetry-rejected',
    reason,
    revision: roomSongCommands.revision,
  });
}

function reportTelemetryRejected(socket: RelaySocket, reason: string) {
  if (socket.telemetryRejectedReason === reason) return;
  socket.telemetryRejectedReason = reason;
  sendJson(socket, {
    type: 'youtube-telemetry-rejected',
    reason,
    playbackLeaderParticipantId: youtubeTimeline.statusPayload().playbackLeaderParticipantId,
    micOwner: participantPayload(participants.micOwnerId),
  });
}

function replacePrevious(previous: RelaySocket | null, next: RelaySocket, message: string) {
  if (!previous || previous === next) return;
  retireSocket(previous, { type: 'error', message });
}

function retirePublisherTransport(
  previous: RelaySocket | null,
  type: 'mic-revoked' | 'publisher-superseded',
  message: string,
) {
  if (!previous) return false;
  retireSocket(previous, { type, message });
  return true;
}

function publisherStatusPayload() {
  return {
    type: 'publisher-status',
    connected: micMediaConnected(),
    sampleRate: micRuntime.sampleRate,
    mediaPath: micMediaPath(),
  };
}

function calibrationIsStale() {
  return calibrationAlignment.stale;
}

function appliedCalibrationKind() {
  return calibrationAlignment.kind;
}

function calibrationApplicability(kind = appliedCalibrationKind()) {
  return calibrationAlignment.applicability(kind);
}

function desiredCalibratedMicLagMs(nowMs: number) {
  return calibrationAlignment.desiredLagMs(nowMs);
}

function syncAppliedCalibration() {
  return calibrationAlignment.sync();
}

function sourceStatusPayload() {
  const alignment = session.alignment;
  const calibrationStatus = calibration.status();
  const nowMs = performance.now();
  const micUplink = micRuntime.freshUplinkHealthPayload(nowMs);
  return {
    type: 'source-status',
    observedAtMs: nowMs,
    sessionGeneration: session.generation,
    connected: backingRuntime.connected(),
    micConnected: micMediaConnected(),
    micMediaPath: micMediaPath(),
    micCaptureDispatch: micUplink?.captureDispatch ?? null,
    micCaptureBacklogSamples: micUplink?.droppedSamples.captureBacklog ?? 0,
    backingStreaming: backingStreaming(nowMs),
    backingPlayable: backingPlayable(nowMs),
    micStreaming: micStreaming(nowMs),
    micPlayable: micPlayable(nowMs),
    sampleRate: backingRuntime.sampleRate,
    active: session.active,
    prebufferMs: session.prebufferMs,
    mixSampleRate: MIX_SAMPLE_RATE,
    micNetworkCompensationMs: alignment.networkCompensationMs,
    calibratedMicLagMs: calibrationStatus.micLagMs,
    activeCalibratedMicLagMs: alignment.calibratedMicLagMs,
    timingMode: alignment.calibratedMicLagMs === null ? 'network-estimate' : 'acoustic-calibration',
    calibrationStale: calibrationIsStale(),
    calibrationKind: timingRuntime.calibrationKind,
    activeCalibrationKind: appliedCalibrationKind(),
    robotRoute: robotRouteActive(),
    robotSourceConnected: sourceRuntime.connected(),
    robotDeltaFresh: robotDeltaIsFresh(nowMs),
    robotFollowerSeekPreservesMapping: robotFollowerSeekMayPreserveMapping(nowMs),
    vocalFineTuneMs: alignment.fineTuneMs,
    appliedMicAdvanceMs: session.appliedMicAdvanceMs,
    heardMicAdvanceMs: session.heardMicAdvanceMs,
    requestedMicAdvanceMs: session.requestedMicAdvanceMs,
    micFrontierCorrectionMs: session.micFrontierCorrectionMs,
  };
}

function takeQualityFrameState(nowMs = performance.now()) {
  const desiredMicLagMs = desiredCalibratedMicLagMs(nowMs);
  return {
    micHeld: participants.micOwnerId !== null,
    timingMode: session.renderedCalibrationKind === 'none'
      ? 'network-estimate' as const
      : 'acoustic-calibration' as const,
    calibrationStale: calibrationIsStale(),
    alignmentClamped: Math.abs(session.requestedMicAdvanceMs - session.appliedMicAdvanceMs) >= 0.5,
    robotRoute: robotRouteActive(),
    robotDeltaFresh: robotDeltaIsFresh(nowMs),
    // Compare the target with actual emitted audio, including a quiet wait.
    // No applicable target means no measured divergence.
    timingDivergenceMs: session.timingDivergenceMs(desiredMicLagMs),
    // Provenance only matters to a recording; skip reading it on every idle frame.
    ...(takeIsActive()
      ? {
          appliedCalibrationKind: session.renderedCalibrationKind,
          songPlaying: takeSongSnapshot(nowMs).state === 1,
          ...(fallbackPlacement.placed ? { estimateSource: 'sample-song' as const } : {}),
        }
      : {}),
  };
}

function micUplinkHealthPayload(nowMs = performance.now()) {
  return micRuntime.uplinkHealthPayload(nowMs);
}

function mixHealthPayload() {
  const health = session.health();
  const monitorDrops = monitorTransport.recentDrops();
  return {
    type: 'mix-health',
    active: session.active,
    ...health,
    micGainDb: session.micGainDb,
    monitorDroppedFrames: monitorTransport.droppedFrames,
    monitorRecentDroppedFrames: monitorDrops.frames,
    monitorRecentDroppingListeners: monitorDrops.listeners,
    prebufferMs: session.prebufferMs,
    micMediaPath: micMediaPath(),
    micUplink: micUplinkHealthPayload(),
    micTransport: micRuntime.receiverStats(),
  };
}

function frameAgeMs(atMs: number, nowMs: number) {
  return Number.isFinite(atMs) ? Math.round(nowMs - atMs) : null;
}

/** /statusz; see projectRemoteStatus for what it promises. */
function remoteStatusPayload() {
  const status = projectRemoteStatus(remoteStatusFacts(performance.now()));
  return {
    ...status,
    // `micPage` null with a Mic connected is a page from before builds existed.
    build: { relay: relayBuild.current(), micPage: micRuntime.publisher?.pageBuild ?? null },
    audio: {
      ...status.audio,
      listenerPlayback: monitorTransport.playbackHealth(),
      adjustments: soundAdjustments.status(),
      ...(choir ? choir.status(performance.now()) : {}),
    },
  };
}

/**
 * One sample of everything /statusz reports. Readiness-owned facts arrive only
 * inside `readiness`, so the projection cannot re-read them from a live runtime.
 */
function remoteStatusFacts(nowMs: number): RemoteStatusFacts {
  const alignment = session.alignment;
  const snapshot = participants.snapshot();
  const mixHealth = session.health();
  const monitorDrops = monitorTransport.recentDrops(nowMs);
  const readiness = readinessPayload(nowMs);

  return {
    nowMs,
    readiness,
    participants: {
      total: snapshot.participants.length,
      connected: snapshot.participants.filter((participant) => participant.connected).length,
    },
    backingFrameAgeMs: frameAgeMs(backingRuntime.lastFrameAt, nowMs),
    calibratedMicLagMs: alignment.calibratedMicLagMs,
    robotPlayerError,
    mixSampleRate: MIX_SAMPLE_RATE,
    mix: {
      active: session.active,
      health: mixHealth,
      monitorDroppedFrames: monitorTransport.droppedFrames,
      monitorRecentDroppedFrames: monitorDrops.frames,
      monitorRecentDroppingListeners: monitorDrops.listeners,
    },
    mic: {
      mediaPath: micMediaPath(),
      frameAgeMs: micRuntime.frameAgeMs(nowMs),
      sampleRate: micRuntime.sampleRate,
      captureAndSender: micUplinkHealthPayload(nowMs),
      receiverTransport: micRuntime.receiverStats(),
      receiverRetransmit: micRuntime.retransmitStats(),
      audibility: micAudibility.status(),
      level: micLevel.status(),
      micGainDb: session.micGainDb,
      premixed: session.micPremixed,
      concealedSamples: session.micConcealedSampleCount,
      clockDrift: micClockDrift.estimate(),
      clockTrimPpm: session.micClockTrimPpm,
      anchorExcessMs: micClockDrift.anchorExcessMs(),
      frontierCorrectionMs: session.micFrontierCorrectionMs,
      timelineFolds: session.micTimelineFoldCount,
      lastTimelineFold: session.lastMicTimelineFold,
      timelineUnfolds: session.micTimelineUnfoldCount,
      lastTimelineUnfold: session.lastMicTimelineUnfold,
      captureDelivery: micCaptureDelivery.status(),
      uplinkBacklog: micUplinkBacklog.status(),
    },
  };
}

function observationStatusV1Payload() {
  const remote = remoteStatusPayload();
  return projectObservationStatusV1(remote, {
    micLeaseHeld: participants.snapshot().micOwnerId !== null,
    micSampleRate: micRuntime.sampleRate,
  });
}

function probeStatus(nowMs = performance.now()) {
  return bootProbe.status(nowMs);
}

function bootProbeInProgress(nowMs = performance.now()) {
  return timingRuntime.calibrationKind === 'boot-probe'
    && (calibration.result === null || calibration.transactionActive)
    && probeStatus(nowMs).active;
}

function timingCalibrationInProgress(nowMs = performance.now()) {
  return calibration.collecting || bootProbeInProgress(nowMs);
}

function takeIsActive() {
  return takeController.lifecycle === 'recording' || takeController.lifecycle === 'finalizing';
}

let robotOffsetTimingEvidence: Record<string, number | null> | null = null;
const robotOffsetDelay = new RobotOffsetDelay();

function timingCalibrationStatusPayload() {
  const alignment = session.alignment;
  const status = calibration.status();
  const nowMs = performance.now();
  const probe = probeStatus(nowMs);
  return {
    type: 'timing-calibration-status',
    observedAtMs: nowMs,
    sessionGeneration: session.generation,
    ...status,
    activeMicLagMs: alignment.calibratedMicLagMs,
    // Same live coordinates as the mixer, before jitter hold / slew / quiet wait.
    desiredCalibratedMicLagMs: desiredCalibratedMicLagMs(nowMs),
    calibratedMicLagTargetMs: session.calibratedMicLagTarget,
    timingMode: alignment.calibratedMicLagMs === null ? 'network-estimate' : 'acoustic-calibration',
    calibrationStale: calibrationIsStale(),
    calibrationKind: timingRuntime.calibrationKind,
    activeCalibrationKind: appliedCalibrationKind(),
    confirmedCalibrationRevision: calibration.confirmedRevision,
    mixerCalibrationAuthority: calibrationAlignment.authority,
    robotRoute: robotRouteActive(),
    robotSourceConnected: sourceRuntime.connected(),
    robotDeltaFresh: robotDeltaIsFresh(nowMs),
    robotContentTransition: robotContentTransitionStatus(nowMs),
    fallbackNetworkMs: alignment.networkCompensationMs,
    sampleSongFallback: { candidateMs: sampleSongCandidateMs, pathOffsetMs: fallbackOffset()?.ms ?? null,
      pathOffsetFrom: fallbackOffset()?.from ?? null, selected: sampleSongSelected,
      held: fallbackPlacement.placed && !sampleSongSelected,
      active: fallbackPlacement.placed && alignment.calibratedMicLagMs === null, approximate: true,
      evidence: sampleSongFallback.diagnostics(nowMs) },
    vocalFineTuneMs: alignment.fineTuneMs,
    appliedMicAdvanceMs: session.appliedMicAdvanceMs,
    micReadHeadJumpWaitMs: session.micReadHeadJumpWaitMs,
    micReadHead: session.micReadHeadStatus,
    heardMicAdvanceMs: session.heardMicAdvanceMs,
    requestedMicAdvanceMs: session.requestedMicAdvanceMs,
    probeCorrelation: bootProbe.correlations,
    probeActive: bootProbeInProgress(nowMs),
    probePhase: probe.phase,
    probeAttempts: probe.attempts,
    probeMaxAttempts: probe.maxAttempts,
    probeError: probe.error,
    bootCalibration: bootProbe.calibrationResult,
    bootCalibrationMic: bootCalibrationMicLabel(),
    bootProbeTimingEvidence: bootProbe.timingEvidence,
    completedBootProbeTimingEvidence: bootProbe.completedTimingEvidence,
    robotOffsetTimingEvidence,
    robotPlayerOffsetMs: robotDeltaIsFresh(nowMs) ? robotPlayerOffset.offsetMs(nowMs) : null,
    automatic: timingRuntime.automatic,
    autoCalibrate: AUTO_CALIBRATE,
    validation: contentCalibrationValidator.status(nowMs),
  };
}

/**
 * Whose Mic the stored test-tone result measured. The result is bound to the
 * capture it ran on, so while it still matches, that is the current owner.
 */
function bootCalibrationMicLabel() {
  const ownerId = participants.micOwnerId;
  if (!ownerId || !bootProbe.calibrationResult
    || !bootProbe.completedContextMatches(bootProbeContext())) return null;
  return { nickname: participants.participant(ownerId)?.nickname ?? null };
}

function mixSettingsPayload() {
  return {
    type: 'mix-settings',
    micGainDb: session.micGainDb,
    songLevel,
  };
}

function currentTimelineStatus(nowMs = performance.now()) {
  return youtubeTimeline.statusPayload(nowMs) as TimelineStatus & Record<string, unknown>;
}

/**
 * One runtime readiness collector shared by diagnostics and product UI.
 *
 * Keep transport facts here rather than reconstructing them in /readyz, the
 * browser, or ProductViewModel independently. The pure readiness model decides
 * what those facts mean; this function only samples the live server once.
 */
function readinessRouteMode(nowMs = performance.now()) {
  if (robotRouteActive()) return 'robot' as const;
  if (backingRuntime.armed()) return 'legacy' as const;
  // Voice-only is valid only while the room truly has no Song. Once a Song
  // exists, backing is an expected dependency even before a concrete route
  // has announced itself.
  if (roomHasSong(nowMs)) return 'song' as const;
  return 'idle' as const;
}

function readinessPayload(nowMs = performance.now()) {
  const timeline = currentTimelineStatus(nowMs);
  const calibrationStatus = calibration.status();
  const timelineState = Number(timeline.state);

  return buildReadiness({
    routeMode: readinessRouteMode(nowMs),
    backingConnected: backingRuntime.connected(),
    // Readiness is a product/media fact, not merely a socket-arrival fact.
    backingStreaming: backingPlayable(nowMs),
    backingSampleRate: backingRuntime.sampleRate,
    backingIsRobot: backingRuntime.isRobot,
    micConnected: micMediaConnected(),
    micStreaming: micPlayable(nowMs),
    micArriving: micStreaming(nowMs),
    micFlowObserved: micFlowObserved(),
    micStartupTimedOut: micStartupTimedOut(nowMs),
    micPageOutdated: micRuntime.pageOutdated(nowMs),
    robotSourceConnected: sourceRuntime.connected(),
    sessionActive: session.active,
    timelineConnected: Boolean(timeline.connected && timeline.videoId),
    timelineState: Number.isFinite(timelineState) ? timelineState : null,
    playerOffsetMs: robotPlayerOffset.offsetMs(nowMs),
    playerOffsetFresh: robotDeltaIsFresh(nowMs),
    calibrationState: String(calibrationStatus.state ?? 'idle'),
    // A held measurement is still a measured alignment in force, so readiness
    // must not report it as invalid merely because the Robot's offset heartbeat
    // is momentarily quiet.
    calibrationValid: calibrationApplicability() !== 'revoke'
      && session.alignment.calibratedMicLagMs !== null,
    calibrationStale: calibrationIsStale(),
    calibrationKind: appliedCalibrationKind(),
    probeCorrelation: bootProbe.correlations,
    bootCalibration: bootProbe.calibrationResult,
  });
}

function productStatusPayload(nowMs = performance.now()) {
  return projectProductStatus(productStatusFacts(nowMs));
}

function productStatusFacts(nowMs: number): ProductStatusFacts {
  const rawReadiness = readinessPayload(nowMs);
  const mic = productMic.observe({
    capture: micRuntime.mediaGeneration,
    flowObserved: rawReadiness.components.mic.flowObserved,
    streaming: rawReadiness.components.mic.streaming,
    audibilityDegraded: micAudibility.degraded,
    inTransit: session.micAudioInTransit,
  }, nowMs);
  const readiness = {
    ...rawReadiness,
    components: {
      ...rawReadiness.components,
      mic: { ...rawReadiness.components.mic, streaming: mic.streaming, flowObserved: mic.flowObserved },
    },
  };
  const participantSnapshot = participants.snapshot();
  const micOwner = participantSnapshot.micOwnerId
    ? participantSnapshot.participants.find((participant) => participant.id === participantSnapshot.micOwnerId) ?? null
    : null;
  const room = youtubeTimeline.roomStatusPayload(nowMs) as Record<string, unknown>;
  const timelineAgeMs = Number(
    (youtubeTimeline.statusPayload(nowMs) as Record<string, unknown>).ageMs,
  );
  const takeStatus = takeController.statusPayload();
  const alignment = session.alignment;
  const calibrationStatus = calibration.status();

  return {
    readiness,
    participantCount: participantSnapshot.participants.length,
    micOwnerId: participantSnapshot.micOwnerId,
    micOwnerNickname: micOwner?.nickname ?? null,
    duet: choir?.view() ?? null,
    localFile: session.micPremixed ? { title: localFileTitle } : null,
    publisherControlConnected: micRuntime.controlConnected(),
    freshMicUplink: micRuntime.freshUplinkHealthPayload(nowMs),
    micAudibilityDegraded: mic.audibilityDegraded,
    micAudioInTransit: mic.inTransit,
    micLevelWarning: micLevel.warning,
    robotPlayerError,
    room,
    timelineAgeMs,
    takeStatus,
    timing: {
      calibratedMicLagMs: alignment.calibratedMicLagMs,
      calibrationState: String(calibrationStatus.state ?? 'idle'),
      calibrationActive: timingCalibrationInProgress(nowMs),
      calibrationStale: calibrationIsStale(),
      requestedMicAdvanceMs: session.requestedMicAdvanceMs,
      appliedMicAdvanceMs: session.appliedMicAdvanceMs,
      micFrontierCorrectionMs: session.micFrontierCorrectionMs,
      robotRouteActive: robotRouteActive(),
      appliedCalibrationKind: appliedCalibrationKind(),
      robotProbeTimingActive: robotProbeTimingActive(),
      bootProbeActive: bootProbeInProgress(nowMs),
      automaticContentCalibrationActive: calibration.collecting
        && timingRuntime.calibrationKind === 'content'
        && timingRuntime.automatic,
      contentEvidenceReady: robotContentEvidenceMappingReady(nowMs),
      robotDeltaFresh: robotDeltaIsFresh(nowMs),
      micProbeUnheard: probeStatus(nowMs).micProbeUnheard,
    },
  };
}

let lastProductStatusJson = '';
const takeReadinessJournal = new TakeReadinessJournal();
function broadcastProductStatus(nowMs = performance.now()) {
  const status = productStatusPayload(nowMs);
  const serialized = JSON.stringify(status);
  if (serialized === lastProductStatusJson) return false;
  lastProductStatusJson = serialized;
  const readiness = takeReadinessJournal.note(status.actions.startTakeBlockedReason, nowMs);
  if (readiness) console.warn('[take-readiness]', JSON.stringify(readiness));
  broadcastJson(status);
  return true;
}

function broadcastStatus() {
  monitorTransport.broadcast(JSON.stringify(publisherStatusPayload()));
  broadcastJson(sourceStatusPayload());
}

function revokePublisherTransport(message: string) {
  const previous = micRuntime.publisher;
  const hadMedia = Boolean(previous || micRuntime.audioTransport || micRuntime.mediaTicket);
  if (previous) micRuntime.detachPublisher(previous);
  clearMicMediaAuthority();
  if (previous) retirePublisherTransport(previous, 'mic-revoked', message);
  broadcastStatus();
  return hadMedia;
}

/**
 * The room's Mic timing no longer holds: the owner or the route changed. A
 * calibration in progress fails with `message`; a settled one is cleared,
 * along with the timing kind and the auto-calibration schedule.
 */
function invalidateMicTiming(message: string) {
  calibrationCoordinator.invalidateTiming(message);
}

/**
 * The Mic's capture was replaced. This is narrower than invalidateMicTiming:
 * the old confirmed measurement is still useful history, but its capture
 * context is stale and must stop driving the mixer immediately. Capture-scoped
 * Boot probe and validation state are retired, while the confirmed
 * calibration result, timing strategy and retry schedule remain available to
 * explain what changed.
 */
function retireMicCaptureTiming() {
  calibrationCoordinator.micCaptureReplaced();
}

const sampleSongFallback = new SampleSongFallback();
let sampleSongCandidateMs: number | null = null;
let sampleSongSelected = false;
const fallbackPlacement = new FallbackPlacement(MIC_WALK_LIMIT_MS);
const fallbackPathOffset = new FallbackPathOffset();
const micPathMemory = new MicPathMemory({
  file: path.join(takeDir, 'balance', 'mic-paths.json'),
  log: (event) => console.warn('[mic-fallback-offset]', JSON.stringify(event)),
});

/** What the fallback adds to sample/song: learned on this capture, else what this Mic needed before. */
function fallbackOffset(): { ms: number; from: 'capture' | 'memory' } | null {
  if (fallbackPathOffset.ms !== null) return { ms: fallbackPathOffset.ms, from: 'capture' };
  const remembered = micPathMemory.predict(singingMicKey());
  return remembered === null ? null : { ms: remembered, from: 'memory' };
}

/** Null until the singer's page has named its input device: the last key is then another singer's. */
function singingMicKey() {
  return micVoiceOwnerId !== null && micVoiceOwnerId === participants.micOwnerId ? micVoiceKey : null;
}
let robotSongObservation: Record<string, unknown> | null = null;
let sampleSongEpoch: number | null = null;
let sampleSongMicOwner: string | null = null;
const fallbackTargetJournal = new FallbackTargetJournal();
const calibrationAuthorityJournal = new CalibrationAuthorityJournal();

function refreshLiveMicNetworkCompensation() {
  const ownerChanged = sampleSongMicOwner !== participants.micOwnerId;
  if (sampleSongEpoch !== session.generation || ownerChanged) {
    sampleSongFallback.clear();
    fallbackTargetJournal.reset();
    sampleSongEpoch = session.generation;
    sampleSongMicOwner = participants.micOwnerId;
    fallbackPlacement.reset();
    fallbackPathOffset.reset();
    // Another singer's placement says nothing about this one.
    if (ownerChanged) session.resetFallbackForOwner();
  }
  const timeline = currentTimelineStatus();
  const videoId = String(timeline.videoId);
  const estimating = robotRouteActive() && timeline.connected && timeline.state === 1;
  const candidateMs = estimating
    ? sampleSongFallback.estimate(performance.now(), videoId,
      (side, a) => session.sampleSongPosition(side, a.generation, a.sampleIndex, a.sampleRate), session.sampleRate)
    : null;
  // An anchor that outran its PCM is no lapse: holding here withdrew the walk
  // and reset the far-candidate confirmation, and with the Robot's clock
  // landing before its audio every 250 ms, no correction past the walk limit
  // could ever be confirmed. The PCM's own refresh maps it; an anchor whose
  // audio never comes goes stale within a second, and that is a lapse.
  // Only an estimate made now can be waiting: with the song paused or the
  // route off none is made, and the last one's reason says nothing.
  if (estimating && sampleSongFallback.rejection === 'awaiting-audio') return;
  sampleSongCandidateMs = candidateMs;
  sampleSongSelected = sampleSongCandidateMs !== null;
  const { calibratedMicLagMs, fineTuneMs } = session.alignment;
  const desiredMicLagMs = desiredCalibratedMicLagMs(performance.now());
  if (fallbackPathOffset.observe({
    context: bootProbeContext(),
    videoId,
    candidateMs,
    // As the mixer asks for it, without the singer's own fine tuning, which
    // is taken off either kind of alignment alike. A provisional result places
    // the voice but teaches nothing: it may yet be withdrawn or confirmed
    // elsewhere, and what it taught would stay, for this song and on disk.
    calibratedAdvanceMs: calibratedMicLagMs === null || calibration.status().provisional ? null
      : session.requestedMicAdvanceMs + fineTuneMs,
    calibrationBehindMs: calibratedMicLagMs === null || desiredMicLagMs === null ? null
      : desiredMicLagMs - calibratedMicLagMs,
  }, performance.now())) {
    const micKey = singingMicKey();
    const rounded = (ms: number | null) => ms === null ? null : Math.round(ms);
    console.warn('[mic-fallback-offset]', JSON.stringify({
      offsetMs: Math.round(fallbackPathOffset.ms!), candidateMs: Math.round(candidateMs!),
      calibrationKind: appliedCalibrationKind(),
      rememberedMs: rounded(micPathMemory.predict(micKey)),
    }));
    if (micKey !== null) {
      const { sessionGeneration, micGeneration } = bootProbeContext();
      micPathMemory.remember(micKey, `${sessionGeneration}:${micGeneration}`, fallbackPathOffset.ms!);
    }
  }
  // The transport estimate (half the control socket's RTT) once stood in
  // for a missing candidate, but it measures neither the players' offset nor
  // the phone's own delay, and not even the path the voice takes; it could sit
  // a second from the song and on the other side of it.
  const decision = fallbackPlacement.decide(
    candidateMs === null ? null : candidateMs + (fallbackOffset()?.ms ?? 0),
    session.alignment.networkCompensationMs, videoId, performance.now(),
    session.heardNetworkCompensationMs,
  );
  if (decision.kind === 'place') {
    session.setAlignment({ networkCompensationMs: decision.ms });
  } else if (decision.kind === 'walk') {
    // The mixer walks a target per frame. Stepping it here by 1% of the time
    // since the last call depended on how calls arrive: the live Robot capture
    // lands 40 ms batches about every 42.7 ms, and 1% of that is just past the
    // per-frame slew bound, so steps became crossfaded read-head jumps: the
    // pops heard from singers whose boot probe failed.
    session.slewNetworkCompensationTo(decision.ms);
  } else if (decision.kind === 'hold') {
    // Withdraw an unheard jump too: hold describes where the voice was heard,
    // not an accepted target still waiting for a quiet moment.
    session.freezeFallbackAtHeard();
  }
  noteFallbackTarget(timeline);
}

/**
 * Logs where an uncalibrated singer's fallback target comes from and how far it
 * moves. Each move walks or jumps the voice against the song, so a target that
 * lapses, chases noise or keeps asking to jump is heard.
 */
function noteFallbackTarget(timeline: ReturnType<typeof currentTimelineStatus>) {
  if (!session.active || !participants.micOwnerId) {
    fallbackTargetJournal.reset();
    return;
  }
  const reason = sampleSongSelected ? null
    : !robotRouteActive() ? 'robot-route-off'
    : !timeline.connected ? 'timeline-stale'
    : timeline.state !== 1 ? 'not-playing'
    : sampleSongFallback.rejection;
  const source = sampleSongSelected ? 'sample-song' as const
    : !fallbackPlacement.placed ? 'unplaced' as const : 'held' as const;
  const targetMs = session.networkCompensationTargetMs ?? session.alignment.networkCompensationMs;
  const nowMs = performance.now();
  const change = fallbackTargetJournal.note({ source, reason, targetMs }, nowMs);
  if (!change) return;
  const evidence = sampleSongFallback.diagnostics(nowMs);
  const offset = fallbackOffset();
  console.warn('[mic-fallback-target]', JSON.stringify({
    change,
    source,
    reason,
    targetMs: Math.round(targetMs),
    candidateMs: sampleSongCandidateMs === null ? null : Math.round(sampleSongCandidateMs),
    pathOffsetMs: offset === null ? null : Math.round(offset.ms),
    pathOffsetFrom: offset?.from ?? null,
    calibrated: session.alignment.calibratedMicLagMs !== null,
    networkCompensationMs: Math.round(session.alignment.networkCompensationMs),
    appliedMicAdvanceMs: Math.round(session.appliedMicAdvanceMs),
    heardMicAdvanceMs: session.heardMicAdvanceMs === null ? null : Math.round(session.heardMicAdvanceMs),
    micAnchorAgeMs: evidence.mic ? Math.round(evidence.mic.ageMs) : null,
    backingAnchorAgeMs: evidence.backing ? Math.round(evidence.backing.ageMs) : null,
  }));
}

/**
 * Logs which calibration places the voice and what decided it. A calibration
 * applied, withdrawn or moved is heard as a read-head jump or walk; this is
 * the reason behind it.
 */
function noteCalibrationAuthority(nowMs: number) {
  if (!session.active || !participants.micOwnerId) {
    calibrationAuthorityJournal.reset();
    return;
  }
  const { applicability, evidence } = calibrationAlignment.applicabilityDecision();
  const appliedMs = session.alignment.calibratedMicLagMs;
  const change = calibrationAuthorityJournal.note({
    kind: evidence.kind, applicability, appliedMs, provisional: evidence.calibrationProvisional,
  }, nowMs);
  if (!change) return;
  const desiredMs = calibrationAlignment.desiredLagMs(nowMs);
  const delivery = micCaptureDelivery.status();
  console.warn('[mic-calibration]', JSON.stringify({
    change,
    applicability,
    // Why the last measurement ended without a result, when it did.
    error: calibration.status().error,
    appliedMs: appliedMs === null ? null : Math.round(appliedMs),
    desiredMs: desiredMs === null ? null : Math.round(desiredMs),
    pathDifferenceMs: bootProbe.pathDifferenceMs === null ? null : Math.round(bootProbe.pathDifferenceMs),
    // Where the next song starts: the probe's path, or what content made of it.
    usedPathDifferenceMs: calibrationAlignment.pathDifferenceMs === null ? null
      : Math.round(calibrationAlignment.pathDifferenceMs),
    robotDeltaMs: robotDeltaIsFresh(nowMs) ? Math.round(robotPlayerOffset.offsetMs(nowMs)!) : null,
    // Lost capture time moves the voice on its timeline, away from a path measured
    // before the loss; a fold takes its share back.
    micCaptureLossMs: delivery?.generation === micRuntime.mediaGeneration ? delivery?.lossMs ?? null : null,
    micTimelineFoldedMs: Math.round(session.micTimelineFoldedMs),
    ...evidence,
  }));
}

/**
 * Every read-head jump and walk, for the journal: a jump is the one move the
 * mix can be heard making, and `quiet: false` says it was made over a voice.
 */
function logMicReadHeadEvents() {
  const tenth = (value: number) => Math.round(value * 10) / 10;
  for (const event of session.drainMicReadHeadEvents()) {
    console.warn('[mic-read-head]', JSON.stringify(event.kind === 'jump'
      ? {
        ...event, fromMs: tenth(event.fromMs), toMs: tenth(event.toMs),
        moved: Object.fromEntries(Object.entries(event.moved).map(([key, value]) => [key, value === null ? null : tenth(value)])),
      }
      : { ...event, fromMs: tenth(event.fromMs), toMs: tenth(event.toMs) }));
  }
}

function startLiveSource() {
  backingRuntime.cancelGrace();

  if (session.active) {
    refreshLiveMicNetworkCompensation();
    broadcastJson(sourceStatusPayload());
    broadcastJson(timingCalibrationStatusPayload());
    return;
  }

  session.start();
  refreshLiveMicNetworkCompensation();
  broadcastJson(sourceStatusPayload());
  broadcastJson(mixSettingsPayload());
  broadcastJson(timingCalibrationStatusPayload());
}

function restartLiveSourceAfterMicReconnect() {
  if (!session.active || !backingRuntime.connected()) return;
  refreshLiveMicNetworkCompensation();
  calibrationCoordinator.interruptContent(
    'Microphone reconnected during calibration. Start calibration again.', performance.now(),
  );
  broadcastJson(sourceStatusPayload());
}

function abandonProbeRun() {
  bootProbe.abandon();
}

/**
 * Stops the live mix once a caller has decided the route should end.
 *
 * Backing grace and Robot-route retirement deliberately happen even when the
 * audio session is already inactive. That keeps a stale route from remaining
 * armed just because there is no active mixer to stop.
 */
function stopLiveSource() {
  backingRuntime.cancelGrace();
  backingRuntime.retireRobotRoute();
  if (session.active) {
    takeController.endMix();
    robotPlayerOffset.reset();
    robotContentTimeline.reset();
    clearRobotContentTransition();
    // No more frames: nothing else would end the song in progress.
    logSoundAdjustments(soundAdjustments.close(Date.now()));
    session.stop();
    calibrationCoordinator.reset();
    broadcastJson(timingCalibrationStatusPayload());
    broadcastJson(sourceStatusPayload());
    broadcastStatus();
  }
  resetMicAudibility();
  micLevel.reset();
}

function roomHasSong(nowMs = performance.now()) {
  return takeSongSnapshot(nowMs).videoId !== null;
}

/** The song is audibly under the voice: YouTube says playing and its audio is arriving. */
/**
 * What the Robot's player last said about a video it could not play. Only the
 * Robot page sees a YouTube error; without this the room got no Song and no
 * reason, beyond a stale timing delta.
 */
let robotPlayerError: RobotPlayerError | null = null;
/** Every change the Robot reports is journaled; the room hears it once steady. */
let robotPlayerReported: RobotPlayerError | null = null;
const robotPlayerErrorReport = new RobotPlayerErrorReport((error) => {
  robotPlayerError = error;
  broadcastProductStatus();
});

function noteRobotPlayerStatus(videoId: string | null, errorCode: number | null) {
  const next = videoId !== null && errorCode !== null ? { videoId, code: errorCode } : null;
  if (JSON.stringify(next) === JSON.stringify(robotPlayerReported)) return;
  robotPlayerReported = next;
  console.warn('[robot-player]', JSON.stringify({
    videoId,
    errorCode,
    unplayable: next !== null && youtubeErrorMeansUnplayable(next.code),
  }));
  robotPlayerErrorReport.note(next);
}

/** Once the song plays the singer has no pause to wait for, and content calibration waits for the probe. */
function probeWaitsForPause(nowMs: number) {
  if (roomSongPlaying(nowMs)) return false;
  const count = Math.round((PROBE_PAUSE_HISTORY_MS * MIX_SAMPLE_RATE) / 1_000);
  const end = session.micTotalSamples;
  return probeVoiceHold.holds(() => session.readMic(Math.max(0, end - count), Math.min(count, end)), nowMs);
}

function roomSongPlaying(nowMs = performance.now()) {
  return takeSongSnapshot(nowMs).state === 1 && backingPlayable(nowMs);
}

function maybeStopLiveSourceWhenUnarmed() {
  if (!session.active) return;
  const micArmed = micRuntime.controlConnected()
    || webTransportMicConnected()
    || micTransportGrace.pending;
  const backingArmed = backingRuntime.armed();
  if (!micArmed && !backingArmed) stopLiveSource();
}

/**
 * The Desktop Source did not come back within its grace. A room with a Song,
 * or with no Mic left either, stops; a room whose singer is still there
 * carries on voice-only.
 */
function expireBackingGrace() {
  const micArmed = micRuntime.controlConnected()
    || webTransportMicConnected()
    || micTransportGrace.pending;
  if (roomHasSong() || !micArmed) {
    stopLiveSource();
    return;
  }

  backingRuntime.retireRobotRoute();
  clearRobotContentTransition();
  invalidateMicTiming('Backing route ended while the room continued voice-only.');
  broadcastStatus();
}

/**
 * AudioSession has seen the Mic start a new capture. A calibration, probe or
 * content validation still measuring the old capture is abandoned.
 */
function micCaptureRestarted() {
  takeController.noteQualityEvent('mic-capture-restarted');
  calibrationCoordinator.captureRestarted('mic');
}

function processPublisherFrame(frame: PcmFrame) {
  // Physical media can outlive the control WebSocket during its reconnect
  // grace. Authorization already happened at the WS publisher boundary or the
  // short-lived WebTransport media ticket boundary, so the mixer must not make
  // a control socket pointer into a second source of truth.
  if (!micRuntime.audioTransport || micRuntime.sampleRate === null) return;
  // Mic PCM is what starts the mix when nothing else has; from here on the
  // session is always running.
  if (!session.active) startLiveSource();

  if (frame.generation !== null && frame.firstSampleIndex !== null) {
    micUplinkBacklog.noteArrived(frame.generation, frame.firstSampleIndex + frame.pcm.byteLength / 2);
  }
  const nowMs = performance.now();
  const { samples, start, captureRestarted } = session.ingestMic(frame, micRuntime.sampleRate, nowMs);
  if (samples.length > 0) noteMicFrame(nowMs, frame);
  micAudibility.observeReceived(samples);
  micLevel.observeReceived(samples);
  if (
    frame.firstSampleIndex !== null
    && frame.generation !== null
    && micClockDrift.observe(
      frame.generation,
      micRuntime.sampleRate,
      frame.firstSampleIndex + frame.pcm.byteLength / 2,
      nowMs,
    )
  ) {
    // The estimate only moves when a window closes. It describes this
    // capture's clock: ingestMic above already cleared the trim if this
    // packet began a new capture, and the estimator restarted with it.
    session.setMicClockTrimPpm(micClockDrift.estimate()?.ppm ?? null);
  }

  if (captureRestarted) {
    resetMicAudibility();
    micLevel.reset();
    micCaptureRestarted();
    choir?.primaryCaptureRestarted();
  }
  if (robotContentFallbackPrimingActive()) {
    calibration.primeMic(samples, start);
  }
  calibration.observeMic(samples, start);
  contentCalibrationValidator.observeMic(samples, start);
  choir?.primaryCaptured(samples, start);
  robotContentTransitionRuntime.noteMicProgress();
}

function deliverMicPackets(packets: PcmFrame[]) {
  for (const packet of packets) processPublisherFrame(packet);
}

// A paused Relay looks, from a page, like the network holding Mic audio back.
const stopEventLoopStallWatch = watchEventLoopStalls((record) => {
  console.warn('[event-loop]', JSON.stringify(record));
});

const mixerTimer = setInterval(() => {
  if (micRuntime.audioTransport) {
    const nowMs = performance.now();
    micRuntime.serviceRetransmits(nowMs, session.liveMicHeadroomMs);
    deliverMicPackets(micRuntime.flush(nowMs));
  }
  noteMicTransit(performance.now());

  if (session.lateVoice) session.lateVoice.enabled = takeController.recordingTakeId !== null;
  session.drain((frame, evidence, position, stems) => {
    const nowMs = performance.now();
    // The stems take exactly the frames the Take accepted, so they line up
    // with it sample for sample (before the output level, when that is on:
    // 3 ms earlier than the Take and without its gain).
    const recordingTakeId = takeController.recordingTakeId;
    const song = noteRoomSong(nowMs);
    noteMicOwnerForOutput();
    noteBackingFollow(song, frame.byteLength / 2, nowMs);
    noteSoundAdjustments(song, frame.byteLength / 2, evidence.heavyLimitedSamples, nowMs);
    if (takeController.append(frame, takeQualityFrameState(nowMs), evidence, position) && recordingTakeId !== null) {
      takeLateVoice.append(recordingTakeId, position.firstSampleIndex, frame.byteLength / 2);
      takeStems.append(recordingTakeId, frame, stems, song, session.micPremixed);
    }
    takeStems.settle(takeController.recordingTakeId);
    noteMixLoudness(frame.byteLength / 2, nowMs);
    monitorTransport.broadcast(frame, true, position);
    const audibility = micAudibility.observeFrame({
      micLive: micPlayable(nowMs),
      frameSamples: frame.byteLength / 2,
      micGapSamples: evidence.micGapSamples,
      micStarvedSamples: evidence.micStarvedSamples,
    });
    if (audibility) {
      reportMicAudibility(audibility, nowMs);
      const window = audibility.window;
      probeSilenceHold.noteWindow(window.receivedSamples > 0 && window.nonZeroReceivedSamples === 0, nowMs);
    }
    const levelChanged = micLevel.observeFrame({
      micLive: micPlayable(nowMs),
      frameSamples: frame.byteLength / 2,
      heavyLimitedSamples: evidence.heavyLimitedSamples,
    }, () => ({ songPlaying: roomSongPlaying(nowMs), micGainDb: session.effectiveMicGainDb }));
    if (levelChanged) reportMicLevel('window');
  });
  reportMicTimelineFolds();
  choir?.afterMixFrame(performance.now());
}, 5);

let backingFollowSong: string | null | undefined;
let backingFollowVoiceKey: string | null = null;
let backingFollowSinceRememberMs = 0;
/** The Mic gain what the follow has learned so far was measured at. */
let backingFollowMemoryGainDb: number | null = null;
const BACKING_FOLLOW_REMEMBER_MS = 30_000;
const roundDb = (value: number | null) => (value === null || !Number.isFinite(value) ? null : Math.round(value * 10) / 10);

/** A song's level as the Robot will play it, from YouTube's own loudness; null when unknown. */
function predictedSongLufs(song: string | null) {
  if (!youtubeLoudness || !song || song.startsWith('local:')) return null;
  const lkfs = youtubeLoudness.known(song);
  return typeof lkfs === 'number' ? playedLoudnessLkfs(lkfs) + relayConfig.backingFollowYoutubeOffsetDb : null;
}

/** The voice this Mic is expected to sing at: remembered for its device, else as heard this turn. */
function predictedVoiceLufs() {
  return voiceLoudnessMemory?.predict(backingFollowVoiceKey, session.effectiveMicGainDb)
    ?? backingFollow?.singingVoiceLufs()
    ?? null;
}

function rememberFollowedVoice() {
  if (!backingFollow || !voiceLoudnessMemory || backingFollowVoiceKey === null) return;
  const lufs = backingFollow.singingVoiceLufs();
  const gainDb = backingFollowMemoryGainDb ?? session.effectiveMicGainDb;
  if (lufs !== null) voiceLoudnessMemory.remember(backingFollowVoiceKey, lufs, gainDb, backingFollow.ownFloorLufs());
}

/** A new singer or input device: keep the last one's voice, start from this one's. */
let micVoiceKey: string | null = null;
let micVoiceOwnerId: string | null = null;
let outputOwnerId: string | null = null;

/**
 * The Mic's owner changed. Taken at the claim, before the new singer's first
 * audio has travelled, so the last singer's output level is gone by then;
 * the device report below catches a new input device on the same owner.
 */
function noteMicOwnerForOutput() {
  const ownerId = participants.micOwnerId;
  if (ownerId === outputOwnerId) return;
  outputOwnerId = ownerId;
  session.micVoiceChanged();
}

function noteBackingFollowOwner(ownerId: string | null, inputLabel: string | null) {
  const key = ownerId ? VoiceLoudnessMemory.key(ownerId, inputLabel) : null;
  if (key !== micVoiceKey) {
    // The output level is per voice too, follow or not. A new owner was
    // handled at the claim; only a new device on the same owner is news here.
    const sameOwner = micVoiceOwnerId !== null && micVoiceOwnerId === ownerId;
    micVoiceKey = key;
    micVoiceOwnerId = ownerId;
    if (sameOwner) session.micVoiceChanged();
  }
  if (!backingFollow) return;
  if (key === backingFollowVoiceKey) return;
  rememberFollowedVoice();
  backingFollowVoiceKey = key;
  backingFollowMemoryGainDb = session.effectiveMicGainDb;
  if (key === null) return;
  const voiceLufs = voiceLoudnessMemory?.predict(key, session.effectiveMicGainDb) ?? null;
  const floorLufs = voiceLoudnessMemory?.predictFloor(key, session.effectiveMicGainDb) ?? null;
  const startGainDb = backingFollow.ownerChanged(predictedSongLufs(backingFollowSong ?? null), voiceLufs, floorLufs);
  logBackingFollow({ event: 'owner', voiceLufs: roundDb(voiceLufs), floorLufs: roundDb(floorLufs), startGainDb: roundDb(startGainDb) });
}

/**
 * Per mixed frame: a song change starts the gain from a prediction (fetching
 * YouTube's loudness the first time a song is seen), then the gain follows
 * the voice. Measurement before the song gain, so it never hears itself.
 */
function noteBackingFollow(song: string | null, frameSamples: number, nowMs: number) {
  if (!backingFollow) return;
  if (song !== backingFollowSong) {
    backingFollowSong = song;
    const songLufs = predictedSongLufs(song);
    const voiceLufs = predictedVoiceLufs();
    const startGainDb = backingFollow.songChanged(songLufs, voiceLufs);
    logBackingFollow({ event: 'song', song, songLufs: roundDb(songLufs), voiceLufs: roundDb(voiceLufs), startGainDb: roundDb(startGainDb) });
    if (songLufs === null && youtubeLoudness && song && !song.startsWith('local:')) {
      void youtubeLoudness.lookup(song).then(() => {
        if (backingFollowSong !== song) return;
        const lateSongLufs = predictedSongLufs(song);
        const lateGainDb = backingFollow.predictionArrived(lateSongLufs, predictedVoiceLufs());
        logBackingFollow({ event: 'prediction', song, songLufs: roundDb(lateSongLufs), startGainDb: roundDb(lateGainDb) });
      });
    }
  }
  const gainDb = session.effectiveMicGainDb;
  if (backingFollowMemoryGainDb !== null && gainDb !== backingFollowMemoryGainDb) {
    // Keep what was sung at the old gain under the old gain, then learn anew.
    rememberFollowedVoice();
    backingFollow.micGainChanged(gainDb - backingFollowMemoryGainDb);
    logBackingFollow({ event: 'mic-gain', fromDb: backingFollowMemoryGainDb, toDb: gainDb });
  }
  backingFollowMemoryGainDb = gainDb;
  const loudness = session.mixLoudness();
  const elapsedMs = (frameSamples * 1000) / MIX_SAMPLE_RATE;
  backingFollow.observe({
    elapsedMs,
    voiceMomentaryLufs: loudness.voiceSource.momentaryLufs,
    voiceShortTermLufs: loudness.voiceSource.shortTermLufs,
    ownVoiceMomentaryLufs: loudness.ownVoice.momentaryLufs,
    songShortTermLufs: loudness.backingSource.shortTermLufs,
    // A local file's song is inside the Mic itself: there is no song here to move.
    active: micPlayable(nowMs) && roomSongPlaying(nowMs) && !session.micPremixed,
  });
  session.setBackingBalanceDb(backingFollow.gainDb);
  backingFollowSinceRememberMs += elapsedMs;
  if (backingFollowSinceRememberMs >= BACKING_FOLLOW_REMEMBER_MS) {
    backingFollowSinceRememberMs = 0;
    rememberFollowedVoice();
  }
}

const soundAdjustments = new SoundAdjustments();
/** The most the voice's limiter took, and how long over 3 dB, since the last [mix-loudness] line. */
let limiterSinceReport = { deepestDb: 0, heavySamples: 0 };

/** Keeps what the automatic gains did to this song (sound-adjustments.ts), and journals it once it is over. */
function noteSoundAdjustments(song: string | null, frameSamples: number, heavyLimitedSamples: number, nowMs: number) {
  // A local file's song is inside the Mic: there is no song gain to speak of.
  const songGainDb = song === null || session.micPremixed ? null : backingFollow?.gainDb ?? null;
  const gains = { ...session.adjustmentGains(), song: songGainDb };
  const follow = backingFollow?.status();
  limiterSinceReport.deepestDb = Math.min(limiterSinceReport.deepestDb, gains.voiceLimiter);
  limiterSinceReport.heavySamples += heavyLimitedSamples;
  logSoundAdjustments(soundAdjustments.observe({
    wallClockMs: Date.now(),
    elapsedMs: (frameSamples * 1000) / MIX_SAMPLE_RATE,
    ownerId: participants.micOwnerId,
    song,
    singing: micPlayable(nowMs) && (follow?.singing ?? session.dynamicsStatus().output?.singing ?? true),
    gains,
    heavyLimitShare: heavyLimitedSamples / frameSamples,
  }));
}

function logSoundAdjustments(closed: ClosedSoundAdjustments | null) {
  if (!closed) return;
  console.log('[sound-adjustments]', JSON.stringify({
    participant: participantLogLabel(closed.ownerId), song: closed.song, ...closed.record,
  }));
}

const MIX_LOUDNESS_REPORT_SAMPLES = MIX_SAMPLE_RATE * 3;
let mixLoudnessSamples = 0;
let journaledRoomSong: string | null = null;

/**
 * The song a mixed frame carried: the room's video, or the singer's local
 * file. A Take names only the song it started with, so a change is journaled
 * as `[room-song]` and the stems split their summary by it.
 */
function noteRoomSong(nowMs: number) {
  const snapshot = takeSongSnapshot(nowMs);
  // A local file only chosen, or paused, is not in the frame: what is sung
  // before, between and after it is not that song.
  const title = snapshot.localFile?.heard ? snapshot.localFile.title : null;
  const song = snapshot.videoId ?? (title ? `local:${title}` : null);
  if (song !== journaledRoomSong) {
    console.log('[room-song]', JSON.stringify({ song, previous: journaledRoomSong }));
    journaledRoomSong = song;
  }
  return song;
}

/**
 * Journals the room's balance every 3 s while anyone could hear it: the
 * voice and the song as they sit in the mix, the song as the Robot delivered
 * it, and the mix. Measurement only (see AudioSession.mixLoudness).
 */
function dynamicsLog() {
  const { compressor, secondaryCompressor, output, nonFiniteSamples } = session.dynamicsStatus();
  return {
    ...(nonFiniteSamples > 0 ? { nonFiniteSamples } : {}),
    ...(compressor ? { compressor } : {}),
    ...(secondaryCompressor ? { secondaryCompressor } : {}),
    ...(output ? { output } : {}),
  };
}

function noteMixLoudness(frameSamples: number, nowMs: number) {
  mixLoudnessSamples += frameSamples;
  if (mixLoudnessSamples < MIX_LOUDNESS_REPORT_SAMPLES) return;
  mixLoudnessSamples = 0;
  const { deepestDb, heavySamples } = limiterSinceReport;
  limiterSinceReport = { deepestDb: 0, heavySamples: 0 };
  const micLive = micPlayable(nowMs);
  const songPlaying = roomSongPlaying(nowMs);
  if (!micLive && !songPlaying) return;
  const loudness = session.mixLoudness();
  const lufs = (value: number | null) => (value === null ? null : Number.isFinite(value) ? Math.round(value * 10) / 10 : 'silent');
  const voice = loudness.voice.shortTermLufs;
  const backing = loudness.backing.shortTermLufs;
  console.log('[mix-loudness]', JSON.stringify({
    song: journaledRoomSong,
    micLive,
    songPlaying,
    micGainDb: session.effectiveMicGainDb,
    voiceShortTermLufs: lufs(voice),
    voiceMomentaryLufs: lufs(loudness.voice.momentaryLufs),
    backingShortTermLufs: lufs(backing),
    songSourceShortTermLufs: lufs(loudness.backingSource.shortTermLufs),
    mixShortTermLufs: lufs(loudness.mix.shortTermLufs),
    vocalToBackingDb: voice !== null && backing !== null && Number.isFinite(voice) && Number.isFinite(backing)
      ? Math.round((voice - backing) * 10) / 10
      : null,
    ...(backingFollow ? { backingFollow: backingFollow.status() } : {}),
    ...dynamicsLog(),
    limiter: { deepestDb: roundDb(deepestDb), heavyMs: Math.round((heavySamples * 1000) / MIX_SAMPLE_RATE) },
  }));
}

function reportMicLevel(reason: 'window' | 'gain') {
  console.warn('[mic-level]', JSON.stringify({ reason, ...micLevel.status() }));
}

/**
 * Measures the phone's capture against real time from its own sample count and
 * hands confirmed loss to the mixer (see MicCaptureDeliveryMonitor).
 */
function noteMicCaptureDelivery(health: AudioUplinkHealth, nowMs: number) {
  if (micRuntime.sampleRate === null) return;
  micCaptureDelivery.observe({
    generation: health.captureGeneration,
    capturedSamples: health.capturedSamples,
    sampleRate: micRuntime.sampleRate,
    atMs: nowMs,
  });
  noteMicUplinkBacklog(health, micRuntime.sampleRate, nowMs);
  const delivery = micCaptureDelivery.status();
  if (!delivery) return;
  session.noteMicCaptureLoss(delivery.generation, delivery.lossMs);
  // A phone falling behind real time is what grows the frontier correction,
  // and nothing else names it. Edge-logged, with a little hysteresis.
  const fallingBehind = delivery.ratio !== null
    && delivery.ratio < (micCaptureFallingBehind ? 0.995 : 0.99);
  if (fallingBehind !== micCaptureFallingBehind) {
    micCaptureFallingBehind = fallingBehind;
    console.warn('[mic-capture]', JSON.stringify({ fallingBehind, ...delivery }));
  }
}

/**
 * Tells the mixer, every tick, how much of the publishing capture's audio is in
 * transit. Every tick rather than per report: while reports lag or stop, the
 * estimate keeps growing, and that is when the mixer must not wait for it.
 */
function noteMicTransit(nowMs: number) {
  const generation = micRuntime.mediaGeneration;
  if (generation === null) return;
  const transit = micUplinkBacklog.estimate(nowMs);
  if (transit?.generation !== generation) return;
  session.noteMicTransitBacklog(transit.generation, transit.backlogMs);
}

const micWebTransportReport = new MicWebTransportReport();

/** Logs each new reason a WebTransport attempt did not take, and the retry that then did. */
function reportMicWebTransportFailure(health: AudioUplinkHealth) {
  const record = micWebTransportReport.observe(health);
  if (record) console.warn('[mic-webtransport]', JSON.stringify(record));
}

/**
 * Logs captured Mic audio that has not reached Relay yet (see MicUplinkBacklog)
 * when it builds up, while it lasts, and when it clears.
 */
function noteMicUplinkBacklog(health: AudioUplinkHealth, sampleRate: number, nowMs: number) {
  const edge = micUplinkBacklog.observeHealth({
    generation: health.captureGeneration,
    capturedSamples: health.capturedSamples,
    capturedAtPerformanceMs: health.capturedAtPerformanceMs,
    sampleRate,
    atMs: nowMs,
  });
  if (!edge) return;
  console.warn('[mic-uplink-backlog]', JSON.stringify({
    ...edge,
    mediaPath: micMediaPath(),
    frontierCorrectionMs: Math.round(session.micFrontierCorrectionMs),
    micHeadroomMs: session.health().micHeadroomMs,
  }));
}

/**
 * A fold, or the undoing of one, is inaudible in the mix, but it moves the Mic
 * timeline under every measurement that holds Mic positions; evidence collected
 * across it would splice two placements of the same audio. Applied timing
 * stays: the move does not change what is heard when.
 */
function reportMicTimelineFolds(nowMs = performance.now()) {
  const folds = session.micTimelineFoldCount;
  const unfolds = session.micTimelineUnfoldCount;
  if (folds === reportedMicTimelineFolds && unfolds === reportedMicTimelineUnfolds) return;
  if (folds !== reportedMicTimelineFolds) {
    reportedMicTimelineFolds = folds;
    console.warn('[mic-timeline]', JSON.stringify({
      reason: 'capture-loss-folded',
      folds,
      ...session.lastMicTimelineFold,
      correctionAfterMs: Math.round(session.micFrontierCorrectionMs),
      delivery: micCaptureDelivery.status(),
    }));
  }
  if (unfolds !== reportedMicTimelineUnfolds) {
    reportedMicTimelineUnfolds = unfolds;
    console.warn('[mic-timeline]', JSON.stringify({
      reason: 'capture-loss-unfolded',
      unfolds,
      ...session.lastMicTimelineUnfold,
      correctionAfterMs: Math.round(session.micFrontierCorrectionMs),
      delivery: micCaptureDelivery.status(),
    }));
  }
  calibration.restartWorkingEvidence(nowMs);
  if (contentCalibrationValidator.collecting) contentCalibrationValidator.cancel(nowMs);
  // Only a run in flight: resetting an idle or failed one would play the probe
  // again mid-song.
  if (probeStatus(nowMs).active || bootProbe.hasMicLeg) abandonProbeRun();
}

/** Who a diagnostic line is about: the room nickname plus a stable id prefix. */
function participantLogLabel(participantId: string) {
  const nickname = participants.participant(participantId)?.nickname ?? null;
  return { id: participantId.replace(/^participant-/, '').slice(0, 8), nickname };
}

/** A playback tab in a diagnostic line: its participant plus a transport id prefix. */
function playbackLogLabel(identity: PlaybackIdentity | null) {
  if (!identity) return null;
  return { ...participantLogLabel(identity.participantId), tab: identity.transportId.replace(/^playback-/, '').slice(0, 8) };
}

/**
 * One journal line per step of a song handoff, the move of the room song's
 * playback to a new Mic owner's tab. Without it, a singer left with no player
 * and no Change song button could not be told apart from a handoff that never
 * started, timed out, or is still waiting on another tab.
 */
function logSongHandoff(event: string, fields: Record<string, unknown>) {
  console.warn('[song-handoff]', JSON.stringify({ event, ...fields }));
}

/** A client-supplied reason, kept only if it is a short kebab-case token. */
function journalToken(value: unknown) {
  return typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value) ? value : null;
}

let micRecoveryLogGeneration: number | null = null;
let micRecoveryLogSequence = 0;
function reportMicRecovery(health: AudioUplinkHealth) {
  const recovery = health.transport.recovery;
  if (!recovery || recovery.sequence === 0) return;
  if (micRecoveryLogGeneration !== health.captureGeneration) {
    micRecoveryLogGeneration = health.captureGeneration;
    micRecoveryLogSequence = 0;
  }
  for (const event of recovery.events ?? []) {
    if (event.sequence <= micRecoveryLogSequence) continue;
    console.warn('[mic-recovery]', JSON.stringify({ captureGeneration: health.captureGeneration,
      ...recovery, ...event, events: undefined }));
    micRecoveryLogSequence = event.sequence;
  }
}

let lastMicDeviceReportKey: string | null = null;

/**
 * Names the device and microphone behind the live capture, once per capture
 * and again if either changes, so the level and probe lines around it can be
 * traced to a singer's phone or headset.
 */

function reportMicDevice(health: AudioUplinkHealth) {
  const ownerId = participants.micOwnerId;
  const key = JSON.stringify([ownerId, health.captureGeneration, health.captureGenerationReason, health.capture]);
  if (key === lastMicDeviceReportKey) return;
  lastMicDeviceReportKey = key;
  noteBackingFollowOwner(ownerId, health.capture?.inputLabel ?? null);
  console.log('[mic-device]', JSON.stringify({
    participant: ownerId ? participantLogLabel(ownerId) : null,
    captureGeneration: health.captureGeneration,
    captureGenerationReason: health.captureGenerationReason ?? null,
    device: health.capture?.device ?? null,
    inputLabel: health.capture?.inputLabel ?? null,
    sampleRate: micRuntime.sampleRate,
    voiceProcessing: health.capture === null ? null : {
      echoCancellation: health.capture.echoCancellation,
      noiseSuppression: health.capture.noiseSuppression,
      autoGainControl: health.capture.autoGainControl,
    },
    audioSessionType: health.capture?.audioSessionType ?? null,
    gainDb: session.micGainDb,
    premixed: session.micPremixed,
    // A page keeps the scripts it loaded. On 2026-10-16 a Mic in Germany ran
    // an app.js from before Opus and sent PCM at six times the bitrate; only
    // missing fields gave it away. null: the page predates sending its build.
    pageBuild: micRuntime.publisher?.pageBuild ?? null,
    relayBuild: relayBuild.current(),
    codec: health.transport.codec ?? null,
    codecBitrate: health.transport.codecBitrate ?? null,
  }));
}

/** What the Mic owner's local file is called, as shown to the room; null when unnamed. */
let localFileTitle: string | null = null;
/** The Mic owner's phone reports its local file playing (set-local-file). */
let localFilePlaying = false;

/**
 * A local file's name as the room and Take history show it: 80 whole
 * characters at most. Cutting at 80 UTF-16 units left half an emoji (a lone
 * surrogate) that Take metadata kept as U+FFFD for good.
 */
function sanitizeLocalFileTitle(value: unknown) {
  return normalizeDisplayText(value, 80, 160);
}

/** A registration's Mic gain, clamped like set-mix; null when it names none. */
function requestedMicGainDb(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(MAX_MIC_GAIN_DB, value));
}

/** Gives the new Mic owner the gain its device asked for, or the default for a device with none. */
function restoreMicGainFor(participantId: string, requestedGainDb: number | null) {
  const gainDb = requestedGainDb ?? DEFAULT_MIC_GAIN_DB;
  const previousGainDb = session.micGainDb;
  console.log('[mic-gain]', JSON.stringify({
    reason: 'owner-changed',
    participant: participantLogLabel(participantId),
    previousGainDb,
    gainDb,
    fromDevice: requestedGainDb !== null,
  }));
  if (gainDb === previousGainDb) return;
  // Not `micLevel.noteMicGainChanged`: the level history still describes the
  // previous singer, and the new owner's capture boundary resets it anyway.
  session.setMicGainDb(gainDb);
  broadcastJson(mixSettingsPayload());
}

/**
 * Names where the singer's page played its chime. On 2026-12-12 a USB Mic that
 * hears the chime on most nights heard none of three, one of them in silence,
 * and nothing said whether the sound had gone to headphones.
 */
function logProbeOutput(payload: Record<string, unknown>) {
  const timing = sanitizeProbeTimingDiagnostics(payload.timingDiagnostics);
  console.log('[probe-output]', JSON.stringify({
    requestId: Number.isSafeInteger(payload.requestId) ? payload.requestId : null,
    outputLabel: displayText(payload.outputLabel, MAX_INPUT_LABEL_LENGTH),
    baseLatencyMs: timing?.baseLatencyMs ?? null,
    outputLatencyMs: timing?.outputLatencyMs ?? null,
  }));
}

function resetMicAudibility() {
  probeSilenceHold.reset();
  probeVoiceHold.reset();
  const events = micAudibility.reset();
  micAudibilityReceiverBaseline = null;
  if (events.length > 0) {
    console.warn('[mic-audibility]', JSON.stringify({ events, reason: 'capture-boundary' }));
  }
}

function reportMicAudibility(result: MicAudibilityResult, nowMs: number) {
  // Receiver deltas are per window so a log line says what this second did,
  // not what the capture has accumulated since it started.
  const receiver = micRuntime.receiverStats();
  const baseline = micAudibilityReceiverBaseline;
  micAudibilityReceiverBaseline = receiver;
  if (result.events.length === 0) return;

  const delta = (key: 'receivedPackets' | 'emittedPackets' | 'lostPackets' | 'latePackets'
    | 'reorderedPackets' | 'futurePackets' | 'invalidSampleRangePackets') => (
    receiver && baseline && receiver[key] >= baseline[key]
      ? receiver[key] - baseline[key]
      : null
  );
  const uplink = micRuntime.uplinkHealthPayload(nowMs);
  const health = session.health();
  console.warn('[mic-audibility]', JSON.stringify({
    events: result.events,
    window: {
      ...result.window,
      receivedFraction: Number(result.window.receivedFraction.toFixed(3)),
      missingFraction: Number(result.window.missingFraction.toFixed(3)),
      receivedRmsDbfs: result.window.receivedRmsDbfs === null
        ? null
        : Math.round(result.window.receivedRmsDbfs),
    },
    mediaPath: micMediaPath(),
    micStreaming: micStreaming(nowMs),
    micFrameAgeMs: micRuntime.frameAgeMs(nowMs),
    uplinkBacklogMs: micUplinkBacklog.status()?.backlogMs ?? null,
    receiverWindow: receiver ? {
      received: delta('receivedPackets'),
      emitted: delta('emittedPackets'),
      lost: delta('lostPackets'),
      late: delta('latePackets'),
      reordered: delta('reorderedPackets'),
      future: delta('futurePackets'),
      invalidSampleRange: delta('invalidSampleRangePackets'),
      buffered: receiver.bufferedPackets,
    } : null,
    retransmit: micRuntime.retransmitStats(),
    mix: {
      requestedMicAdvanceMs: Math.round(session.requestedMicAdvanceMs),
      appliedMicAdvanceMs: Math.round(session.appliedMicAdvanceMs),
      micFrontierCorrectionMs: Math.round(session.micFrontierCorrectionMs),
      micHeadroomMs: health.micHeadroomMs,
      micGapMs: health.micGapMs,
      micConcealedMs: Math.round((session.micConcealedSampleCount / MIX_SAMPLE_RATE) * 1000),
      micClockDrift: micClockDrift.estimate(),
      micClockTrimPpm: session.micClockTrimPpm,
      micAnchorExcessMs: micClockDrift.anchorExcessMs(),
      micRmsDbfs: health.micRmsDbfs === null ? null : Math.round(health.micRmsDbfs),
    },
    phone: uplink ? {
      reportAgeMs: uplink.reportAgeMs,
      inputMuted: uplink.inputMuted,
      inputGapActive: uplink.inputGapActive ?? null,
      captureLevel: uplink.captureLevel,
      captureDispatch: uplink.captureDispatch ?? null,
      droppedSamples: uplink.droppedSamples,
      transport: uplink.transport,
    } : null,
  }));
}

function bootProbeContext() {
  return {
    sessionGeneration: session.generation,
    micGeneration: session.micGeneration,
    backingGeneration: session.backingGeneration,
    micSourceRate: micRuntime.sampleRate,
    backingSourceRate: backingRuntime.sampleRate,
  };
}

function currentDeltaMs(nowMs: number) {
  return robotDeltaIsFresh(nowMs) ? robotPlayerOffset.offsetMs(nowMs)! : 0;
}

function maybeReapplyBootCalibration(nowMs: number) {
  calibrationAlignment.reapplyBoot(nowMs);
}

const youtubeTimelineTimer = setInterval(() => {
  const nowMs = performance.now();
  choir?.tick(nowMs);
  refreshLiveMicNetworkCompensation();
  noteCalibrationAuthority(nowMs);
  logMicReadHeadEvents();

  refreshPreparedSongHandoff(nowMs);
  if (
    youtubeTimeline.hasTelemetry
    && nowMs - lastTelemetryTimelineBroadcastAtMs >= TIMELINE_STATUS_REFRESH_MS
  ) {
    broadcastJson(youtubeTimeline.statusPayload(nowMs));
    broadcastJson(youtubeTimeline.roomStatusPayload(nowMs));
  }

  const expiredRoomSongCommand = roomSongCommands.sweep(nowMs);
  if (expiredRoomSongCommand) {
    broadcastRoomSongCommandFailure(expiredRoomSongCommand.commandId, 'command-timeout', nowMs);
    broadcastJson(roomSongCommandStatusPayload(nowMs));
  }

  observeProbeTakeStandIn(nowMs);
  calibrationCoordinator.tick(nowMs);

  if (session.active && nowMs - lastMixHealthAt >= MIX_HEALTH_INTERVAL_MS) {
    lastMixHealthAt = nowMs;
    broadcastJson(mixHealthPayload());
  }

  sweepPreparedSongHandoff(nowMs);

  const presenceSweep = participants.sweep(Date.now());
  if (presenceSweep.releasedMicOwnerId && presenceSweep.micOwnerEffects) {
    applyMicOwnerEffects(presenceSweep.micOwnerEffects, nowMs, {
      afterQualityEvent: () => {
        micTransportGrace.cancel();
        clearMicMediaAuthority();
      },
      publishFullHandoffStatus: false,
    });
  }
  if (presenceSweep.changed) broadcastSessionStatus();

  broadcastProductStatus(nowMs);
}, TIMELINE_STATUS_REFRESH_MS);

function validSampleRate(value: unknown) {
  const sampleRate = Number(value);
  return Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 192_000
    ? sampleRate
    : null;
}

function validCaptureGeneration(value: unknown) {
  const generation = Number(value);
  return Number.isInteger(generation) && generation >= 0 && generation <= 0xffff_ffff
    ? generation >>> 0
    : null;
}

function validSampleCursor(value: unknown) {
  const cursor = Number(value);
  if (!Number.isSafeInteger(cursor) || cursor < 0) return null;
  return cursor;
}

function validAudioPacketVersion(value: unknown): 1 | 2 | null {
  if (value === undefined || value === null) return 1;
  const version = Number(value);
  return version === 1 || version === 2 ? version : null;
}

const queryProtocol = createRelayQueryProtocol<RelaySocket>({
  sendJson,
  sessionStatusPayload: () => sessionStatusPayload(),
  productStatusPayload: () => productStatusPayload(),
  takeStatusPayload: () => takeStatusMessage(),
  roomSongStatusPayload: () => youtubeTimeline.roomStatusPayload(),
  roomSongCommandStatusPayload: () => roomSongCommandStatusPayload(),
  youtubeTimelineStatusPayload: () => youtubeTimeline.statusPayload(),
  sourceStatusPayload: () => sourceStatusPayload(),
  timingCalibrationStatusPayload: () => timingCalibrationStatusPayload(),
});

/**
 * RoomSongCommandRuntime has accepted a room command. The sender hears so
 * first; the target tab is asked to apply it only if it is still the one
 * pending for that tab.
 */
function roomSongCommandAccepted(
  socket: RelaySocket,
  command: AcceptedRoomSongCommand,
  duplicate: boolean,
  nowMs: number,
) {
  sendJson(socket, {
    type: 'room-song-command-accepted',
    commandId: command.commandId,
    revision: command.revision,
    duplicate,
  });

  const stillPending = roomSongCommands.pendingForTarget(command.target, nowMs);
  if (stillPending?.commandId === command.commandId) {
    playbackTransport.send(command.target, roomSongCommandApplyPayload(command));
  }

  broadcastJson(roomSongCommandStatusPayload(nowMs));
}

/**
 * A playback tab reports it is ready for a song handoff. SongSession decides
 * whether the handoff id is current; if it is, the commit goes out.
 */
function songHandoffReady(identity: PlaybackIdentity, handoffId: unknown) {
  const plan = youtubeTimeline.markHandoffReady(identity, handoffId, participants.micOwnerId);
  if (!plan) return;
  logSongHandoff('commit', { handoffId: plan.handoffId, to: playbackLogLabel(identity) });

  sendHandoffPlan('song-handoff-commit', plan);
  broadcastJson(youtubeTimeline.statusPayload());
  broadcastJson(youtubeTimeline.roomStatusPayload());
}

/**
 * A playback tab could not take the handoff; SongSession defers it. A target
 * that fails while still preparing is not deferred, because it is already
 * preparing. Its reason (for example youtube-error-150) is still journaled.
 */
function songHandoffFailed(identity: PlaybackIdentity, handoffId: unknown, reason: unknown) {
  const liveTarget = handoffId === youtubeTimeline.handoffId()
    && youtubeTimeline.handoffTarget()?.transportId === identity.transportId;
  const deferred = youtubeTimeline.deferHandoff(identity, handoffId);
  if (liveTarget) {
    logSongHandoff(deferred ? 'target-retry' : 'target-failed', {
      handoffId,
      to: playbackLogLabel(identity),
      reason: journalToken(reason),
    });
  }
  if (!deferred) return;

  broadcastJson(youtubeTimeline.statusPayload());
  broadcastJson(youtubeTimeline.roomStatusPayload());
}

/**
 * The handoff target says why it is still not ready. Journal only: the
 * watchdog still decides when the handoff ends. Only the live handoff's
 * target is heard, and every field is bounded before it reaches the log.
 */
function songHandoffStalled(identity: PlaybackIdentity, payload: Record<string, unknown>) {
  const target = youtubeTimeline.handoffTarget();
  const handoffId = youtubeTimeline.handoffId();
  if (!target || payload.handoffId !== handoffId || target.transportId !== identity.transportId) return;
  const finiteOrNull = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
  logSongHandoff('target-stalled', {
    handoffId,
    to: playbackLogLabel(identity),
    blocker: journalToken(payload.blocker),
    playerState: finiteOrNull(payload.playerState),
    buffered: finiteOrNull(payload.buffered),
    muted: typeof payload.muted === 'boolean' ? payload.muted : null,
  });
}

/**
 * A playback tab's identity is registered. It gets the room as it is, then
 * anything still waiting on it: a prepared handoff, and a room command.
 */
function playbackRegistered(socket: RelaySocket, identity: PlaybackIdentity) {
  sendJson(socket, {
    type: 'playback-registered',
    playbackTransportId: identity.transportId,
    playbackGeneration: identity.generation,
  });
  sendJson(socket, youtubeTimeline.roomStatusPayload());
  sendJson(socket, roomSongCommandStatusPayload());

  const pendingPlan = youtubeTimeline.handoffPlanForTarget(identity);
  if (pendingPlan) sendHandoffPlan('song-handoff-prepare', pendingPlan);

  const pendingCommand = roomSongCommands.pendingForTarget(identity, performance.now());
  if (pendingCommand) playbackTransport.send(identity, roomSongCommandApplyPayload(pendingCommand));
}

/**
 * SongSession has accepted a playback tab's telemetry. Publishes what changed
 * and finishes whatever the telemetry completed: a room command, a handoff.
 */
function youtubeTelemetryAccepted(input: {
  socket: RelaySocket;
  acceptedIdentity: PlaybackIdentity;
  nowMs: number;
  timelineStatus: ReturnType<typeof youtubeTimeline.statusPayload>;
  completesCommandId?: string | null;
  handoffCompleted?: boolean;
  handoffId?: string | null;
  previousLeader?: PlaybackIdentity | null;
}) {
  playbackTransport.register(input.socket, input.acceptedIdentity);
  input.socket.telemetryRejectedReason = undefined;

  // Before anything reads the mapping: a rate change invalidates it, and the
  // revocation publishes its own timing status.
  const revoked = revokeContentMappingOnRateChange(input.timelineStatus.playbackRate);

  if (
    !revoked
    && Number(input.timelineStatus.state) !== 1
    && cancelActiveContentValidation(input.nowMs)
  ) {
    broadcastJson(timingCalibrationStatusPayload());
  }

  choir?.sweep(input.nowMs);
  refreshPreparedSongHandoff(input.nowMs);
  lastTelemetryTimelineBroadcastAtMs = performance.now();
  broadcastJson(input.timelineStatus);
  broadcastJson(youtubeTimeline.roomStatusPayload(input.nowMs));

  if (input.completesCommandId && roomSongCommands.complete(input.completesCommandId)) {
    broadcastJson({
      type: 'room-song-command-complete',
      commandId: input.completesCommandId,
      revision: roomSongCommands.revision,
    });
    broadcastJson(roomSongCommandStatusPayload(input.nowMs));
  }

  if (input.handoffCompleted && input.handoffId) {
    logSongHandoff('complete', {
      handoffId: input.handoffId,
      from: playbackLogLabel(input.previousLeader ?? null),
      to: playbackLogLabel(input.acceptedIdentity),
    });
    if (input.previousLeader) {
      playbackTransport.send(input.previousLeader, {
        type: 'song-handoff-release',
        handoffId: input.handoffId,
        videoId: input.timelineStatus.videoId ?? null,
      });
    }
    playbackTransport.send(input.acceptedIdentity, {
      type: 'song-handoff-complete',
      handoffId: input.handoffId,
    });
  }
}

type RecordingMicGapHealthBaseline = {
  takeId: string;
  captureGeneration: number;
  inputGapSamples: number;
  inputGapActive: boolean;
};

let recordingMicGapHealthBaseline: RecordingMicGapHealthBaseline | null = null;

function noteRecordingMicGapHealth(health: AudioUplinkHealth) {
  const takeId = takeController.recordingTakeId;
  if (!takeId || health.inputGapActiveObserved !== true) {
    recordingMicGapHealthBaseline = null;
    return false;
  }

  const previous = recordingMicGapHealthBaseline;
  const current: RecordingMicGapHealthBaseline = {
    takeId,
    captureGeneration: health.captureGeneration,
    inputGapSamples: health.inputGapSamples,
    inputGapActive: health.inputGapActive === true,
  };
  recordingMicGapHealthBaseline = current;

  // The first explicit source-health snapshot inside a Take is only a baseline.
  // A cumulative delta first observed after Start may have happened before the
  // recording boundary, so attributing it would create a permanent false
  // positive in Take metadata. Subsequent same-generation snapshots bound the
  // event entirely inside this recording's observed source-health window.
  if (
    !previous
    || previous.takeId !== takeId
    || previous.captureGeneration !== health.captureGeneration
  ) return false;

  if (
    previous.inputGapActive !== true
    && health.inputGapSamples > previous.inputGapSamples
  ) {
    return takeController.noteQualityEvent('mic-input-gap');
  }
  return false;
}

const takeCommands = createTakeCommandHandlers<RelaySocket>({
  controller: takeController,
  admission: (nowMs) => productStatusPayload(nowMs).actions,
  frameBoundary: takeFrameBoundary,
  songAt: takeSongSnapshot,
  timingAtStart: (nowMs) => ({
    appliedCalibrationKind: session.renderedCalibrationKind,
    estimateSource: session.alignment.calibratedMicLagMs === null && fallbackPlacement.placed
      ? 'sample-song'
      : null,
    calibrationError: calibration.status().error ?? probeStatus(nowMs).error ?? null,
  }),
  // Every command gets exactly one reply, so the replies are the journal.
  send: (socket, message) => {
    console.warn('[take-command]', JSON.stringify({
      command: message.command,
      accepted: message.type === 'take-command-accepted',
      reason: message.reason ?? null,
      takeId: message.takeId ?? null,
      participant: socket.participantId ? participantLogLabel(socket.participantId) : null,
    }));
    sendJson(socket, message);
  },
});

const commandProtocol = createRelayCommandProtocol<RelaySocket>({
  ...takeCommands,
  releaseMic: (socket) => {
    if (!socket.participantId) return;
    const result = participants.releaseMic(socket.participantId);
    if (!result.ok) return;

    releaseMicLease(socket, socket.participantId, result.effects);
  },
  roomSongCommand: (socket, payload) => {
    if (!socket.participantId) {
      rejectRoomSongCommand(socket, payload.commandId, 'participant-required');
      return;
    }

    const playbackIdentity = playbackTransport.identity(socket);
    if (!playbackIdentity || playbackIdentity.participantId !== socket.participantId) {
      rejectRoomSongCommand(socket, payload.commandId, 'playback-transport-required');
      return;
    }

    const parsed = parseRoomSongCommand(payload);
    if (!parsed.ok) {
      rejectRoomSongCommand(socket, payload.commandId, parsed.reason);
      return;
    }

    const nowMs = performance.now();
    const decision = roomSongCommands.begin(
      parsed.request,
      socket.participantId,
      playbackIdentity,
      participants.micOwnerId,
      youtubeTimeline.statusPayload(nowMs) as Record<string, unknown>,
      nowMs,
    );
    if (!decision.ok) {
      rejectRoomSongCommand(socket, parsed.request.commandId, decision.reason);
      return;
    }

    if (!decision.duplicate && decision.command.body.action === 'load'
        && decision.command.issuedByParticipantId === participants.micOwnerId) {
      const handoffId = youtubeTimeline.handoffId();
      const target = youtubeTimeline.handoffTarget();
      if (youtubeTimeline.cancelHandoff()) {
        logSongHandoff('cancelled', { handoffId, reason: 'song-replaced' });
        if (target) playbackTransport.send(target, { type: 'song-handoff-cancelled' });
        broadcastJson(youtubeTimeline.statusPayload(nowMs));
        broadcastJson(youtubeTimeline.roomStatusPayload(nowMs));
      }
      if (decision.replacedCommandId) {
        broadcastRoomSongCommandFailure(decision.replacedCommandId, 'song-replaced', nowMs);
      }
    }
    roomSongCommandAccepted(socket, decision.command, decision.duplicate, nowMs);
  },
  roomSongCommandFailed: (socket, payload) => {
    const playbackIdentity = playbackTransport.identity(socket);
    if (!playbackIdentity) return;
    const nowMs = performance.now();
    const pendingCommand = roomSongCommands.pendingForTarget(playbackIdentity, nowMs);
    if (
      pendingCommand
      && payload.commandId === pendingCommand.commandId
      && roomSongCommands.fail(playbackIdentity, pendingCommand.commandId)
    ) {
      broadcastRoomSongCommandFailure(pendingCommand.commandId, 'playback-failed', nowMs);
      broadcastJson(roomSongCommandStatusPayload(nowMs));
    }
  },
  songHandoffReady: (socket, payload) => {
    const playbackIdentity = playbackTransport.identity(socket);
    if (!playbackIdentity) return;
    songHandoffReady(playbackIdentity, payload.handoffId);
  },
  songHandoffFailed: (socket, payload) => {
    const playbackIdentity = playbackTransport.identity(socket);
    if (!playbackIdentity) return;
    songHandoffFailed(playbackIdentity, payload.handoffId, payload.reason);
  },
  songHandoffStalled: (socket, payload) => {
    const playbackIdentity = playbackTransport.identity(socket);
    if (!playbackIdentity) return;
    songHandoffStalled(playbackIdentity, payload);
  },
  participantRename: (socket, payload) => {
    if (!socket.participantId) return;
    if (participants.rename(socket.participantId, payload.nickname, Date.now())) {
      broadcastSessionStatus();
    } else {
      sendJson(socket, sessionStatusPayload());
    }
  },
  rejectMicReservation: (socket) => {
    sendJson(socket, {
      type: 'error',
      message: 'Microphone ownership is committed by publisher registration, not reserved separately.',
    });
  },
  playbackMicIntent: (socket) => {
    const playbackIdentity = playbackTransport.identity(socket);
    if (!playbackIdentity || playbackIdentity.participantId !== socket.participantId) return;
    playbackTransport.noteMicIntent(socket, performance.now());
    sendJson(socket, { type: 'playback-mic-intent-registered' });
  },
  playbackHello: (socket, payload) => {
    if (!socket.participantId) return;
    const transportId = normalizePlaybackTransportId(payload.playbackTransportId);
    const generation = normalizePlaybackGeneration(payload.playbackGeneration);
    if (!transportId || generation === null) {
      sendJson(socket, { type: 'error', message: 'Invalid playback transport identity.' });
      return;
    }

    const playbackIdentity = playbackTransport.register(socket, {
      participantId: socket.participantId,
      transportId,
      generation,
    });
    playbackRegistered(socket, playbackIdentity);
    return;
  },
  youtubeTelemetry: (socket, payload) => {
    const registeredPlaybackIdentity = playbackTransport.identity(socket);
    const playbackParticipantId = socket.participantId;
    const playbackTransportId = registeredPlaybackIdentity?.transportId
      ?? normalizePlaybackTransportId(payload.playbackTransportId);
    const playbackGeneration = registeredPlaybackIdentity?.generation
      ?? normalizePlaybackGeneration(payload.playbackGeneration);

    if (!playbackParticipantId || !playbackTransportId || playbackGeneration === null) {
      reportTelemetryRejected(socket, 'invalid-identity');
      return;
    }

    const acceptedIdentity = {
      participantId: playbackParticipantId,
      transportId: playbackTransportId,
      generation: playbackGeneration,
    };
    const nowMs = performance.now();
    const pendingMedia = roomSongCommands.pendingForTarget(acceptedIdentity, nowMs);
    const activatesPlayback = pendingMedia && (pendingMedia.body.desired.mustApplyPosition
      || pendingMedia.body.desired.state === 1);
    const roomTelemetry = activatesPlayback ? payload
      : youtubeTimeline.projectTelemetry(payload, acceptedIdentity, nowMs);
    const commandGate = roomSongCommands.gateTelemetry(
      roomTelemetry,
      acceptedIdentity,
      youtubeTimeline.statusPayload(nowMs) as Record<string, unknown>,
      nowMs,
    );
    if (!commandGate.ok) {
      reportRoomSongTelemetryRejected(socket, commandGate.reason);
      return;
    }

    // Activate only in the same transaction that accepts the media proof. A
    // rejected packet must leave the dormant representation available for retry.
    const result = youtubeTimeline.update(
      payload,
      acceptedIdentity,
      participants.micOwnerId,
      nowMs,
      { activatePlayback: Boolean(activatesPlayback
        && (commandGate.completesCommandId || [1, 3].includes(Number(payload.state)))) },
    );
    if (result.accepted) {
      const timelineStatus = youtubeTimeline.statusPayload(nowMs);
      const a = payload.captureAnchor as Record<string, unknown> | null;
      if (socket.participantId === participants.micOwnerId && a) {
        sampleSongFallback.observe('mic', {
          videoId: String(payload.videoId), state: Number(payload.state),
          playbackRate: Number(payload.playbackRate),
          mediaSeconds: Number(payload.currentTime) + Number(a.mediaDeltaSeconds) * Number(payload.playbackRate),
          generation: Number(a.generation), sampleRate: Number(a.sampleRate),
          sampleIndex: Number(a.sampleIndex), uncertaintyMs: Number(a.uncertaintyMs),
        }, nowMs);
      }
      refreshLiveMicNetworkCompensation();
      youtubeTelemetryAccepted({
        socket,
        acceptedIdentity,
        nowMs,
        timelineStatus,
        completesCommandId: commandGate.completesCommandId,
        handoffCompleted: result.handoffCompleted,
        handoffId: result.handoffId,
        previousLeader: result.previousLeader,
      });
    } else {
      reportTelemetryRejected(socket, result.reason ?? 'invalid-telemetry');
    }
    return;
  },

  setVocalFineTune: (socket, payload) => {
    if (!requireMicOwnerCommand(socket, 'set-vocal-fine-tune')) return;
    const nextFineTune = Number(payload.valueMs);
    if (Number.isFinite(nextFineTune)) {
      session.setAlignment({
        fineTuneMs: Math.max(-MAX_VOCAL_FINE_TUNE_MS, Math.min(MAX_VOCAL_FINE_TUNE_MS, nextFineTune)),
      });
      broadcastJson(sourceStatusPayload());
      broadcastJson(timingCalibrationStatusPayload());
    }
    return;
  },
  setMix: (socket, payload) => {
    if (!requireMicOwnerCommand(socket, 'set-mix')) return;
    const nextGain = Number(payload.micGainDb);
    if (Number.isFinite(nextGain)) {
      const previousGainDb = session.micGainDb;
      session.setMicGainDb(Math.max(0, Math.min(MAX_MIC_GAIN_DB, nextGain)));
      // A gain change is the fix the level warning asks for; answer it now
      // rather than on the next periodic product status.
      if (micLevel.noteMicGainChanged(previousGainDb, session.micGainDb)) {
        reportMicLevel('gain');
        broadcastProductStatus();
      }
    }
    // `songLevel` remains accepted on the old wire shape for compatibility,
    // but Song is now a server-owned 100% reference and cannot be mutated by
    // any client authority.
    broadcastJson(mixSettingsPayload());
    return;
  },
  setLocalFile: (socket, payload) => {
    if (!requireMicOwnerCommand(socket, 'set-local-file')) return;
    // A file change on the same premixed capture; the mode itself changes
    // only with a new capture registration.
    if (!session.micPremixed) return;
    localFileTitle = sanitizeLocalFileTitle(payload.title);
    if (typeof payload.playing === 'boolean') localFilePlaying = payload.playing;
    if (localFilePlaying) takeController.noteLocalFileHeard(localFileTitle);
    broadcastProductStatus();
    return;
  },
  audioUplinkHealth: (socket, payload) => {
    const health = parseAudioUplinkHealth(payload);
    if (!health) return;

    const nowMs = performance.now();
    const accepted = micRuntime.noteUplinkHealth(socket, health, nowMs, {
      playable: micPlayable(nowMs), headroomMs: session.health().micHeadroomMs,
    });
    if (accepted) noteRecordingMicGapHealth(health);
    if (accepted) { reportMicDevice(health); reportMicRecovery(health); }
    if (accepted) noteMicCaptureDelivery(health, nowMs);
    if (accepted) reportMicWebTransportFailure(health);
    return;
  },
  micEnded: (socket, payload) => {
    // Journal only: the socket closing right after still does the work.
    const reason = micEndedReason(payload);
    if (!reason || !socket.participantId || !micRuntime.isPublisher(socket)) return;
    console.log('[mic-ended]', JSON.stringify({
      participant: participantLogLabel(socket.participantId),
      reason,
      captureGeneration: micRuntime.mediaGeneration,
      owner: participants.micOwnerId === socket.participantId,
    }));
  },
  micPresenceTelemetry: (socket, payload) => {
    const presence = parseMicPresenceTelemetry(payload);
    const nowMs = performance.now();
    if (
      !presence
      || !socket.participantId
      || socket.participantId !== participants.micOwnerId
      || socket.participantId !== micRuntime.mediaOwnerId
      || micRuntime.mediaGeneration === null
      || presence.captureGeneration !== micRuntime.mediaGeneration
      || !micStreaming(nowMs)
    ) return;

    // Presence is display telemetry, not media authority. Any authenticated
    // socket for the current Mic owner may report it, but the server binds the
    // packet to the canonical media generation and rate-limits broadcast.
    if (
      Number.isFinite(socket.micPresenceTelemetryAt)
      && nowMs - socket.micPresenceTelemetryAt! < 60
    ) return;
    socket.micPresenceTelemetryAt = nowMs;
    // Rounded here too, so a page that still sends full precision does not
    // cost every listener for it.
    broadcastJson({
      type: 'room-mic-presence',
      version: 1,
      ownerId: micRuntime.mediaOwnerId,
      captureGeneration: micRuntime.mediaGeneration,
      ...micPresenceDisplayValues(presence),
    });
    return;
  },
  startTimingCalibration: (socket) => {
    if (!requireMicOwnerCommand(socket, 'start-timing-calibration')) return;
    const nowMs = performance.now();
    const calibrationAction = productStatusPayload(nowMs).actions;
    if (!calibrationAction.canStartCalibration) {
      switch (calibrationAction.startCalibrationBlockedReason) {
        case 'take-active':
          sendJson(socket, {
            type: 'calibration-command-rejected',
            reason: 'take-active',
          });
          return;
        case 'calibration-active':
          sendJson(socket, timingCalibrationStatusPayload());
          return;
        case 'sources-not-connected':
          calibration.fail('Connect both the Mic and Desktop Source before calibration.');
          return;
        case 'sources-not-streaming': {
          const silent = silentSides(nowMs);
          calibration.fail(
            `No audio arriving from the ${silent.join(' or ')}. `
            + 'Restart the backing source: on a development desktop the source page was probably reloaded, which drops the tab capture.',
          );
          return;
        }
        case 'phone-not-playing':
          calibration.fail('Play the song before calibration.');
          return;
        case 'robot-route-incomplete':
          // Not "connect your devices": on a Robot route the second leg is
          // this machine's own browser, and its recovery is the route unit.
          sendJson(socket, {
            type: 'calibration-command-rejected',
            reason: 'robot-route-incomplete',
          });
          return;
        case 'content-mapping-pending':
          sendJson(socket, {
            type: 'calibration-command-rejected',
            reason: 'content-mapping-pending',
          });
          return;
      }
      return;
    }

    if (calibrationAction.startCalibrationMode === 'boot-probe') {
      calibrationCoordinator.startManualBoot(nowMs);
      return;
    }

    contentCalibration.startManual(nowMs);
    return;
  },

});

/**
 * A Source seek that infrastructure authority accepted and the mapping
 * runtimes have classified. A follower correction Relay could map keeps the
 * mapping and starts a content transition; any other seek is destructive and
 * takes the single Robot mapping revocation, never a re-spelling of it.
 */
function sourceSeekClassified(input: {
  mappedFollowerCorrection: boolean;
  fromMediaTime: number;
  toMediaTime: number;
  preDeltaMs: number | null;
  referenceDeltaMs: number | null;
  context: CalibrationContext;
  nowMs: number;
}) {
  robotPlayerOffset.reset();

  if (input.mappedFollowerCorrection) {
    if (input.preDeltaMs !== null && input.referenceDeltaMs !== null) {
      beginRobotContentTransition(
        input.fromMediaTime,
        input.toMediaTime,
        input.preDeltaMs,
        input.referenceDeltaMs,
        input.context,
        input.nowMs,
      );
    }
    syncAppliedCalibration();
    broadcastJson(sourceStatusPayload());
    broadcastJson(timingCalibrationStatusPayload());
    return;
  }

  revokeRobotContentMapping({
    reason: 'The desktop player seeked during calibration. Start calibration again.',
  });
}

const infrastructureEventProtocol = createRelayInfrastructureEventProtocol<RelaySocket>({
  backingSongClock: (socket, payload) => {
    if (!backingRuntime.isSocket(socket) || socket.role !== 'backing' || !backingRuntime.isRobot) return;
    const observation = robotSongObservation;
    if (!observation) return;
    const at = Number(payload.observedAtUnixMs), observed = Number(observation.observedAtUnixMs);
    const delta = at - observed;
    // Chromium and bridge share this host's wall clock. Bound both age and skew;
    // no server arrival timestamp is used to pair their sample/media coordinates.
    if (!Number.isFinite(delta) || Math.abs(delta) > 500 || Math.abs(Date.now() - at) > 1000) {
      sampleSongFallback.clear('backing'); return;
    }
    const backingAnchor = {
      videoId: String(observation.videoId), state: Number(observation.state),
      playbackRate: Number(observation.playbackRate),
      mediaSeconds: Number(observation.mediaSeconds) + delta / 1000 * Number(observation.playbackRate),
      generation: Number(payload.generation), sampleRate: Number(payload.sampleRate),
      sampleIndex: Number(payload.sampleIndex), uncertaintyMs: 75,
    };
    sampleSongFallback.observe('backing', backingAnchor, performance.now());
    choir?.backingSongAnchor(backingAnchor, performance.now());
    refreshLiveMicNetworkCompensation();
  },
  backingSampleBoundary: (socket, payload) => {
    if (!backingRuntime.isSocket(socket) || socket.role !== 'backing' || !backingRuntime.isRobot) return;
    const requestId = Number(payload.requestId);
    const generation = validCaptureGeneration(payload.generation);
    const firstSampleIndex = Number(payload.firstSampleIndex);
    // This ACK is only a capture-transport lower bound. It deliberately does
    // not call noteBackingBoundary(): Browser/PipeWire may still deliver old
    // music after this cursor. The next binary frames translate this capture
    // cursor into the session timeline, then PCM evidence proves the segment.
    robotContentTransitionRuntime.acceptBackingBoundary({
      requestId,
      generation,
      firstSampleIndex,
      currentBackingGeneration: session.backingGeneration,
      context: calibrationContext(),
    });
    return;
  },
  robotPlayerStatus: (socket, payload) => {
    if (!sourceRuntime.isActiveRobot(socket)) return;
    const videoId = typeof payload.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(payload.videoId)
      ? payload.videoId
      : null;
    const errorCode = Number.isInteger(payload.errorCode) ? Number(payload.errorCode) : null;
    noteRobotPlayerStatus(videoId, errorCode);
    return;
  },
  robotPlayerOffset: (socket, payload) => {
    const offsetMs = Number(payload.offsetMs);
    if (!sourceRuntime.isActiveRobot(socket) || !Number.isFinite(offsetMs)) return;
    robotSongObservation = payload.songObservation && typeof payload.songObservation === 'object'
      ? payload.songObservation as Record<string, unknown> : null;
    const nowMs = performance.now();
    if (Math.abs(offsetMs) > ROBOT_PLAYER_OFFSET_MAX_ABS_MS) {
      // A minutes-wide media-position gap is a convergence problem, never an
      // acoustic timing measurement. This is a fail-closed fence, so it has to
      // invalidate the reference frame too: clearing only the tracker and the
      // mapper would leave the confirmed content result matching the live
      // context, ready to be re-applied as soon as a bounded residual arrives.
      revokeRobotContentMapping({
        reason: 'The Robot player jumped away from the room timeline.'
          + ' Rebuilding the Robot content mapping before calibration retries.',
      });
      return;
    }
    const diagnostic = payload.timingDiagnostics as Record<string, unknown> | undefined;
    robotOffsetTimingEvidence = { serverReceivedAtMs: nowMs, sessionGeneration: session.generation };
    for (const key of ['playerSeconds', 'targetSeconds', 'youtubeSeconds',
      'timelineDifferenceMs', 'timelineAgeMs', 'transportEstimateMs']) {
      const value = diagnostic?.[key];
      robotOffsetTimingEvidence[key] = typeof value === 'number' && Number.isFinite(value)
        && Math.abs(value) <= 1e12 ? value : null;
    }
    const timelineNow = currentTimelineStatus(nowMs);
    const delaySummary = timelineNow.state === 1 ? robotOffsetDelay.note(
      Number(diagnostic?.targetSeconds), Number(timelineNow.youtubeTime ?? timelineNow.serverTime),
      currentPlaybackRate(nowMs), nowMs,
    ) : null;
    robotOffsetTimingEvidence.targetDelayMs = timelineNow.state === 1 ? robotOffsetDelay.lastMs : null;
    if (delaySummary) console.warn('[robot-offset-delay]', JSON.stringify(delaySummary));
    // The source must report once after seek to permit its next correction.
    // Accept that control progress without granting alignment authority to a
    // still-converging player. Diagnostics above remain available either way.
    if (!robotPlayerOffset.record(offsetMs, nowMs)) return;
    const mapped = robotContentTimeline.notePlayerOffset(
      robotPlayerOffset.offsetMs(nowMs) ?? offsetMs,
      calibrationContext(),
      nowMs,
      currentPlaybackRate(nowMs),
    );
    if (mapped) requestRobotBackingBoundary(nowMs);
    return;
  },
  calibrationProbe: (socket, payload) => {
    const fromPublisher = micRuntime.isPublisher(socket);
    const target = payload.target === 'backing' ? 'backing' : 'mic';
    const fromActiveRobot = sourceRuntime.isActiveRobot(socket);
    // The Robot's notes for the second Mic's test tone, not the boot probe's.
    if (target === 'backing' && fromActiveRobot && choir?.robotProbeReply(payload, performance.now())) return;
    if (target === 'mic' ? fromPublisher : fromActiveRobot) {
      const nowMs = performance.now();
      if (payload.type === 'calibration-probe-played') {
        if (target === 'mic') logProbeOutput(payload);
        bootProbe.played({ requestId: payload.requestId, generation: payload.generation,
          timingDiagnostics: payload.timingDiagnostics }, nowMs);
      } else {
        bootProbe.failed(
          { requestId: payload.requestId, generation: payload.generation, reason: payload.reason },
          nowMs,
        );
      }
    }
    return;
  },
  sourceSeeked: (socket, payload) => {
    if (!infrastructureCapability.authenticated(socket)) {
      rejectInfrastructure(socket, 'Authenticate the active Source before reporting a seek.');
      return;
    }
    // `isRobotSource` is intentionally tri-state here: undefined means this
    // socket was never a Robot source, while true/false means it has entered
    // the Robot source lifecycle. Replacement clears the active flag to
    // false, but must not restore seek authority to that old socket.
    if (!sourceRuntime.canReportSeek(socket)) return;
    // Read the report before clearing anything: a field Number() cannot
    // convert throws, and the message is then dropped with the state intact.
    const requestedFollowerCorrection = payload.reason === 'follower-correction';
    const fromMediaTime = Number(payload.fromMediaTime);
    const toMediaTime = Number(payload.toMediaTime);
    sampleSongFallback.clear('backing');
    robotSongObservation = null;
    const nowMs = performance.now();
    robotContentTransitionRuntime.clearPendingBoundary();
    const context = calibrationContext();
    const preDeltaMs = robotContentTimeline.currentDeltaMs;
    const referenceDeltaMs = robotContentTimeline.referenceDeltaMs;
    // Source always converges gross media-time error. Only preserve the old
    // mapping through that seek when Relay already has a proven content anchor;
    // otherwise sourceSeekClassified() deliberately treats it as a
    // destructive bootstrap remap and clears stale transition state.
    const mappedFollowerCorrection = requestedFollowerCorrection
      && sourceRuntime.isActiveRobot(socket)
      && backingRuntime.isRobot
      && robotFollowerSeekMayPreserveMapping(nowMs)
      && robotContentTimeline.noteFollowerCorrection(
        fromMediaTime,
        toMediaTime,
        context,
        nowMs,
      );

    sourceSeekClassified({
      mappedFollowerCorrection,
      fromMediaTime,
      toMediaTime,
      preDeltaMs,
      referenceDeltaMs,
      context,
      nowMs,
    });
    return;
  },
});

const authenticationProtocol = createRelayAuthenticationProtocol<RelaySocket>({
  infrastructureAuthenticate: (socket, payload) => {
    if (!infrastructureCapability.authenticate(socket, payload.key)) {
      rejectInfrastructure(
        socket,
        'Infrastructure capability did not match this Relay deployment.',
      );
      return;
    }
    sendJson(socket, { type: 'infrastructure-authenticated' });
    return;
  },
  participantAuthenticate: (socket, payload) => {
    const authenticated = participantIdentityFromAuthentication(payload);
    if (
      authenticated.kind !== 'valid'
      || infrastructureCapability.authenticated(socket)
      || (socket.participantId !== undefined && socket.participantId !== authenticated.participantId)
    ) {
      sendJson(socket, {
        type: 'participant-auth-rejected',
        message: 'Participant identity did not match its private browser capability. Reload Relay.',
      });
      socket.close(1008, 'Participant capability mismatch.');
      return;
    }
    attachParticipantIdentity(socket, authenticated);
    socket.pageBuild = validPageBuild(payload.build);
    sendJson(socket, {
      type: 'participant-authenticated',
      participantId: authenticated.participantId,
      // A page whose build differs asks its user to reload (#487).
      build: relayBuild.current(),
    });
    return;
  },
});

/**
 * A Mic publisher has been admitted, its lease decided and its role
 * committed. Binds it as the media authority, retires whatever it replaces,
 * and only then applies the ownership change's timing and handoff effects.
 */
function publisherActivated(request: {
  socket: RelaySocket;
  ownershipEffects: Parameters<typeof applyMicOwnerTransitionEffects>[0] | null;
  previousOwnerId: string | null;
  takeoverRequested: boolean;
  sampleRate: number;
  captureGeneration: number | null;
  initialSequence?: number;
  audioPacketVersion: 1 | 2;
  requestedMicGainDb: number | null;
  /** The phone mixed a local song into this capture (local file mode). */
  premixed: boolean;
  localFileTitle: string | null;
  localFilePlaying: boolean;
}) {
  // The ownership change's timing invalidation and handoff preparation wait
  // until the new publisher is bound.
  let deferredOwnershipTimingReason: string | null = null;
  let deferredHandoffParticipantId: string | null = null;

  if (request.ownershipEffects) {
    applyMicOwnerEffects(request.ownershipEffects, performance.now(), {
      invalidateTiming: (reason) => {
        deferredOwnershipTimingReason = reason;
      },
      prepareSongHandoff: (participantId) => {
        deferredHandoffParticipantId = participantId;
      },
      requestedMicGainDb: request.requestedMicGainDb,
    });
  }

  const {
    previousPublisher,
    sameParticipantReplacement,
    captureReplaced,
  } = micRuntime.bindPublisher({
    socket: request.socket,
    sampleRate: request.sampleRate,
    captureGeneration: request.captureGeneration,
    initialSequence: request.initialSequence,
    audioPacketVersion: request.audioPacketVersion,
    nowMs: performance.now(),
  });

  // bindPublisher is the canonical point where media authority changes.
  // Retire capture-scoped async work in the same synchronous call stack,
  // before an old worker completion can be observed under the new capture.
  if (captureReplaced) {
    clearRobotContentTransition();
    session.retireMicCapture();
    takeController.noteQualityEvent('mic-capture-restarted');
  }

  if (previousPublisher && previousPublisher !== request.socket) {
    const newOwnerName = request.socket.participantId
      ? participantPayload(request.socket.participantId)?.nickname ?? 'Another participant'
      : 'Another microphone';
    retirePublisherTransport(
      previousPublisher,
      sameParticipantReplacement ? 'publisher-superseded' : 'mic-revoked',
      sameParticipantReplacement
        ? 'A newer microphone capture from this participant became active.'
        : `${newOwnerName} took over the microphone.`,
    );
  }

  if (micTransportGrace.pending) {
    console.log('[mic-transport]', JSON.stringify({
      event: 'grace-resumed',
      participant: request.socket.participantId ? participantLogLabel(request.socket.participantId) : null,
      sameOwner: micTransportGrace.ownerId === request.socket.participantId,
      captureReplaced,
    }));
  }
  micTransportGrace.cancel();
  session.setMicExpected(true);
  if (request.premixed !== session.micPremixed) {
    console.log('[mic-premixed]', JSON.stringify({
      premixed: request.premixed,
      participant: request.socket.participantId ? participantLogLabel(request.socket.participantId) : null,
      captureGeneration: request.captureGeneration,
    }));
  }
  session.setMicPremixed(request.premixed);
  localFileTitle = request.premixed ? request.localFileTitle : null;
  // A rebuilt capture can carry a song already playing (clock-loss recovery).
  localFilePlaying = request.premixed && request.localFilePlaying;
  if (localFilePlaying) takeController.noteLocalFileHeard(localFileTitle);
  if (!previousPublisher && session.active) {
    takeController.noteQualityEvent('mic-transport-connected');
  }

  if (deferredOwnershipTimingReason) {
    invalidateMicTiming(deferredOwnershipTimingReason);
  } else if (captureReplaced) {
    // captureReplaced is deliberately independent of participant identity;
    // an anonymous or cross-owner replacement is still a timing discontinuity.
    retireMicCaptureTiming();
  }

  restartLiveSourceAfterMicReconnect();
  const participantId = request.socket.participantId ?? null;
  const mediaTransport = micRuntime.directMediaOffer();
  sendJson(request.socket, {
    type: 'registered',
    role: 'publisher',
    takeover: request.takeoverRequested && request.previousOwnerId !== participantId,
    ...(mediaTransport ? { mediaTransport } : {}),
  });
  sendJson(request.socket, mixSettingsPayload());
  sendJson(request.socket, youtubeTimeline.statusPayload());
  sendJson(request.socket, youtubeTimeline.roomStatusPayload());
  sendJson(request.socket, roomSongCommandStatusPayload());
  sendJson(request.socket, takeStatusMessage());
  sendJson(request.socket, sourceStatusPayload());
  sendJson(request.socket, timingCalibrationStatusPayload());
  broadcastStatus();
  // Local file mode on or off is room state everyone's page shows.
  broadcastProductStatus();

  if (participantId) {
    broadcastSessionStatus();
    if (deferredHandoffParticipantId) beginPreparedSongHandoff(deferredHandoffParticipantId);
  }
}

/**
 * A Desktop Source (backing) has been admitted and its role committed: it
 * replaces any previous one and the mix starts expecting the song.
 */
function backingActivated(
  socket: RelaySocket,
  sampleRate: number,
  robot: boolean,
  captureReplaced: boolean,
) {
  const previousBacking = backingRuntime.socket;

  clearRobotContentTransition();
  if (captureReplaced) session.retireBackingCapture();
  if (previousBacking && previousBacking !== socket) {
    takeController.noteQualityEvent('backing-transport-replaced');
  }

  replacePrevious(previousBacking, socket, 'Replaced by a newer tab capture.');
  socket.sampleRate = sampleRate;
  backingRuntime.bind({ socket, sampleRate, robot });
  session.setBackingExpected(true);

  if (!previousBacking && session.active) {
    takeController.noteQualityEvent('backing-transport-connected');
  }

  calibrationCoordinator.retireLegacyForRobot(performance.now());
  if (captureReplaced) backingCaptureRestarted();
  sendJson(socket, { type: 'registered', role: 'backing', robot: backingRuntime.isRobot });
  startLiveSource();
}

const registrationProtocol = createRelayRegistrationProtocol<RelaySocket>({
  publisher: (socket, payload) => {
    if (!canClaimSocketRole(socket, 'publisher')) return;
    // A publisher is the microphone media authority, so it must be an
    // authenticated participant before it registers.
    if (!socket.participantId) {
      sendJson(socket, {
        type: 'participant-auth-rejected',
        message: 'Authenticate this Relay participant before registering the microphone.',
      });
      socket.close(1008, 'Participant authentication required.');
      return;
    }

    const sampleRate = validSampleRate(payload.sampleRate);
    if (!sampleRate) {
      sendJson(socket, { type: 'error', message: 'Invalid sample rate.' });
      return;
    }

    const captureGeneration = validCaptureGeneration(payload.captureGeneration);
    const initialSequence = payload.initialSequence === undefined
      ? undefined
      : validCaptureGeneration(payload.initialSequence);
    const audioPacketVersion = validAudioPacketVersion(payload.audioPacketVersion);
    if (!audioPacketVersion) {
      sendJson(socket, { type: 'error', message: 'Unsupported audio packet version.' });
      return;
    }
    if (audioPacketVersion === 2 && captureGeneration === null) {
      sendJson(socket, {
        type: 'error',
        message: 'AudioPacket v2 requires a capture generation in publisher registration.',
      });
      return;
    }
    if (audioPacketVersion === 2 && initialSequence === null) {
      sendJson(socket, {
        type: 'error',
        message: 'AudioPacket v2 initial sequence must be a uint32 when provided.',
      });
      return;
    }
    const hasTakeoverExpectation = Object.prototype.hasOwnProperty.call(payload, 'takeoverExpectedOwnerId');
    const expectedOwnerId = hasTakeoverExpectation
      ? normalizeParticipantId(payload.takeoverExpectedOwnerId)
      : null;

    if (
      hasTakeoverExpectation
      && payload.takeoverExpectedOwnerId !== null
      && !expectedOwnerId
    ) {
      sendJson(socket, {
        type: 'mic-takeover-rejected',
        reason: 'owner-changed',
        owner: participantPayload(participants.micOwnerId),
        revision: participants.revision,
      });
      sendJson(socket, sessionStatusPayload());
      return;
    }

    let ownershipEffects: Parameters<typeof applyMicOwnerTransitionEffects>[0] | null = null;
    let previousOwnerId: string | null = participants.micOwnerId;
    if (socket.participantId) {
      const ownership = hasTakeoverExpectation
        ? participants.takeoverMic(socket.participantId, expectedOwnerId)
        : participants.acquireMic(socket.participantId);
      if (!ownership.ok) {
        if (ownership.reason === 'busy') {
          sendJson(socket, {
            type: 'mic-busy',
            owner: participantPayload(ownership.ownerId),
            revision: participants.revision,
          });
        } else {
          sendJson(socket, {
            type: 'mic-takeover-rejected',
            reason: ownership.reason,
            owner: participantPayload(ownership.ownerId),
            revision: participants.revision,
          });
        }
        sendJson(socket, sessionStatusPayload());
        return;
      }
      ownershipEffects = ownership.effects;
      previousOwnerId = ownership.previousOwnerId;
    } else if (participants.micOwnerId !== null) {
      sendJson(socket, { type: 'error', message: 'Microphone is owned by an active Relay participant.' });
      return;
    }

    commitSocketRole(socket, 'publisher');

    publisherActivated({
      socket,
      ownershipEffects,
      previousOwnerId,
      takeoverRequested: hasTakeoverExpectation,
      sampleRate,
      captureGeneration,
      initialSequence: initialSequence ?? undefined,
      audioPacketVersion,
      requestedMicGainDb: requestedMicGainDb(payload.micGainDb),
      premixed: payload.premixed === true,
      localFileTitle: sanitizeLocalFileTitle(payload.localFileTitle),
      localFilePlaying: payload.localFilePlaying === true,
    });
    return;
  },
  backing: (socket, payload) => {
    if (!infrastructureCapability.authenticated(socket)) {
      rejectInfrastructure(socket, 'Authenticate Relay infrastructure before registering backing audio.');
      return;
    }
    if (!canClaimSocketRole(socket, 'backing')) return;
    const sampleRate = validSampleRate(payload.sampleRate);
    if (!sampleRate) {
      sendJson(socket, { type: 'error', message: 'Invalid backing sample rate.' });
      return;
    }

    const hasCaptureGeneration = Object.prototype.hasOwnProperty.call(payload, 'captureGeneration');
    const hasCaptureSampleCursor = Object.prototype.hasOwnProperty.call(payload, 'captureSampleCursor');
    if (hasCaptureGeneration !== hasCaptureSampleCursor) {
      sendJson(socket, {
        type: 'error',
        message: 'Backing capture identity requires generation and sample cursor together.',
      });
      return;
    }

    let captureReplaced = false;
    if (hasCaptureGeneration) {
      const captureGeneration = validCaptureGeneration(payload.captureGeneration);
      const captureSampleCursor = validSampleCursor(payload.captureSampleCursor);
      if (captureGeneration === null || captureSampleCursor === null) {
        sendJson(socket, { type: 'error', message: 'Invalid backing capture identity.' });
        return;
      }
      captureReplaced = session.backingCaptureReplacedBy({
        generation: captureGeneration,
        sourceRate: sampleRate,
        sampleCursor: captureSampleCursor,
      });
    }

    commitSocketRole(socket, 'backing');

    backingActivated(socket, sampleRate, payload.robot === true, captureReplaced);
    return;
  },
  monitor: (socket, payload) => {
    if (!socket.participantId && !infrastructureCapability.authenticated(socket)) {
      rejectInfrastructure(socket, 'Monitor audio requires a Relay participant or infrastructure capability.');
      return;
    }
    if (!canClaimSocketRole(socket, 'monitor')) return;

    const requestedMonitorPacketVersion = payload.monitorPacketVersion;
    const monitorPacketVersion = requestedMonitorPacketVersion === undefined
      || requestedMonitorPacketVersion === null
      ? undefined
      : Number(requestedMonitorPacketVersion) === 1
        ? 1
        : null;
    if (monitorPacketVersion === null) {
      sendJson(socket, { type: 'error', message: 'Unsupported monitor packet version.' });
      return;
    }

    // Opus rides only positioned monitor frames, and only for a page that
    // said it can decode it, on a Relay that has it enabled and loaded.
    const monitorCodec = monitorPacketVersion === 1
      && Array.isArray(payload.monitorCodecs)
      && payload.monitorCodecs.includes('opus')
      && monitorTransport.opusEnabled
      ? 'opus' as const
      : undefined;

    commitSocketRole(socket, 'monitor');
    socket.monitorPacketVersion = monitorPacketVersion;
    socket.monitorCodec = monitorCodec;
    // The room audio shares this TCP stream and its backlog budget with every
    // status broadcast. A page that names the few it reads here gets only
    // those; at Opus bitrates the rest was as much traffic as the audio.
    socket.broadcastTypes = parseBroadcastTypes(payload.broadcastTypes);
    sendJson(socket, {
      type: 'registered',
      role: 'monitor',
      ...(monitorPacketVersion ? { monitorPacketVersion } : {}),
      ...(monitorCodec ? { monitorCodec } : {}),
    });
    sendJson(socket, publisherStatusPayload());
    sendJson(socket, sourceStatusPayload());
    sendJson(socket, timingCalibrationStatusPayload());
    sendJson(socket, mixSettingsPayload());
    sendJson(socket, youtubeTimeline.statusPayload());
    sendJson(socket, youtubeTimeline.roomStatusPayload());
    sendJson(socket, roomSongCommandStatusPayload());
    sendJson(socket, takeStatusMessage());
    if (socket.participantId) sendJson(socket, sessionStatusPayload());
    return;
  },
});

/**
 * SourceRuntime has attached a Robot source, possibly replacing another.
 * Everything measured against the previous Robot starts over.
 */
function robotSourceActivated(previous: RelaySocket | null, replaced: boolean) {
  if (replaced && previous) {
    sendJson(previous, { type: 'robot-source-replaced' });
    takeController.noteQualityEvent('robot-source-replaced');
  } else if (!previous && session.active) {
    takeController.noteQualityEvent('robot-source-connected');
  }

  choir?.sweep(performance.now());
  robotPlayerOffset.reset();
  robotContentTimeline.reset();
  clearRobotContentTransition();
  calibrationCoordinator.robotSourceActivated(replaced, performance.now());
}

const robotLifecycleProtocol = createRelayRobotLifecycleProtocol<RelaySocket>({
  robotSourceHello: (socket, payload) => {
    if (!infrastructureCapability.authenticated(socket)) {
      rejectInfrastructure(socket, 'Authenticate Relay infrastructure before becoming the Robot source.');
      return;
    }
    if (sourceRuntime.isActive(socket)) return;

    const { previous, replaced } = sourceRuntime.attachRobot(socket);
    robotSourceActivated(previous, replaced);
    return;
  },
});

/**
 * The Desktop Source started a new capture, either inside its own stream or
 * as a replacement tab. A calibration, probe or content validation still
 * measuring the old capture is abandoned.
 */
function backingCaptureRestarted() {
  choir?.backingCaptureRestarted();
  robotBackingPath = null;
  clearRobotContentTransition();
  takeController.noteQualityEvent('backing-capture-restarted');
  calibrationCoordinator.captureRestarted('backing');
}

/**
 * A binary audio frame arrived: Mic packets go to the Mic path; a Desktop
 * Source frame is ingested, and then feeds the Robot transition and content
 * timing in that order.
 */
function audioUplinkReceived(socket: RelaySocket, data: Buffer) {
  // The second Mic's socket never reaches the main Mic, backing, recording or
  // monitor paths, even with a malformed frame. Only a redeemed claim binds one.
  if (choir?.interceptBinary(socket, data, performance.now())) return;
  if (micRuntime.isPublisher(socket)) {
    deliverMicPackets(micRuntime.receivePublisher(socket, data, performance.now()));
    return;
  }

  if (!(backingRuntime.isSocket(socket) && socket.role === 'backing' && session.active)) return;

  const frame = decodePcmFrame(data);
  const previousGeneration = session.backingGeneration;
  const nowMs = performance.now();
  const { samples, start, captureRestarted } = session.ingestBacking(
    frame,
    backingRuntime.sampleRate,
    nowMs,
    backingRuntime.isRobot,
  );
  if (samples.length > 0) backingRuntime.noteFrame(socket, nowMs);
  refreshLiveMicNetworkCompensation();
  if (
    captureRestarted
    || (previousGeneration !== null && session.backingGeneration !== previousGeneration)
  ) {
    backingCaptureRestarted();
    choir?.sweep(nowMs);
  }

  noteRobotTransitionBackingFrame(frame, samples, start, nowMs);
  choir?.backingCaptured(samples, start);
  const contentTimingStart = mappedContentBackingStart(start, nowMs);
  if (contentTimingStart !== null) feedContentBackingEvidence(samples, contentTimingStart, nowMs);
}

/**
 * A playback tab closed. A room command still waiting on it fails now
 * instead of at its timeout, and the tab leaves the Song timeline.
 */
function playbackClosed(socket: RelaySocket) {
  const identity = playbackTransport.identity(socket);
  if (!identity) return;

  const nowMs = performance.now();
  const pending = roomSongCommands.pendingForTarget(identity, nowMs);
  if (pending && roomSongCommands.fail(identity, pending.commandId)) {
    broadcastRoomSongCommandFailure(pending.commandId, 'playback-disconnected', nowMs);
    broadcastJson(roomSongCommandStatusPayload(nowMs));
  }

  if (youtubeTimeline.detach(identity)) {
    choir?.sweep(nowMs);
    broadcastJson(youtubeTimeline.statusPayload());
    broadcastJson(youtubeTimeline.roomStatusPayload());
  }
}

/** The Robot source closed: everything measured against it goes with it. */
function robotSourceClosed(socket: RelaySocket) {
  if (!sourceRuntime.isActive(socket)) return;

  takeController.noteQualityEvent('robot-source-disconnected');
  sourceRuntime.detachRobot(socket);
  choir?.sweep(performance.now());
  robotPlayerOffset.reset();
  robotContentTimeline.reset();
  clearRobotContentTransition();
  calibrationCoordinator.robotSourceDisconnected();
}

/** The Desktop Source (backing) closed: the mix stops expecting the song. */
function backingClosed(socket: RelaySocket) {
  if (!backingRuntime.isSocket(socket)) return;

  takeController.noteQualityEvent('backing-transport-disconnected');
  clearRobotContentTransition();
  backingRuntime.detach(socket);
  session.setBackingExpected(false);
  calibrationCoordinator.interruptContent('Desktop Source disconnected during calibration.', performance.now());
  broadcastJson(sourceStatusPayload());
  broadcastStatus();
}

/**
 * A message whose handling throws is dropped, not allowed to end the Relay.
 * Every handler reads fields a browser sent, and a field that is an object
 * where a number belongs makes `Number()` throw: before this, one such
 * message from any socket (none needs to authenticate first) stopped the
 * process, dropped the whole room and lost the Take being recorded. Logged
 * at most every 10 s, with how many were dropped meanwhile, so a flood
 * cannot fill the journal.
 */
const MESSAGE_ERROR_LOG_MS = 10_000;
let messageErrorLoggedAtMs = Number.NEGATIVE_INFINITY;
let messageErrorsSuppressed = 0;
function messageHandlingFailed(socket: RelaySocket, type: unknown, error: unknown) {
  const nowMs = performance.now();
  if (nowMs - messageErrorLoggedAtMs < MESSAGE_ERROR_LOG_MS) {
    messageErrorsSuppressed += 1;
    return;
  }
  messageErrorLoggedAtMs = nowMs;
  console.warn('[message-error]', JSON.stringify({
    type: typeof type === 'string' ? type.slice(0, 64) : null,
    participant: socket.participantId ? participantLogLabel(socket.participantId) : null,
    role: socket.role ?? null,
    error: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
    suppressed: messageErrorsSuppressed,
  }));
  messageErrorsSuppressed = 0;
}

/**
 * A socket that spends its text-message budget (socket-message-budget.ts) is
 * cut off at once: terminate, not close, so a client that stopped reading
 * cannot hold its unsent replies for the close handshake. Logged at most
 * every 10 s, with how many were cut meanwhile.
 */
let messageBudgetLoggedAtMs = Number.NEGATIVE_INFINITY;
let messageBudgetCutsSuppressed = 0;
function messageBudgetExceeded(socket: RelaySocket) {
  socket.terminate();
  const nowMs = performance.now();
  if (nowMs - messageBudgetLoggedAtMs < MESSAGE_ERROR_LOG_MS) {
    messageBudgetCutsSuppressed += 1;
    return;
  }
  messageBudgetLoggedAtMs = nowMs;
  console.warn('[message-budget]', JSON.stringify({
    participant: socket.participantId ? participantLogLabel(socket.participantId) : null,
    role: socket.role ?? null,
    suppressed: messageBudgetCutsSuppressed,
  }));
  messageBudgetCutsSuppressed = 0;
}

let shuttingDown = false;

wss.on('connection', (rawSocket, request) => {
  const socket = rawSocket as RelaySocket;
  if (shuttingDown) {
    socket.close(1012, 'Relay is shutting down.');
    return;
  }
  if (upgradeRequestNamesParticipant(request)) {
    sendJson(socket, {
      type: 'participant-auth-rejected',
      message: 'Participant identity did not match its private browser capability. Reload Relay.',
    });
    socket.close(1008, 'Participant capability mismatch.');
    return;
  }

  // Text only: the Mic's PCM arrives as binary at 50 frames/s, and how far
  // ahead of real time it may run is the audio session's to bound.
  const messageBudget = new SocketMessageBudget(performance.now());
  let cutOff = false;
  socket.on('message', (data, isBinary) => {
    if (shuttingDown) return;
    if (cutOff) return;
    if (!isBinary && !messageBudget.take(performance.now())) {
      cutOff = true;
      messageBudgetExceeded(socket);
      return;
    }
    let type: unknown = isBinary ? 'binary' : null;
    try {
      handleSocketMessage(data as Buffer, isBinary, (messageType) => { type = messageType; });
    } catch (error) {
      messageHandlingFailed(socket, type, error);
    }
  });

  function handleSocketMessage(data: Buffer, isBinary: boolean, noteType: (type: unknown) => void) {
    micRuntime.noteInbound(socket);
    if (isBinary) {
      audioUplinkReceived(socket, data as Buffer);
      return;
    }

    let message: unknown;
    try {
      message = JSON.parse(data.toString());
    } catch {
      sendJson(socket, { type: 'error', message: 'Invalid JSON message.' });
      return;
    }

    if (!message || typeof message !== 'object') return;
    const payload = message as Record<string, unknown>;
    noteType(payload.type);
    // Before the ordinary protocols: B's media socket carries only its
    // packets, and a socket registering for B never takes a main Mic or
    // Robot role.
    if (choir ? choir.handleMessage(socket, payload)
      : refuseChoirMessage(payload, (refusal) => sendJson(socket, refusal))) return;
    if (monitorTransport.acknowledge(socket, payload)) return;
    if (subscribeBroadcasts(socket, payload)) return;
    if (queryProtocol.dispatch(socket, payload)) return;
    if (commandProtocol.dispatch(socket, payload)) return;
    if (infrastructureEventProtocol.dispatch(socket, payload)) return;
    if (authenticationProtocol.dispatch(socket, payload)) return;
    if (registrationProtocol.dispatch(socket, payload)) return;
    if (robotLifecycleProtocol.dispatch(socket, payload)) return;
  }

  socket.on('close', (code: number) => {
    choir?.socketClosed(socket);
    playbackClosed(socket);
    let micTransportChanged = false;

    if (!socket.replaced) {
      robotSourceClosed(socket);
      micTransportChanged = micControlClosed(socket, code);
      backingClosed(socket);
    }

    const presenceChanged = socket.participantConnectionId
      ? participants.detach(socket.participantConnectionId, Date.now())
      : false;
    if (presenceChanged || micTransportChanged) broadcastSessionStatus();
  });
});

wss.on('close', () => {
  micTransportGrace.cancel();
  clearMicMediaAuthority();
  clearInterval(mixerTimer);
  clearInterval(youtubeTimelineTimer);
  stopEventLoopStallWatch();
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Stop the other Relay instance or set PORT.`);
    process.exit(1);
  }
  console.error('Relay server error', error);
  process.exit(1);
});

if (relayConfig.listenOpus) {
  try {
    monitorTransport.enableOpus(await loadMonitorOpusEncoder({
      sampleRate: MIX_SAMPLE_RATE,
      bitrate: relayConfig.listenOpusBitrate,
    }));
    console.log(`Relay Listen offers Opus at ${relayConfig.listenOpusBitrate / 1_000} kbps`);
  } catch (error) {
    console.warn('Relay Listen Opus is unavailable; listeners stay on PCM.', error);
  }
}

if (directMediaConfig) {
  try {
    await webTransportMedia.start(directMediaConfig, {
      authorize(ticket) {
        return micRuntime.authorizeDirectMedia(ticket);
      },
      onDatagram(ticket, packet, nowMs) {
        deliverMicPackets(micRuntime.receiveDirectMedia(ticket, packet, nowMs));
      },
    });
    if (webTransportMedia.available) {
      console.log(
        `Relay WebTransport media listening on udp://${directMediaConfig.bindHost}:${directMediaConfig.bindPort}`
        + ` and advertised as ${directMediaConfig.publicUrl.toString()}`,
      );
    }
  } catch (error) {
    console.error('Failed to start Relay WebTransport media endpoint', error);
    process.exit(1);
  }
}

server.listen(port, '0.0.0.0', () => {
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  console.log(`Relay listening on http://localhost:${actualPort}`);
  console.log('For a phone, expose this HTTP server through an HTTPS tunnel before using the microphone.');
});

if (directSocketServer && directSocket) {
  const directServer = directSocketServer;
  directServer.once('error', (error) => {
    // Pages only learn the direct URL while it listens, so they keep the tunnel.
    console.warn('Relay direct socket failed to listen; Mics keep the tunnel socket.', error);
  });
  directServer.listen(directSocket.bindPort, directSocket.bindHost, () => {
    console.log(
      `Relay direct socket listening on tcp://${directSocket.bindHost}:${directSocket.bindPort}`
      + ` and advertised as ${directSocket.publicUrl.toString()}`,
    );
  });
}

let shutdownPromise: Promise<void> | null = null;

async function gracefulShutdown(signal: NodeJS.Signals) {
  if (shutdownPromise) return shutdownPromise;
  shuttingDown = true;
  shutdownPromise = (async () => {
    console.log(`Relay received ${signal}; finalizing active work before shutdown.`);

    // Freeze the sample frontier first. Any Take finalized below is therefore
    // closed at the last full mixed frame that production actually accepted.
    clearInterval(mixerTimer);
    clearInterval(youtubeTimelineTimer);
    stopEventLoopStallWatch();
    micTransportGrace.cancel();
    backingRuntime.cancelGrace();

    takeLateVoice.shutdown();
    await takeController.shutdown(Date.now());
    await takeStems.shutdown();
    rememberFollowedVoice();
    // The loudness memories write off the mixer's thread; the process exits
    // right after this transaction, so wait until both are on disk.
    await Promise.all([voiceLoudnessMemory?.flush(), youtubeLoudness?.flush(), micPathMemory.flush()]);
    await webTransportMedia.stop();

    for (const client of wss.clients) client.terminate();
    // relay-socket-server owns its heartbeat and retires it when WSS closes.
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    if (directSocketServer?.listening) {
      await new Promise<void>((resolve) => directSocketServer!.close(() => resolve()));
    }
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  })().catch((error) => {
    console.error('Relay graceful shutdown failed', error);
    process.exitCode = 1;
  });
  return shutdownPromise;
}

return { gracefulShutdown } as const;
}
