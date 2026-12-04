import { authorityState } from './authority-freshness.js';
import { productIssueTitle, productIssueTitleKey } from './product-issue-copy.js';
import { sendParticipantAuthentication } from './participant-auth.js';
import { openRelaySocket } from './relay-socket.js';
import { waitForSocketOpen } from './socket-open.js';
import { micPresenceDisplayValues } from '../shared/mic-presence-precision.js';
await window.relayIdentityReady;
const t = (key, vars) => window.relayI18n?.t(key, vars) ?? key;
const title = document.querySelector('#live-state-title');
const detail = document.querySelector('#live-state-detail');
const attentionRegion = document.querySelector('#system-attention');
const attentionButton = document.querySelector('#attention-link');
const attentionCopy = document.querySelector('#attention-copy');
const systemPanel = document.querySelector('#system-panel');
const systemRelay = document.querySelector('#system-relay');
const systemPhones = document.querySelector('#system-phones');
const systemRobot = document.querySelector('#system-robot');
const systemAudio = document.querySelector('#system-audio');
const systemTiming = document.querySelector('#system-timing');
const systemRecording = document.querySelector('#system-recording');

if (
  title && detail && attentionRegion && attentionButton && attentionCopy
  && systemPanel && systemRelay && systemPhones && systemRobot
  && systemAudio && systemTiming && systemRecording
) {
  const RECONNECT_MS = 1_000;
  // The broadcasts this socket's message handler reads; Relay sends it no others.
  const LIVE_STATUS_BROADCAST_TYPES = ['product-status', 'room-mic-presence'];
  const PRODUCT_STATUS_REFRESH_MS = 1_000;
  const PRODUCT_STATUS_FRESHNESS_TTL_MS = PRODUCT_STATUS_REFRESH_MS * 4;
  const MIC_PRESENCE_TELEMETRY_INTERVAL_MS = 80;
  let socket = null;
  let reconnectTimer = null;
  let productStatusRefreshTimer = null;
  let productStatusFreshnessTimer = null;
  let latestProductStatus = null;
  let joinedSecondMic = document.body?.dataset.choirGuest === 'joined';
  let productAuthorityFresh = false;
  let lastMicPresenceTelemetryAt = Number.NEGATIVE_INFINITY;
  let roomMicOwnerId = null;
  let roomMicLive = false;

  const timingLabels = {
    idle: () => t('system.idle'),
    calibrating: () => t('system.timing.gettingReady'),
    aligned: () => t('system.timing.aligned'),
    fallback: () => t('system.timing.estimated'),
    stale: () => t('system.attention.timing-recovering'),
    clamped: () => t('system.needsAttention'),
  };

  const takeLabels = {
    idle: () => t('system.take.available'),
    recording: () => t('system.take.recording'),
    finalizing: () => t('system.take.finishing'),
    ready: () => t('system.take.lastReady'),
    failed: () => t('system.needsAttention'),
  };

  function microphoneFailureCopy(rawMessage) {
    const message = typeof rawMessage === 'string' ? rawMessage.trim() : '';
    if (/https/i.test(message)) {
      return t('voice.httpsRequired');
    }
    if (/permission|notallowed|denied/i.test(message)) {
      return t('voice.permissionRequired');
    }
    return message || t('voice.checkAccess');
  }

  const HELD_MIC_STATES = new Set(['starting', 'live', 'interrupted', 'reconnecting']);

  function isSelfOwner(status) {
    return Boolean(
      status?.room?.mic?.ownerId
      && typeof window.relayParticipantId === 'string'
      && status.room.mic.ownerId === window.relayParticipantId,
    );
  }

  function productAuthorityState() {
    return authorityState({
      authorityFresh: productAuthorityFresh,
      lastKnownSnapshot: latestProductStatus,
      commandChannelFresh: false,
      authorized: true,
      serverAllowed: true,
    });
  }

  function publishProductAuthority() {
    const state = productAuthorityState();
    window.relayProductAuthority = state;
    window.dispatchEvent(new CustomEvent('relay-product-authority', { detail: state }));
  }

  function renderStaleSystem() {
    systemPanel.dataset.authorityFresh = 'false';
    systemRelay.textContent = socket?.readyState === WebSocket.OPEN
      ? t('system.connected')
      : t('system.reconnecting');
    for (const node of [systemPhones, systemRobot, systemAudio, systemTiming, systemRecording]) {
      node.textContent = t('system.unknown');
    }
  }

  function dispatchRoomMicPresence(detail) {
    window.dispatchEvent(new CustomEvent('relay-room-mic-presence', { detail }));
  }

  function renderStaleHero() {
    // The room's state is late though the connection may be up: the sentence
    // says what a closed connection says, not the System panel's words.
    title.textContent = t('voice.connecting');
    detail.textContent = '';
    roomMicLive = false;
    roomMicOwnerId = null;
    document.body.dataset.lifecycle = 'unknown';
    document.body.dataset.health = 'unknown';
    document.body.dataset.timing = 'unknown';
    document.body.dataset.roomMic = 'off';
    // data-self-mic keeps the last state heard: the singer's layout does not
    // rearrange because the room's state is late.
    attentionRegion.hidden = true;
    attentionCopy.textContent = '';
    dispatchRoomMicPresence({ active: false, ownerId: null });
  }

  function markProductAuthorityStale() {
    productAuthorityFresh = false;
    renderStaleHero();
    renderStaleSystem();
    publishProductAuthority();
  }

  function stopProductStatusRefresh() {
    if (productStatusRefreshTimer === null) return;
    clearInterval(productStatusRefreshTimer);
    productStatusRefreshTimer = null;
  }

  function stopProductStatusFreshnessDeadline() {
    if (productStatusFreshnessTimer === null) return;
    clearTimeout(productStatusFreshnessTimer);
    productStatusFreshnessTimer = null;
  }

  function observeProductStatus() {
    stopProductStatusFreshnessDeadline();
    productStatusFreshnessTimer = setTimeout(() => {
      productStatusFreshnessTimer = null;
      markProductAuthorityStale();
    }, PRODUCT_STATUS_FRESHNESS_TTL_MS);
    productStatusFreshnessTimer?.unref?.();
  }

  function requestProductStatus() {
    if (socket?.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'product-status-request' }));
  }

  function startProductStatusRefresh() {
    if (productStatusRefreshTimer !== null) return;
    productStatusRefreshTimer = setInterval(requestProductStatus, PRODUCT_STATUS_REFRESH_MS);
    productStatusRefreshTimer?.unref?.();
  }

  function renderRoomMicState(status) {
    const mic = status?.room?.mic ?? {};
    const ownerId = typeof mic.ownerId === 'string' ? mic.ownerId : null;
    const live = mic.state === 'live' && ownerId !== null;
    const ownerChanged = ownerId !== roomMicOwnerId;

    document.body.dataset.roomMic = live ? 'live' : 'off';
    if (!live || ownerChanged) {
      dispatchRoomMicPresence({
        active: false,
        ownerId,
      });
    }

    roomMicOwnerId = ownerId;
    roomMicLive = live;
  }

  function liveCopy(status) {
    const mic = status.room?.mic ?? {};
    const song = status.room?.song ?? {};
    const selfOwner = isSelfOwner(status);
    const micAudioStalled = status.issues?.some((issue) => issue?.code === 'mic-audio-stalled')
      || status.attention?.code === 'mic-audio-stalled';
    // Audio still arriving in part is a different message from audio that
    // stopped: say which, from the cause the product issue already carries.
    const stalledIssues = status.issues?.filter((issue) => issue?.code === 'mic-audio-stalled') ?? [];
    const micAudioIntermittent = stalledIssues.length > 0
      && stalledIssues.every((issue) => issue?.cause === 'mic-audio-intermittent');
    const micAudioBehind = stalledIssues.length > 0
      && stalledIssues.every((issue) => issue?.cause === 'mic-timeline-behind');
    const micNetworkDelayed = stalledIssues.length > 0
      && stalledIssues.every((issue) => issue?.cause === 'mic-uplink-delayed');

    if (status.lifecycle === 'preparing') {
      if (selfOwner && status.timing?.state === 'calibrating') {
        return {
          title: t('voice.gettingReady'),
          detail: t('voice.keepSpeakerAudible'),
        };
      }
      if (song.state === 'handoff') {
        return {
          title: t('voice.songPreparing'),
          detail: selfOwner ? t('voice.playbackMovingHere') : t('voice.playbackChangingPhones'),
        };
      }
      if (selfOwner && mic.state === 'starting') {
        return { title: t('voice.startingYours'), detail: t('voice.waitingFirstAudio') };
      }
      return { title: t('voice.gettingReady'), detail: '' };
    }

    if (mic.state === 'free') {
      if (song.state === 'empty') {
        return { title: t('voice.micFree'), detail: t('voice.addSongToBegin') };
      }
      if (status.lifecycle === 'ready') {
        return { title: t('voice.ready'), detail: t('voice.takeMicWhenReady') };
      }
      return { title: t('voice.micFree'), detail: '' };
    }

    // The sentence says the Mic's state, as the band shows it; the System
    // line names a problem with what is live. A cause does not fix the
    // state: audio held up in the network can stop the Mic, and a phone
    // giving up on its media path leaves it live. A live Mic with a problem
    // is still singing; a stopped one is stopped.
    const micLive = mic.state === 'live';
    const micProblem = micNetworkDelayed || micAudioIntermittent || micAudioBehind || micAudioStalled;

    if (selfOwner) {
      if (micProblem) {
        // The line under the title still says what the problem costs.
        const detail = micNetworkDelayed ? 'voice.networkDelayedDetail'
          : micAudioIntermittent ? 'voice.audioNotReachingRoom'
            : micAudioBehind ? 'voice.audioBehindLiveMix'
              : micLive ? 'voice.mediaConnectedAudioStopped' : 'voice.audioNotArriving';
        return { title: t(micLive ? 'voice.live' : 'voice.interruptedYours'), detail: t(detail), costly: true };
      }
      if (mic.state === 'starting') {
        return { title: t('voice.startingYours'), detail: t('voice.waitingFirstAudio') };
      }
      if (mic.state === 'interrupted') {
        return { title: t('voice.interruptedYours'), detail: t('voice.audioNotArriving') };
      }
      if (mic.state === 'reconnecting') {
        return { title: t('voice.reconnectingYours'), detail: t('voice.holdingPlace') };
      }
      if (status.timing?.state === 'fallback' || status.timing?.state === 'stale') {
        return { title: t('voice.live'), detail: t('voice.timingRecovering') };
      }
      if (song.state === 'playing') {
        return { title: t('voice.live'), detail: t('voice.useSpeaker') };
      }
      return { title: t('voice.live'), detail: t('voice.toRoom') };
    }

    const owner = mic.ownerNickname || t('voice.someone');
    if (micProblem) {
      return { title: owner, detail: t(micLive ? 'voice.singing' : 'voice.interruptedOther') };
    }
    if (mic.state === 'starting') {
      return { title: owner, detail: t('voice.startingOther') };
    }
    if (mic.state === 'interrupted') {
      return { title: owner, detail: t('voice.interruptedOther') };
    }
    if (mic.state === 'reconnecting') {
      return { title: owner, detail: t('voice.reconnecting') };
    }
    return { title: owner, detail: t('voice.singing') };
  }

  function renderSystem(status) {
    const attention = status.attention;
    const issues = Array.isArray(status.issues) ? status.issues : null;
    const robotProblem = issues
      ? issues.some(issue => issue.scope === 'robot')
      : attention?.scope === 'robot';
    const audioProblem = issues
      ? issues.some(issue => issue.affects?.some(impact => impact === 'song' || impact === 'voice'))
      : attention?.code !== 'song-clock-unavailable'
        && ['audio', 'song', 'mic'].includes(attention?.scope);
    const clockIssue = issues?.find(issue => issue.code === 'song-clock-unavailable')
      ?? (attention?.code === 'song-clock-unavailable' ? attention : null);
    const songState = status.room?.song?.state;
    const micState = status.room?.mic?.state;

    systemPanel.dataset.authorityFresh = 'true';
    systemRelay.textContent = socket?.readyState === WebSocket.OPEN ? t('system.connected') : t('system.reconnecting');
    const people = Number(status.room?.participantCount) || 0;
    systemPhones.textContent = t('system.people', { count: people, label: t(people === 1 ? 'system.person' : 'system.peoplePlural') });
    systemRobot.textContent = robotProblem
      ? t('system.needsAttention')
      : status.lifecycle === 'idle' && songState === 'empty'
        ? t('system.idle')
        : t('system.ok');
    systemAudio.textContent = audioProblem
      ? t('system.needsAttention')
      : songState === 'playing' || micState === 'live'
        ? t('system.live')
        : micState === 'starting'
          ? t('system.starting')
          : micState === 'interrupted' || micState === 'reconnecting'
            ? t('system.recovering')
            : songState === 'ready' || songState === 'handoff'
            ? t('system.ready')
            : songState === 'unavailable'
              ? t('system.unknown')
              : t('system.idle');
    systemTiming.textContent = clockIssue
      ? t(productIssueTitleKey(clockIssue))
      : estimateAwaitingProbe(status) || probeUnheardEstimate(status)
      ? t('system.timing.estimated')
      : timingLabels[status.timing?.state]?.() ?? t('system.unknown');
    systemRecording.textContent = takeLabels[status.take?.lifecycle]?.() ?? t('system.unknown');
  }

  /** The domain says the audible probe must wait until this Take ends. */
  function estimateAwaitingProbe(status) {
    return status.timing?.state === 'fallback' && Array.isArray(status.issues)
      && status.issues.some(issue => issue?.scope === 'timing' && issue.recovery === 'recalibrate-after-take');
  }

  /** The Mic never heard the chime (headphones): an estimate, not a recovery in progress. */
  function probeUnheardEstimate(status) {
    return Array.isArray(status.issues)
      && status.issues.some((issue) => issue?.cause === 'timing-probe-unheard');
  }

  /**
   * The System line says each thing once. A Mic that stopped or is
   * reconnecting is a state the sentence already says; the line repeats it
   * only when it names something else (the network behind a stop).
   */
  const SAID_BY_SENTENCE = {
    'system.attention.mic-audio-stalled': ['voice.interruptedYours', 'voice.interruptedOther'],
    'system.attention.mic-reconnecting': ['voice.reconnectingYours', 'voice.reconnecting'],
  };
  /** Steps the room finishes by itself: grey, not a warning. */
  const PROGRESS_TITLES = new Set([
    'system.attention.backing-preparing',
    'system.attention.timing-calibrating',
    'system.attention.mic-reconnecting',
  ]);

  function renderAttention(status, copy) {
    const attention = status.attention;
    if (!attention) {
      attentionRegion.hidden = true;
      attentionCopy.textContent = '';
      return;
    }
    const issue = Array.isArray(status.issues)
      ? status.issues.find(issue => issue?.code === attention.code && issue?.scope === attention.scope) ?? attention
      : attention;
    const titleKey = productIssueTitleKey(issue);
    const said = attention.scope === 'mic' && issue?.subject !== 'secondary'
      && (SAID_BY_SENTENCE[titleKey] ?? []).some((key) => [copy.title, copy.detail].includes(t(key)));
    attentionCopy.textContent = productIssueTitle(issue, t);
    attentionRegion.hidden = said;
    attentionRegion.dataset.scope = attention.scope || '';
    attentionRegion.dataset.severity = attention.severity || 'warning';
    if (PROGRESS_TITLES.has(titleKey)) attentionRegion.dataset.progress = '';
    else delete attentionRegion.dataset.progress;
  }

  /**
   * A second singer joins the heading. The Mic owner sees who is with them,
   * the second singer sees how far along they are, and everyone else sees
   * both names once both voices are in the room. The singer's own problem
   * keeps its line under the title (what it costs).
   */
  function withDuet(copy, status) {
    const duet = status.room?.duet;
    const mic = status.room?.mic;
    if (!duet || mic?.state !== 'live') return copy;
    const partner = duet.secondaryNickname || t('voice.someone');
    const owner = mic.ownerNickname || t('voice.someone');
    if (joinedSecondMic && duet.secondaryId === window.relayParticipantId) {
      return { title: t('voice.duetYours', { name: owner }), detail: t(`voice.duet.self.${duet.state}`) };
    }
    if (isSelfOwner(status)) {
      if (copy.title !== t('voice.live') || copy.costly) return copy;
      return { title: copy.title, detail: t(`voice.duet.owner.${duet.state}`, { name: partner }) };
    }
    if (duet.state !== 'singing' || copy.detail !== t('voice.singing')) return copy;
    return { title: t('voice.duetPair', { owner, partner }), detail: t('voice.singing') };
  }

  function render(status, observed = true) {
    if (!status || status.type !== 'product-status') return;
    if (observed) {
      latestProductStatus = status;
      productAuthorityFresh = true;
      observeProductStatus();
    }
    const copy = withDuet(liveCopy(status), status);
    title.textContent = copy.title;
    detail.textContent = copy.detail;

    const selfOwner = isSelfOwner(status);
    document.body.dataset.lifecycle = status.lifecycle || 'idle';
    document.body.dataset.health = status.health || 'healthy';
    document.body.dataset.timing = status.timing?.state || 'idle';
    // The singer's layout (large title, Mic gain rail, the floor's rules)
    // belongs to this phone holding the Mic, not to its Mic being live: it
    // changes when Take Mic is pressed and when the Mic is put down, never
    // when the first audio arrives, the Mic is interrupted or it reconnects.
    document.body.dataset.selfMic = selfOwner && HELD_MIC_STATES.has(status.room?.mic?.state) ? 'live' : 'off';
    renderRoomMicState(status);

    renderAttention(status, copy);
    renderSystem(status);
    publishProductAuthority();
    if (observed) {
      window.dispatchEvent(new CustomEvent('relay-product-status', { detail: status }));
      publishRoomSecondMic(status.room?.duet?.secondaryId ?? null);
    }
  }

  // Take history reconstructs no room authority, so it does not read
  // ProductStatus. Its feedback guard needs only who holds the second Mic.
  let roomSecondMicId;
  function publishRoomSecondMic(secondaryId, replay = false) {
    if (!replay && secondaryId === roomSecondMicId) return;
    roomSecondMicId = secondaryId;
    window.dispatchEvent(new CustomEvent('relay-room-second-mic', { detail: { secondaryId } }));
  }
  window.addEventListener('relay-request-room-second-mic', () => {
    if (roomSecondMicId !== undefined) publishRoomSecondMic(roomSecondMicId, true);
  });

  function clearReconnect() {
    if (!reconnectTimer) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch(scheduleReconnect);
    }, RECONNECT_MS);
  }

  function acceptRoomMicPresence(message) {
    if (!message || message.type !== 'room-mic-presence' || message.version !== 1) return;
    const ownerId = typeof message.ownerId === 'string' ? message.ownerId : null;
    const captureGeneration = Number(message.captureGeneration);
    const rmsDbfs = Number(message.rmsDbfs);
    const rawF0Hz = message.f0Hz;
    const f0Hz = rawF0Hz === null ? null : Number(rawF0Hz);
    const pitchConfidence = Number(message.pitchConfidence);
    const spectrumBands = Array.isArray(message.spectrumBands)
      ? message.spectrumBands.slice(0, 5).map(Number)
      : [];
    if (
      !ownerId
      || !Number.isInteger(captureGeneration)
      || captureGeneration < 0
      || captureGeneration > 0xffff_ffff
      || !Number.isFinite(rmsDbfs)
      || (f0Hz !== null && (!Number.isFinite(f0Hz) || f0Hz < 80 || f0Hz > 1000))
      || !Number.isFinite(pitchConfidence)
      || pitchConfidence < 0
      || pitchConfidence > 1
      || spectrumBands.length !== 5
      || !spectrumBands.every((band) => Number.isFinite(band) && band >= 0 && band <= 1)
    ) return;

    const mic = latestProductStatus?.room?.mic ?? {};
    const authoritativeOwnerId = typeof mic.ownerId === 'string' ? mic.ownerId : null;
    if (
      !productAuthorityFresh
      || mic.state !== 'live'
      || authoritativeOwnerId === null
      || ownerId !== authoritativeOwnerId
    ) return;

    dispatchRoomMicPresence({
      active: true,
      ownerId,
      captureGeneration: captureGeneration >>> 0,
      rmsDbfs,
      spectrumBands,
      f0Hz,
      pitchConfidence,
    });
  }

  async function connect() {
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
    clearReconnect();
    stopProductStatusRefresh();
    stopProductStatusFreshnessDeadline();
    markProductAuthorityStale();
    const next = openRelaySocket();
    socket = next;

    try {
      await waitForSocketOpen(next);
    } catch (error) {
      // A failed or timed-out handshake leaves no socket that blocks the retry.
      if (socket === next) socket = null;
      throw error;
    }

    if (socket !== next) {
      next.close();
      return;
    }

    // An open status socket is not enough to revive last-known truth. Keep
    // ProductStatus stale until this connection replays a fresh snapshot.
    markProductAuthorityStale();

    next.addEventListener('message', (event) => {
      if (socket !== next || typeof event.data !== 'string') return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'product-status') {
        render(message);
        return;
      }
      if (message.type === 'room-mic-presence') acceptRoomMicPresence(message);
    });

    next.addEventListener('close', () => {
      if (socket !== next) return;
      stopProductStatusRefresh();
      stopProductStatusFreshnessDeadline();
      socket = null;
      markProductAuthorityStale();
      scheduleReconnect();
    });
    next.addEventListener('error', () => {
      try { next.close(); } catch {}
    });

    next.send(JSON.stringify({ type: 'broadcast-subscribe', types: LIVE_STATUS_BROADCAST_TYPES }));
    sendParticipantAuthentication(next);
    requestProductStatus();
    startProductStatusRefresh();
  }

  window.addEventListener('relay-local-mic-level', (event) => {
    if (
      event.detail?.active !== true
      || socket?.readyState !== WebSocket.OPEN
      || !productAuthorityFresh
      || !latestProductStatus
      || !isSelfOwner(latestProductStatus)
      || latestProductStatus.room?.mic?.state !== 'live'
    ) return;

    const captureGeneration = Number(event.detail?.captureGeneration);
    const rmsDbfs = Number(event.detail?.rmsDbfs);
    const rawF0Hz = event.detail?.f0Hz;
    const f0Hz = rawF0Hz === null ? null : Number(rawF0Hz);
    const pitchConfidence = Number(event.detail?.pitchConfidence);
    const spectrumBands = Array.isArray(event.detail?.spectrumBands)
      ? event.detail.spectrumBands.slice(0, 5).map(Number)
      : [];
    if (
      !Number.isInteger(captureGeneration)
      || captureGeneration < 0
      || captureGeneration > 0xffff_ffff
      || !Number.isFinite(rmsDbfs)
      || (f0Hz !== null && (!Number.isFinite(f0Hz) || f0Hz < 80 || f0Hz > 1000))
      || !Number.isFinite(pitchConfidence)
      || pitchConfidence < 0
      || pitchConfidence > 1
      || spectrumBands.length !== 5
      || !spectrumBands.every((band) => Number.isFinite(band) && band >= 0 && band <= 1)
    ) return;

    const now = performance.now();
    if (now - lastMicPresenceTelemetryAt < MIC_PRESENCE_TELEMETRY_INTERVAL_MS) return;
    lastMicPresenceTelemetryAt = now;
    socket.send(JSON.stringify({
      type: 'mic-presence-telemetry',
      version: 1,
      captureGeneration: captureGeneration >>> 0,
      ...micPresenceDisplayValues({ rmsDbfs, spectrumBands, f0Hz, pitchConfidence }),
    }));
  });

  window.addEventListener('relay-microphone-start-failed', (event) => {
    title.textContent = t('voice.micUnavailable');
    detail.textContent = microphoneFailureCopy(event.detail?.message);
    document.body.dataset.selfMic = 'off';
  });

  attentionButton.addEventListener('click', () => {
    window.dispatchEvent(new Event('relay-open-system'));
  });

  window.addEventListener('relay-choir-guest-state', ({ detail }) => {
    const enabled = detail?.enabled === true;
    if (joinedSecondMic === enabled) return;
    joinedSecondMic = enabled;
    if (productAuthorityFresh && latestProductStatus) render(latestProductStatus, false);
  });

  window.addEventListener('relay-locale-changed', () => {
    if (productAuthorityFresh && latestProductStatus) render(latestProductStatus, false);
    else {
      renderStaleHero();
      renderStaleSystem();
    }
  });

  publishProductAuthority();
  connect().catch(scheduleReconnect);
}
