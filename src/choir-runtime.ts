import WebSocket from 'ws';
import type { AudioSession } from './audio-session.js';
import { ChoirContent, createChoirContentWorkerAnalyzer } from './choir-content.js';
import { ChoirIngress } from './choir-ingress.js';
import { ChoirLead } from './choir-lead.js';
import { ChoirMediaClaims } from './choir-media-claims.js';
import { ChoirProbe, type ProbeLegConfig } from './choir-probe.js';
import { ChoirSeat } from './choir-seat.js';
import { DuetBalanceMonitor } from './duet-balance.js';
import { MicLevelMonitor } from './mic-level-monitor.js';
import { parseSecondaryMicHealth, SECONDARY_HEALTH_FRESH_MS, type SecondaryMicHealth } from './choir-secondary-health.js';
import type { ProductDuet } from './product-view-model.js';
import type { RelaySocket } from './relay-socket-server.js';
import { SampleSongFallback, type SongSampleAnchor } from './sample-song-fallback.js';

/** What the second singer needs from the rest of Relay. See docs/CHOIR.md. */
export type ChoirRuntimeDeps = {
  session: AudioSession;
  /** Content windows below this confidence are not a measurement. */
  contentMinConfidence: number;
  /** The boot probe's own settings, for B's test tone. */
  probe: Omit<ProbeLegConfig, 'sampleRate' | 'sessionSampleAt'>;
  /** B may send Opus v3, as the main Mic may. */
  opusAllowed: boolean;
  mic: {
    ownerId: () => string | null;
    /** Whose capture the Mic's media is. */
    mediaOwnerId: () => string | null;
    controlConnected: () => boolean;
  };
  participantConnected: (id: string) => boolean;
  nickname: (id: string) => string | null;
  /** A short, log-safe name for a participant. */
  logLabel: (id: string) => unknown;
  send: (socket: RelaySocket, payload: Record<string, unknown>) => void;
  /** An infrastructure socket (the Robot's) is never a singer. */
  isInfrastructure: (socket: RelaySocket) => boolean;
  song: {
    /** The room's own song: its state, videoId and playbackRate. */
    room: (nowMs: number) => Record<string, unknown>;
    /** The video the main Mic's sample/song mapping is on, if any. */
    videoId: (nowMs: number) => string | null;
    /** A song plays and its backing is playable. */
    playing: (nowMs: number) => boolean;
    playbackRate: (nowMs: number) => number;
  };
  /** A Take records or finalizes: do not inject an audible test tone. */
  audibleProbeBlockReason: () => 'take-active' | 'calibration-active' | null;
  robot: {
    /** The Robot can be asked for notes now (connected, not mid boot probe). */
    available: () => boolean;
    cancelProbe: (requestId: number) => void;
    playProbe: (request: { requestId: number; leadMs: number }) => boolean;
    /** The Robot route's own boot probe leg, kept by the server. */
    backingLatencyMs: () => number | null;
    keepBackingPath: (latencyMs: number) => void;
    playerOffsetMs: (nowMs: number) => number;
  };
  productStatusChanged: () => void;
  /** A requested Mic gain clamped to the allowed range, or null. */
  requestedGainDb: (value: unknown) => number | null;
};

type SecondaryPlacement = {
  lagMs: number;
  source: 'content' | 'probe' | 'youtube-time' | 'no-song';
};

const MEDIA_MESSAGES = new Set(['choir-secondary-media-claim-request', 'choir-secondary-media-register']);
const JOIN_MESSAGES = new Set(['choir-secondary-join', 'choir-secondary-withdraw']);
const REPORT_MESSAGES = new Set([
  'choir-secondary-song-anchor', 'choir-secondary-page', 'choir-secondary-gain', 'choir-secondary-health',
  'choir-probe-played', 'choir-probe-failed', 'choir-probe-request',
]);

function seatCommandId(payload: Record<string, unknown>): { commandId?: number } {
  const { commandId } = payload;
  return typeof commandId === 'number' && Number.isSafeInteger(commandId) ? { commandId } : {};
}

/**
 * With Choir off: whether this is a second Mic message. It is then refused
 * (a join or media request is told so) rather than left to the ordinary
 * protocols.
 */
export function refuseChoirMessage(payload: Record<string, unknown>,
  reply: (refusal: Record<string, unknown>) => void): boolean {
  const type = String(payload.type);
  if (JOIN_MESSAGES.has(type)) reply({ type: 'choir-consent-rejected', reason: 'unavailable', ...seatCommandId(payload) });
  else if (type === 'choir-probe-request') reply(probeReply(payload, 'unavailable'));
  else if (MEDIA_MESSAGES.has(type)) reply({ type: 'choir-media-rejected', reason: 'disabled-or-unverified' });
  else return REPORT_MESSAGES.has(type);
  return true;
}

function probeReply(payload: Record<string, unknown>, reason: string | null) {
  return { type: 'choir-probe-response', commandId: Number.isSafeInteger(payload.commandId) ? payload.commandId : null, reason };
}

/** B's lag is journaled when it moves this far, at most once per interval. */
const LAG_LOG_MOVE_MS = 20;
const LAG_LOG_INTERVAL_MS = 1_000;

/** One line per Choir step, so a real two-device run can be read back. */
function logChoir(event: string, fields: Record<string, unknown> = {}) {
  console.log('[choir]', JSON.stringify({ event, ...fields }));
}

/**
 * The second singer, B, beside the Mic owner, A: who B is (ChoirSeat), how
 * B's media socket is granted (ChoirMediaClaims) and checked (ChoirIngress),
 * and where B is placed in the room output (Content, test tone, YouTube time).
 *
 * B is a second MicTrack in the N=1 AudioSession, so Listen, Take and timing
 * need no path of their own. The server calls in at its own seams: socket
 * messages, binary frames and closes, each mix frame, captured PCM and the
 * Robot's song anchors and probe replies.
 */
export class ChoirRuntime {
  private readonly seat: ChoirSeat;
  private readonly ingress: ChoirIngress;
  private readonly claims: ChoirMediaClaims;
  /**
   * Places B against A by Content on the room output's own timeline: both
   * singers' PCM as the mixer holds it, against the backing the main Content
   * calibration sees.
   */
  private readonly content: ChoirContent;
  /**
   * B's own test tone: the boot probe's Mic leg for the second singer, sent to
   * the page B joined from, after a Robot leg of its own when none is kept.
   */
  private readonly probe: ChoirProbe;
  /**
   * B's YouTube-time alignment, as the main Mic's sample/song fallback: B's
   * page reports which capture sample was recorded at which point of its local
   * YouTube, the Robot reports the same for the backing, and the difference
   * places B in the room output within seconds.
   */
  private readonly sampleSong = new SampleSongFallback();
  /** How far ahead of the room B's local song plays, so B's lag fits the mixer. */
  private readonly lead = new ChoirLead();
  private lastLeadSentMs = Number.NEGATIVE_INFINITY;
  /** B's own remembered Mic gain, from its media registration; null keeps the default. */
  private secondaryGainDb: number | null = null;
  /** The song epoch Content is measuring; null while there is nothing to measure. */
  private contentKey: string | null = null;
  private contentVideoId: string | null = null;
  private lastMediaReadySentMs = Number.NEGATIVE_INFINITY;
  private lastProbeState: string | null = null;
  private lastAudible = false;
  private lastRecentlyHeard = false;
  private lastLagSource: SecondaryPlacement['source'] | null = null;
  /** B's last journaled lag; moves are journaled, not only source changes. */
  private loggedLag: { lagMs: number; appliedMs: number | null; atMs: number } | null = null;
  private lagHeld = false;
  private lastPageReport = '';
  /** B's gain advice, judged as the main Mic's is (mic-level-monitor.ts), on B's own track. */
  private readonly level: MicLevelMonitor;
  /** Whether A and B sit near each other in the mix. */
  private readonly balance: DuetBalanceMonitor;
  /** B's track counters at the last mix frame, to take each frame's share by difference. */
  private lastSecondaryCounters: {
    mixedFrames: number; heavyLimitedSamples: number;
    primaryEnergy: number; secondaryEnergy: number; balanceSamples: number;
  } | null = null;
  /** Energies since the current balance window began. */
  private balanceWindow = { primaryEnergy: 0, secondaryEnergy: 0, samples: 0 };
  /** The duet correction last journaled, dB. */
  private loggedCorrectionDb = 0;
  /** B's latest report of its own Mic, and whose and when. */
  private health: (SecondaryMicHealth & { secondaryId: string; receivedAtMs: number }) | null = null;
  private lastCaptureReport = '';

  constructor(private readonly deps: ChoirRuntimeDeps) {
    this.level = new MicLevelMonitor({ sampleRate: deps.session.sampleRate });
    this.balance = new DuetBalanceMonitor({ autoBalance: deps.session.duetAutoBalance });
    const { session } = deps;
    const open = (socket: object) => (socket as RelaySocket).readyState === WebSocket.OPEN;
    this.seat = new ChoirSeat({
      primaryStillOwnsMic: id =>
        deps.mic.ownerId() === id && deps.mic.mediaOwnerId() === id
        && deps.mic.controlConnected() && deps.participantConnected(id),
      holdsMic: id => deps.mic.ownerId() === id,
      participantConnected: deps.participantConnected,
      socketOpen: open,
      ended: (join, reason) => {
        // The next seat, even the same singer's other tab, starts from its own default.
        this.secondaryGainDb = null;
        this.claims.disconnected(join.socket as RelaySocket);
        this.ingress.endSeat();
        session.detachSecondaryMic();
        this.sampleSong.clear('mic');
        this.probe.endCapture(reason === 'connection-closed');
        this.lastProbeState = this.probe.state;
      },
      notifySocket: (raw, payload) => {
        const socket = raw as RelaySocket;
        if (payload.status === 'revoked') logChoir('b-revoked', { reason: payload.reason,
          participant: socket.participantId ? deps.logLabel(socket.participantId) : null });
        deps.send(socket, payload);
      },
    });
    this.ingress = new ChoirIngress(open, (participantId) => this.liveVoiceAllowed(participantId));
    // B's frame passed the ingress; the room output holds it too, silent until
    // placeSecondary() gives B a lag.
    this.ingress.onAcceptedFrame = (frame, sampleRate, participantId, nowMs) => {
      if (this.seat.active()?.secondaryId !== participantId) return;
      if (!session.secondaryMic) {
        session.attachSecondaryMic();
        if (this.secondaryGainDb !== null) session.setSecondaryMicGainDb(this.secondaryGainDb);
        this.content.reset('b-attached', { hard: true });
        this.lead.singer(participantId);
        this.sendLead(nowMs);
        // A fresh track is placed afresh: its first lag is journaled as a source.
        this.lastLagSource = null;
        this.loggedLag = null;
        this.lagHeld = false;
      }
      const ingested = session.ingestSecondaryMic(frame, sampleRate, nowMs);
      if (!ingested) return;
      this.level.observeReceived(ingested.samples);
      if (ingested.captureRestarted) {
        this.content.reset('b-capture-restarted', { hard: true });
        this.resetLevels();
      }
      this.content.observeSecondary(ingested.samples, ingested.start);
    };
    this.claims = new ChoirMediaClaims(this.ingress, open, (raw) => {
      const socket = raw as RelaySocket;
      return Boolean(socket.participantId) && this.seat.isJoinSocket(socket)
        && this.liveVoiceAllowed(socket.participantId!);
    });
    this.content = new ChoirContent({
      sampleRate: session.sampleRate,
      minConfidence: deps.contentMinConfidence,
      analyze: createChoirContentWorkerAnalyzer(session.sampleRate),
    });
    this.probe = new ChoirProbe({
      ...deps.probe,
      sampleRate: session.sampleRate,
      sessionSampleAt: (atMs) => session.sessionSampleAt(atMs),
      secondary: {
        totalSamples: () => session.secondaryMicTotalSamples,
        generation: () => session.secondaryMicGeneration,
        read: (start, count) => session.readSecondaryMic(start, count),
        evidence: (start, count) => session.readSecondaryMicEvidence(start, count),
      },
      backing: {
        totalSamples: () => session.backingTotalSamples,
        generation: () => session.backingGeneration,
        read: (start, count) => session.readBacking(start, count),
        evidence: (start, count) => session.readBackingEvidence(start, count),
      },
      backingLatencyMs: deps.robot.backingLatencyMs,
      onBackingMeasured: deps.robot.keepBackingPath,
      robotAvailable: deps.robot.available,
      sendSecondary: (request) => {
        const socket = this.joinSocket();
        if (!socket) return false;
        deps.send(socket, { type: 'choir-probe', ...request });
        return true;
      },
      sendRobot: deps.robot.playProbe,
      sendClockMs: () => performance.now(),
      retireLeg: (side, requestId) => {
        if (side === 'backing') deps.robot.cancelProbe(requestId);
        else {
          const socket = this.joinSocket();
          if (socket) deps.send(socket, { type: 'choir-probe-retired', requestId });
        }
      },
    });
    console.log('[choir] enabled: a second Mic can join whoever holds the Mic');
  }

  /**
   * B is heard while joined, song or no song: B is the joined singer and the
   * singer B joined still holds the Mic.
   */
  private liveVoiceAllowed(participantId: string) {
    const joined = this.seat.active();
    return joined !== null && joined.secondaryId === participantId
      && this.deps.mic.ownerId() === joined.primaryId;
  }

  /** The socket B joined from, while it is open: the only one that speaks for B. */
  private joinSocket(): RelaySocket | null {
    const socket = this.seat.active()?.socket as RelaySocket | undefined;
    return socket && socket.readyState === WebSocket.OPEN ? socket : null;
  }

  /** Tells an authenticated page that the second Mic is on offer. */
  welcome(socket: RelaySocket) {
    this.deps.send(socket, { type: 'choir-available' });
  }

  /**
   * A JSON message: B's join, media and page reports. Returns true when it was
   * Choir's, including anything a bound media socket sends: that socket
   * carries only its packets, and never claims the main Mic, a Take, the Robot
   * or the song.
   */
  handleMessage(socket: RelaySocket, payload: Record<string, unknown>): boolean {
    if (this.ingress.isAttached(socket)) return true;
    const type = String(payload.type);
    if (MEDIA_MESSAGES.has(type)) this.handleMedia(socket, payload);
    else if (JOIN_MESSAGES.has(type)) this.handleJoin(socket, payload);
    else if (REPORT_MESSAGES.has(type)) this.handleReport(socket, payload);
    else return false;
    return true;
  }

  /**
   * A binary frame. A bound socket's frames are B's and never reach the main
   * Mic, backing, recording or monitor paths, even malformed. Returns whether
   * Choir took it.
   */
  interceptBinary(socket: RelaySocket, data: Buffer, nowMs: number) {
    return this.ingress.interceptBinary(socket, data, nowMs).intercepted;
  }

  socketClosed(socket: RelaySocket) {
    this.claims.disconnected(socket);
    if (this.seat.disconnected(socket))
      logChoir('consent-disconnected', { participant: socket.participantId ? this.deps.logLabel(socket.participantId) : null });
    if (this.ingress.disconnect(socket)) logChoir('b-media-disconnected', {
      participant: socket.participantId ? this.deps.logLabel(socket.participantId) : null,
    });
  }

  /** Releases sockets and claims whose join ended without a frame or a close. */
  sweep(nowMs: number) {
    this.ingress.sweepStale(nowMs);
    this.seat.sweep();
    this.claims.sweep(nowMs);
  }

  /** The timeline tick: a sweep, then Content's windows. */
  tick(nowMs: number) {
    this.sweep(nowMs);
    this.tickContent(nowMs);
  }

  /** Once per mix frame: ask B for media if it has none, and place B. */
  afterMixFrame(nowMs: number) {
    this.askForMedia(nowMs);
    this.placeSecondary(nowMs);
    this.judgeLevels(nowMs);
  }

  /**
   * B's gain advice and the duet's balance, from B's track counters since the
   * last frame. A new track (its counters start again) starts both afresh.
   */
  private judgeLevels(nowMs: number) {
    const secondary = this.deps.session.secondaryMic;
    const last = this.lastSecondaryCounters;
    if (!secondary) {
      if (last) this.resetLevels();
      return;
    }
    const counters = {
      mixedFrames: secondary.mixedFrames, heavyLimitedSamples: secondary.heavyLimitedSamples,
      primaryEnergy: secondary.primaryEnergy, secondaryEnergy: secondary.secondaryEnergy,
      balanceSamples: secondary.balanceSamples,
    };
    this.lastSecondaryCounters = counters;
    if (!last || counters.mixedFrames < last.mixedFrames || counters.balanceSamples < last.balanceSamples) {
      if (last) this.resetLevels();
      this.lastSecondaryCounters = counters;
      return;
    }
    const frames = counters.mixedFrames - last.mixedFrames;
    if (frames > 0) {
      const levelChanged = this.level.observeFrame({
        micLive: true,
        frameSamples: frames * this.deps.session.frameSamples,
        heavyLimitedSamples: counters.heavyLimitedSamples - last.heavyLimitedSamples,
      }, () => ({ songPlaying: this.deps.song.playing(nowMs), micGainDb: secondary.gainDb }));
      if (levelChanged) {
        logChoir('b-level', this.level.status());
        this.deps.productStatusChanged();
      }
    }
    const window = this.balanceWindow;
    window.primaryEnergy += counters.primaryEnergy - last.primaryEnergy;
    window.secondaryEnergy += counters.secondaryEnergy - last.secondaryEnergy;
    window.samples += counters.balanceSamples - last.balanceSamples;
    if (window.samples < secondary.sampleRate) return;
    const dbfs = (energy: number) => energy > 0 ? 10 * Math.log10(energy / window.samples) : null;
    const balanceChanged = this.balance.observeWindow(dbfs(window.primaryEnergy), dbfs(window.secondaryEnergy));
    this.balanceWindow = { primaryEnergy: 0, secondaryEnergy: 0, samples: 0 };
    this.setCorrection(this.balance.correctionDb);
    if (balanceChanged) {
      logChoir('b-balance', this.balance.status());
      this.deps.productStatusChanged();
    }
  }

  /** Hands the mix a new duet correction, journaling each settled change. */
  private setCorrection(correctionDb: number) {
    if (!this.deps.session.duetAutoBalance) return;
    this.deps.session.setDuetBalanceCorrectionDb(correctionDb);
    if (Math.abs(correctionDb - this.loggedCorrectionDb) >= 1 || (correctionDb === 0) !== (this.loggedCorrectionDb === 0)) {
      this.loggedCorrectionDb = correctionDb;
      logChoir('b-auto-balance', { ...this.balance.status(), applied: this.deps.session.duetBalanceStatus });
    }
  }

  private resetLevels() {
    this.level.reset();
    this.balance.reset();
    this.setCorrection(0);
    this.lastSecondaryCounters = null;
    this.balanceWindow = { primaryEnergy: 0, secondaryEnergy: 0, samples: 0 };
  }

  /** The main Mic's captured PCM, as the mixer holds it. */
  primaryCaptured(samples: Int16Array, start: number) {
    if (this.deps.session.secondaryMic) this.content.observePrimary(samples, start);
  }

  primaryCaptureRestarted() {
    this.content.reset('a-capture-restarted', { hard: true });
  }

  /**
   * The Robot's backing as the mixer sums it. B is placed by its lag relative
   * to A, both against this same backing, so the backing's own song mapping
   * cancels: the raw room position is the right coordinate.
   */
  backingCaptured(samples: Int16Array, start: number) {
    if (this.deps.session.secondaryMic) this.content.observeBacking(samples, start);
  }

  backingCaptureRestarted() {
    this.content.reset('backing-capture-restarted');
  }

  /** The Robot's place in the song moved: Content's open windows straddle it. */
  robotMappingRevoked() {
    this.content.reset('robot-mapping-revoked');
  }

  /** Where the Robot's song was at a backing capture sample. */
  backingSongAnchor(anchor: SongSampleAnchor, nowMs: number) {
    this.sampleSong.observe('backing', anchor, nowMs);
  }

  /** The Robot's reply to B's test tone's Robot leg; false when the request is not Choir's. */
  robotProbeReply(payload: Record<string, unknown>, nowMs: number) {
    if (!this.probe.ownsRobotRequest(payload.requestId)) return false;
    if (payload.type === 'calibration-probe-played') {
      this.probe.robotPlayed({ requestId: payload.requestId, timingDiagnostics: payload.timingDiagnostics }, nowMs);
    } else {
      this.probe.clientFailed({ requestId: payload.requestId, reason: payload.reason }, nowMs);
    }
    return true;
  }

  /**
   * What the room shows about a second singer: joined (B's audio not
   * connected yet), aligning (connected, not heard yet: its test tone is
   * sounding, or it waits for a lag) or singing (B is in the room mix that
   * Listen and Take carry).
   */
  get probeRunning() { return this.probe.running; }

  view(): ProductDuet | null {
    const joined = this.seat.active();
    if (!joined) return null;
    // A departing singer's track remains in the mixer for its fade. Its
    // timing belongs to that singer, even after the next singer takes the seat.
    const { session } = this.deps;
    const hasCapture = session.secondaryMicGeneration !== null;
    const secondary = hasCapture ? session.secondaryMic : null;
    // Allowed to sound is not singing: B's PCM must also be reaching the mix.
    const singing = secondary?.audible === true && secondary.blend > 0 && secondary.recentlyHeard;
    const lag = secondary?.appliedLagMs ?? null;
    const health = this.freshHealth(joined.secondaryId);
    return {
      secondaryId: joined.secondaryId,
      secondaryNickname: this.deps.nickname(joined.secondaryId),
      state: singing ? 'singing' : this.ingress.liveTransportFor(joined.secondaryId) ? 'aligning' : 'joined',
      lagMs: lag === null || !Number.isFinite(lag) ? null : Math.round(lag),
      realigning: this.probe.running,
      realignBlockedReason: this.deps.audibleProbeBlockReason()
        ?? (hasCapture ? null : 'sources-not-streaming'),
      ...(health?.inputClipping ? { inputClipping: true } : {}),
      ...(health?.narrowbandHz ? { narrowbandHz: health.narrowbandHz } : {}),
      ...(hasCapture && this.level.warning ? { levelWarning: this.level.warning } : {}),
      ...(hasCapture && this.balance.verdict ? { balance: this.balance.verdict } : {}),
    };
  }

  /** B's own report of its Mic, while it is this B's and recent. */
  private freshHealth(secondaryId: string, nowMs = performance.now()) {
    const health = this.health;
    return health && health.secondaryId === secondaryId && nowMs - health.receivedAtMs <= SECONDARY_HEALTH_FRESH_MS
      ? health : null;
  }

  /** The `/statusz` audio fields. */
  status(nowMs: number) {
    return {
      duetSecondary: this.deps.session.secondaryMic,
      duetIngress: { ...this.ingress.counts, codec: this.ingress.codec },
      duetContent: this.content.status(),
      duetProbe: this.probe.status(),
      duetYoutube: { lagSource: this.lastLagSource, ...this.sampleSong.diagnostics(nowMs) },
      duetLead: this.seat.active() ? { leadMs: this.lead.leadMs, appliedMs: this.lead.appliedMs } : null,
      duetLevel: this.deps.session.secondaryMic ? this.level.status() : null,
      duetBalance: this.deps.session.secondaryMic
        ? { ...this.balance.status(), applied: this.deps.session.duetBalanceStatus }
        : null,
      duetCapture: (() => {
        const joined = this.seat.active();
        const health = joined ? this.freshHealth(joined.secondaryId, nowMs) : null;
        return health ? {
          capture: health.capture, captureLevel: health.captureLevel,
          inputClipping: health.inputClipping, narrowbandHz: health.narrowbandHz,
          recoveries: health.recoveries, lastRecoveryReason: health.lastRecoveryReason,
          ageMs: Math.round(nowMs - health.receivedAtMs),
        } : null;
      })(),
    };
  }

  /**
   * B's media, in two steps: B's join socket asks for a one-use claim, and a
   * separate media socket of B's redeems it with its registration.
   */
  private handleMedia(socket: RelaySocket, payload: Record<string, unknown>) {
    const { deps } = this;
    if (!socket.participantId || socket.role !== 'unknown' || deps.isInfrastructure(socket)
      || !deps.participantConnected(socket.participantId)) {
      deps.send(socket, { type: 'choir-media-rejected', reason: 'disabled-or-unverified' });
      return;
    }
    const nowMs = performance.now();
    if (payload.type === 'choir-secondary-media-claim-request') {
      const claim = this.claims.issue(socket, nowMs);
      logChoir(claim ? 'b-claim' : 'b-claim-refused', { participant: deps.logLabel(socket.participantId) });
      deps.send(socket, claim
        ? { type: 'choir-secondary-media-claim', ...claim }
        : { type: 'choir-media-rejected', reason: 'claim-not-authorized' });
      return;
    }
    const token = payload.claimToken;
    const rate = payload.sampleRate;
    const version = payload.packetVersion;
    // B speaks PCM v2, or Opus v3 when the Mic codec trial is on (as the main Mic).
    const granted = typeof token === 'string'
      && (version === 2 || (version === 3 && deps.opusAllowed)) && typeof rate === 'number'
      ? this.claims.redeem(socket, token, rate, version, nowMs) : null;
    if (!granted) {
      deps.send(socket, { type: 'choir-media-rejected', reason: 'claim-invalid-or-expired' });
      return;
    }
    logChoir('b-media-registered', {
      participant: deps.logLabel(socket.participantId),
      sampleRate: rate, codec: version === 3 ? 'opus' : 'pcm',
    });
    // A media reconnect within the same seat keeps the gain the singer set.
    // Their page reads the registration value from device storage, which can
    // be unavailable; the seat's own value then still holds.
    const requestedGainDb = deps.requestedGainDb(payload.micGainDb);
    if (requestedGainDb !== null) this.secondaryGainDb = requestedGainDb;
    if (this.secondaryGainDb !== null) deps.session.setSecondaryMicGainDb(this.secondaryGainDb);
    deps.send(socket, { type: 'choir-secondary-media-registered', packetVersion: version, sampleRate: rate });
  }

  /** B joins whoever holds the Mic, or leaves. */
  private handleJoin(socket: RelaySocket, payload: Record<string, unknown>) {
    const { deps } = this;
    if (!socket.participantId || socket.role !== 'unknown' || !deps.participantConnected(socket.participantId)) {
      deps.send(socket, { type: 'choir-consent-rejected', reason: 'unavailable', ...seatCommandId(payload) });
      return;
    }
    const nowMs = performance.now();
    const ownerId = deps.mic.ownerId();
    const joining = payload.type === 'choir-secondary-join';
    let seatChanged = false;
    let resumeTaken = false;
    let accepted: boolean;
    if (!joining) {
      accepted = this.seat.withdraw(socket);
    } else {
      // The current owner is authoritative. A newer page also reports the
      // owner it displayed, so an in-flight tap cannot replace the next duet.
      const ownerMatches = payload.expectedPrimaryId === undefined
        ? payload.resume !== true : payload.expectedPrimaryId === ownerId;
      const current = this.seat.active();
      // Microphone permission may take seconds. A Join pressed on an empty
      // seat is not consent to take it from someone who joined meanwhile.
      seatChanged = ownerMatches && payload.expectedSecondaryId !== undefined && current !== null
        && current.socket !== socket && current.secondaryId !== payload.expectedSecondaryId;
      // A resume only reclaims an empty seat. Another live join, even this
      // singer's own newer tab, keeps it.
      resumeTaken = payload.resume === true && current !== null && current.socket !== socket;
      accepted = ownerId !== null
        // A local file song exists only on the Mic owner's phone: a second
        // singer could neither hear it nor be aligned to it.
        && !deps.session.micPremixed
        && deps.mic.mediaOwnerId() === ownerId
        && ownerMatches && !seatChanged && !resumeTaken
        && this.seat.join(socket, ownerId, { resume: payload.resume === true, ...seatCommandId(payload) });
      if (accepted) {
        // Ask for B's media now rather than on the next mix frame.
        this.lastMediaReadySentMs = Number.NEGATIVE_INFINITY;
        this.askForMedia(nowMs);
      }
    }
    logChoir(joining ? (accepted ? 'b-joined' : 'b-join-refused') : 'b-left', {
      participant: deps.logLabel(socket.participantId),
      micOwner: ownerId ? deps.logLabel(ownerId) : null,
      ...(joining ? { resume: payload.resume === true } : {
        reason: typeof payload.reason === 'string' ? payload.reason.slice(0, 80) : 'unspecified',
      }),
      ...(accepted ? {} : { mediaOwnerMatches: deps.mic.mediaOwnerId() === ownerId }),
    });
    if (!accepted) deps.send(socket, {
      type: 'choir-consent-rejected', reason: seatChanged ? 'seat-changed' : resumeTaken ? 'replaced' : 'invalid-or-stale', ...seatCommandId(payload),
    });
    else if (!joining) deps.send(socket, {
      type: 'choir-secondary-consent-status', status: 'withdrawn', secondaryId: socket.participantId, ...seatCommandId(payload),
    });
  }

  /**
   * Reports from the joined B's page, never answered:
   * - choir-secondary-song-anchor: which capture sample was recorded at which
   *   point of B's local YouTube, for B's YouTube-time alignment;
   * - choir-secondary-page: what B's page shows and plays (its local player
   *   state), logged on change, so a silent or songless B can be explained;
   * - choir-secondary-gain: B's own Mic gain, set on B's page as the main
   *   Mic's is on the owner's;
   * - choir-secondary-health: what B's page sees of its own Mic (device,
   *   applied processing, level, clipping, narrowband), as the main Mic's
   *   uplink health; the device is logged on change;
   * - choir-probe-*: B's test tone played or failed, or B's own Realign.
   */
  private handleReport(socket: RelaySocket, payload: Record<string, unknown>) {
    const { deps } = this;
    const nowMs = performance.now();
    const joined = this.seat.active();
    // Only the socket B joined from speaks for B, as only it may claim B's media.
    if (!joined || socket !== joined.socket || socket.role !== 'unknown') {
      if (payload.type === 'choir-probe-request') deps.send(socket, probeReply(payload, 'unavailable'));
      return;
    }
    switch (payload.type) {
      case 'choir-probe-played':
        this.probe.played({
          requestId: payload.requestId, generation: payload.generation,
          timingDiagnostics: payload.timingDiagnostics,
        }, nowMs);
        return;
      case 'choir-probe-failed':
        this.probe.clientFailed({ requestId: payload.requestId, reason: payload.reason }, nowMs);
        return;
      case 'choir-probe-request': {
        // B's own Realign: only B's test tone; the main Mic's alignment is untouched.
        const generation = deps.session.secondaryMicGeneration;
        let reason: string | null = deps.audibleProbeBlockReason();
        if (reason === null && generation === null) reason = 'sources-not-streaming';
        if (reason === null && this.probe.running) reason = 'calibration-active';
        if (reason === null) {
          this.probe.realign(`${joined.secondaryId}:${generation}`, nowMs);
          if (!this.probe.running) reason = 'unavailable';
          else logChoir('b-realign', {});
          deps.productStatusChanged();
        }
        deps.send(socket, probeReply(payload, reason));
        return;
      }
      case 'choir-secondary-gain': {
        const gainDb = deps.requestedGainDb(payload.micGainDb);
        if (gainDb === null || gainDb === this.secondaryGainDb) return;
        const previousGainDb = this.secondaryGainDb;
        this.secondaryGainDb = gainDb;
        deps.session.setSecondaryMicGainDb(gainDb);
        // As the main Mic's: a lower gain forgets the limiter history, and
        // too quiet is judged again against the peaks already seen.
        if (previousGainDb !== null && this.level.noteMicGainChanged(previousGainDb, gainDb)) deps.productStatusChanged();
        console.warn('[mic-gain]', JSON.stringify({ reason: 'second-mic',
          participant: deps.logLabel(joined.secondaryId), previousGainDb, gainDb }));
        return;
      }
      case 'choir-secondary-health': {
        const health = parseSecondaryMicHealth(payload);
        if (!health) return;
        const changed = this.health?.secondaryId !== joined.secondaryId
          || this.health.inputClipping !== health.inputClipping || this.health.narrowbandHz !== health.narrowbandHz;
        if (health.recoveries > (this.health?.secondaryId === joined.secondaryId ? this.health.recoveries : 0)) {
          logChoir('b-recovered', { participant: deps.logLabel(joined.secondaryId),
            recoveries: health.recoveries, reason: health.lastRecoveryReason });
        }
        this.health = { ...health, secondaryId: joined.secondaryId, receivedAtMs: nowMs };
        const capture = JSON.stringify(health.capture);
        if (capture !== this.lastCaptureReport) {
          this.lastCaptureReport = capture;
          logChoir('b-capture', { participant: deps.logLabel(joined.secondaryId), capture: health.capture });
        }
        if (changed) deps.productStatusChanged();
        return;
      }
      case 'choir-secondary-page': {
        const json = JSON.stringify(payload.page ?? null);
        const report = json.slice(0, 600);
        if (report === this.lastPageReport) return;
        this.lastPageReport = report;
        // A page report is a few hundred characters; anything longer is
        // journaled only as far as it is compared.
        logChoir('b-page', {
          participant: deps.logLabel(joined.secondaryId),
          page: json.length <= 600 ? payload.page ?? null : `${report}…`,
        });
        return;
      }
      default: {
        const a = payload.captureAnchor as Record<string, unknown> | null;
        if (!a || typeof a !== 'object') return;
        this.sampleSong.observe('mic', {
          videoId: String(payload.videoId), state: Number(payload.state),
          playbackRate: Number(payload.playbackRate),
          mediaSeconds: Number(payload.currentTime) + Number(a.mediaDeltaSeconds) * Number(payload.playbackRate),
          generation: Number(a.generation), sampleRate: Number(a.sampleRate),
          sampleIndex: Number(a.sampleIndex), uncertaintyMs: Number(a.uncertaintyMs),
        }, nowMs);
        const reportedLeadMs = Number(payload.leadMs);
        this.lead.anchor(Number.isFinite(reportedLeadMs) ? reportedLeadMs : 0);
        // A reloaded page runs at no lead: tell it again, at most once a second.
        if (this.lead.mismatched && nowMs - this.lastLeadSentMs >= 1_000) this.sendLead(nowMs);
      }
    }
  }

  /**
   * A joined B without media is asked for it (choir-media-ready) on its join
   * socket, at once and then every 3 s until B's media socket is bound: the
   * first ask can be missed by a page still loading, a reload, or a dropped link.
   */
  private askForMedia(nowMs: number) {
    const joined = this.seat.active();
    if (!joined || this.ingress.liveTransportFor(joined.secondaryId)
      || nowMs - this.lastMediaReadySentMs < 3_000) return;
    const socket = this.joinSocket();
    if (!socket) return;
    this.lastMediaReadySentMs = nowMs;
    this.deps.send(socket, { type: 'choir-media-ready' });
  }

  /** Tells B's page how far ahead of the room its song plays (choir-secondary-lead). */
  private sendLead(nowMs: number) {
    const socket = this.joinSocket();
    if (!socket) return;
    this.lastLeadSentMs = nowMs;
    this.deps.send(socket, { type: 'choir-secondary-lead', leadMs: this.lead.leadMs });
  }

  private sampleSongLagMs(nowMs: number): number | null {
    const { session } = this.deps;
    const videoId = this.deps.song.videoId(nowMs);
    if (videoId === null) return null;
    return this.sampleSong.estimate(nowMs, videoId, (side, a) => side === 'mic'
      ? session.secondarySampleSongPosition(a.generation, a.sampleIndex, a.sampleRate)
      : session.sampleSongPosition('backing', a.generation, a.sampleIndex, a.sampleRate),
    session.sampleRate);
  }

  /**
   * Measures B while a song plays and B is in the room output. Each song,
   * pause and resume, or rate change is measured afresh; a seek retires the
   * measurement through the Robot's own seek (robotMappingRevoked). Not keyed on
   * the room song revision: its drift corrections would retire every
   * measurement before it finished.
   */
  private tickContent(nowMs: number) {
    const room = this.deps.song.room(nowMs);
    // The room song itself, not whether the backing is playable yet: windows
    // simply do not fill until backing arrives.
    const playing = room.state === 1 && typeof room.videoId === 'string';
    const key = this.deps.session.secondaryMic && playing ? `${room.videoId}|${room.playbackRate}` : null;
    if (key !== this.contentKey) {
      // Another song is a new reference; a pause or resume of the same one is not.
      const newSong = key !== null && this.contentVideoId !== room.videoId;
      this.contentKey = key;
      if (key !== null) this.contentVideoId = String(room.videoId);
      this.content.reset(key === null ? 'no-song' : newSong ? 'new-song' : 'song', { hard: newSong });
    }
    if (key !== null) this.content.tick(nowMs);
  }

  /** Publish changes in audibility and delivery independently of alignment. */
  private publishSecondaryState() {
    const { session } = this.deps;
    const audible = session.secondaryMic?.audible === true;
    if (audible !== this.lastAudible) {
      this.lastAudible = audible;
      logChoir(audible ? 'b-heard' : 'b-silent', {
        lagMs: session.secondaryMic?.lagMs ?? null, source: this.lastLagSource,
      });
      this.deps.productStatusChanged();
    }
    // B can stay aligned while its PCM stops reaching the mix.
    const recentlyHeard = session.secondaryMic?.recentlyHeard === true;
    if (recentlyHeard !== this.lastRecentlyHeard) {
      this.lastRecentlyHeard = recentlyHeard;
      if (audible) logChoir(recentlyHeard ? 'b-pcm-resumed' : 'b-pcm-stalled', {});
      this.deps.productStatusChanged();
    }
  }

  /** Start B's automatic test tone once per capture; later probes require Realign. */
  private tickSecondaryProbe(secondaryId: string, nowMs: number) {
    const { session } = this.deps;
    const generation = session.secondaryMicGeneration;
    if (generation !== null) {
      this.probe.begin(`${secondaryId}:${generation}`, nowMs, this.deps.audibleProbeBlockReason() === null);
    }
    this.probe.tick(nowMs);
    if (this.probe.state !== this.lastProbeState) {
      this.lastProbeState = this.probe.state;
      logChoir('b-probe', this.probe.status());
      this.deps.productStatusChanged();
    }
  }

  /**
   * Choose the first usable measurement together with its diagnostic source.
   * Content is relative to A; B's probe remains valid with or without a song,
   * until B's song plays ahead. YouTube time comes last.
   */
  private selectSecondaryPlacement(primaryOwnsMic: boolean, youtube: number | null,
    nowMs: number): SecondaryPlacement | null {
    const { deps } = this;
    const { session } = deps;
    if (primaryOwnsMic) {
      const offset = this.content.secondaryOffsetMs;
      if (offset !== null) return { lagMs: session.requestedMicAdvanceMs + offset, source: 'content' };

      // The probe measures B's device as if B's player were at the room's
      // time. B plays ahead only because YouTube time put B far behind the
      // room (2026-10-31: 1505 ms), which the probe cannot see; then YouTube
      // time places B, as the lead was set from it.
      if (!this.lead.playsAhead(deps.song.playing(nowMs))) {
        const probe = this.probe.advanceMs(deps.robot.playerOffsetMs(nowMs), deps.song.playbackRate(nowMs));
        if (probe !== null) return { lagMs: probe, source: 'probe' };
      }

      if (youtube !== null) return { lagMs: youtube, source: 'youtube-time' };
    }
    // A lapse in song-time anchors must not move an already placed singer.
    // Without a song, or before B's first placement, use A's advance. B's own
    // frontier correction still holds back audio that arrives later.
    const alreadyPlaced = session.secondaryMic?.targetLagMs != null;
    if (deps.song.playing(nowMs) && alreadyPlaced) return null;
    return { lagMs: session.requestedMicAdvanceMs, source: 'no-song' };
  }

  /** Place B on the shared Listen/Take output; recording is a passive tap. */
  private placeSecondary(nowMs: number) {
    const { deps } = this;
    const { session } = deps;
    this.publishSecondaryState();
    const pair = this.seat.active();
    if (!session.secondaryMic || !pair || !this.ingress.liveTransportFor(pair.secondaryId)) {
      if (this.probe.running) {
        this.probe.cancelPending();
        this.lastProbeState = this.probe.state;
        deps.productStatusChanged();
      }
      session.detachSecondaryMic();
      return;
    }
    this.tickSecondaryProbe(pair.secondaryId, nowMs);
    if (this.probe.silencing) {
      session.setSecondaryMicLag(null);
      return;
    }

    const primaryOwnsMic = deps.mic.ownerId() === pair.primaryId && deps.mic.mediaOwnerId() === pair.primaryId;
    const youtube = primaryOwnsMic ? this.sampleSongLagMs(nowMs) : null;
    // A Take is a passive tap: B's song moves under it as it would live.
    this.steerLead(youtube, nowMs);
    const placement = this.selectSecondaryPlacement(primaryOwnsMic, youtube, nowMs);
    if (placement === null) {
      // B stays where it was while its song-time anchors lapse.
      const held = session.secondaryMic.targetLagMs;
      if (!this.lagHeld && held != null) logChoir('b-lag-held', { lagMs: Math.round(held) });
      this.lagHeld = true;
      return;
    }
    const { lagMs, source } = placement;
    session.setSecondaryMicLag(lagMs);
    this.journalLag(source, lagMs, nowMs);
    this.lagHeld = false;
  }

  /**
   * Moves B's song ahead when B's YouTube-time lag is more than the mixer can
   * absorb, and back when B is far ahead. Content measured before the move no
   * longer describes B, so it is measured again.
   */
  private steerLead(youtube: number | null, nowMs: number) {
    const from = this.lead.leadMs;
    const next = this.lead.update(youtube);
    if (next === null) return;
    logChoir('b-lead', { leadMs: next, fromMs: from, lagMs: youtube === null ? null : Math.round(youtube) });
    this.content.reset('b-lead', { hard: true });
    this.sendLead(nowMs);
  }

  /**
   * B's lag as asked and as the mixer reads it (`appliedMs`): a lag past the
   * mixer's read-ahead is clamped, and B is heard late by the difference.
   */
  private journalLag(source: SecondaryPlacement['source'], lagMs: number, nowMs: number) {
    const applied = this.deps.session.secondaryMic?.appliedLagMs ?? null;
    const appliedMs = applied === null ? null : Math.round(applied);
    const logged = this.loggedLag;
    const moved = (a: number | null, b: number | null) => a !== b && (a === null || b === null
      || Math.abs(a - b) >= LAG_LOG_MOVE_MS);
    if (source !== this.lastLagSource) {
      logChoir('b-lag-source', { source, lagMs: Math.round(lagMs), appliedMs });
      this.lastLagSource = source;
    } else if (!logged || this.lagHeld || ((moved(lagMs, logged.lagMs) || moved(appliedMs, logged.appliedMs))
      && nowMs - logged.atMs >= LAG_LOG_INTERVAL_MS)) {
      logChoir('b-lag', { source, lagMs: Math.round(lagMs), appliedMs,
        fromMs: logged ? Math.round(logged.lagMs) : null });
    } else return;
    this.loggedLag = { lagMs, appliedMs, atMs: nowMs };
  }
}
