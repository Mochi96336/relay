import {
  createAudioInterruptionTracker,
  shouldRequestAudioResume,
} from './audio-context-recovery.js';
import { sendParticipantAuthentication } from './participant-auth.js';
import {
  claimMicrophoneAudio,
  claimPlaybackAudio,
} from './audio-session-policy.js';
import { IosAudioDestinationRecovery } from './ios-audio-destination-recovery.js';
import {
  MONITOR_PCM_PACKET_VERSION,
  createMonitorPcmReceiver,
} from './monitor-pcm-continuity.js';
import { createStreamingResampler } from './streaming-resampler.js';
import { createListenOpusDecoder, listenOpusDecodingSupported, opusCapabilityWithin } from './listen-opus-decoder.js';
import { LISTEN_VOLUME_KEY, storeNumber, storedNumber } from './device-preferences.js';
await window.relayIdentityReady;
import { shouldForceMuteListen } from './playback-recovery.js';
import { createReconnectBackoff } from './reconnect-backoff.js';
import { wsUrl } from './ws-url.js';
import { openAudioSocket } from './open-audio-socket.js';
import { AUDIO_ACTIVATION_EVENTS, SAME_PRESS_MS, grantsAudioActivation } from './audio-activation.js';

const toggle = document.querySelector('#listen-toggle');
const gainControl = document.querySelector('#listen-gain');
const publisherButton = document.querySelector('#start-publisher');
const takeoverButton = document.querySelector('#confirm-takeover');

if (toggle && gainControl && publisherButton && takeoverButton) {
  const storedVolume = storedNumber(LISTEN_VOLUME_KEY, 0, 100);
  if (storedVolume !== null) gainControl.value = String(storedVolume);
  // Volume 0 reads as off, and turning sound on brings back the last level
  // that could be heard (full, if there never was one).
  let lastAudiblePercent = storedVolume > 0 ? storedVolume : 100;
  const MIX_SAMPLE_RATE = 48_000;
  // The room mix stops the moment this socket drops: reconnect fast, back off
  // only while it keeps failing. See reconnect-backoff.js.
  const reconnectBackoff = createReconnectBackoff();
  const PREBUFFER_MS = 250;
  const MAX_QUEUE_MS = 800;
  // Relay sees only its own socket buffer. Behind a tunnel or reverse proxy
  // the room audio can queue far downstream of it, and this page cannot tell
  // that contiguous audio is stale. Confirming what arrived lets Relay stop
  // sending once too much is outstanding; the hole that leaves brings this
  // page back to the live edge. Frequent enough to stay well inside Relay's
  // one-second allowance, cheap enough to ignore.
  const MONITOR_ACK_INTERVAL_MS = 100;
  let receiveWindow = { startedAt: performance.now(), bytes: 0, kbps: undefined, measuredAt: 0 };
  let lastMonitorAckAt = Number.NEGATIVE_INFINITY;
  let playbackHealthSequence = 0;
  let latestPlaybackHealth = null;
  let playbackHealthEpoch = 0;
  const monitorPcmReceiver = createMonitorPcmReceiver();
  const listenResampler = createStreamingResampler();
  // Opus is offered only when this browser can decode it, and never again in
  // this page once decoding has failed: the page then rejoins on PCM.
  let opusOffer = null;
  let opusRefused = false;
  let directSocketFailed = false;
  const listenOpusDecoder = createListenOpusDecoder({
    onPcm: (pcm, firstSampleIndex) => enqueuePlayback(pcm, firstSampleIndex),
    onError: (error) => {
      console.warn('Listen Opus decoding failed; rejoining on PCM', error);
      opusRefused = true;
      restartMonitorAtLiveEdge();
    },
  });
  const audioInterruption = createAudioInterruptionTracker({ staleAfterMs: PREBUFFER_MS });
  const iosAudioDestinationRecovery = new IosAudioDestinationRecovery();

  let socket = null;
  let pendingSocket = null;
  let transportEpoch = 0;
  let reconnectTimer = null;
  let audioContext = null;
  let playbackNode = null;
  let gainNode = null;
  // The playback worklet can stop running while its context, node and the
  // network all look fine (a processor exception; some browsers never send
  // processorerror). It reports health every 500 ms whatever the audio, so
  // silence from the node itself is the evidence. See replacePlaybackNode.
  let playbackModuleContext = null;
  let lastPlaybackNodeMessageAt = 0;
  let lastPlaybackPostAt = 0;
  const playbackNodeReplacements = [];
  let audioSetupPromise = null;
  let audioUnlockArmed = false;
  // This is a consecutive recovery counter, not a page-lifetime gesture count.
  // A context that has run successfully gets a fresh retry budget after every
  // interruption instead of being destroyed on the first post-background tap.
  let stalledResumeGestures = 0;
  let audioEverRunning = false;
  let liveEdgeRecoveryRequired = false;
  let transportEnabled = false;
  let userMuted = false;
  let micForcedMuted = false;
  let micMuteEpoch = 0;
  let roomMicForcedMuted = false;
  let secondaryMicForcedMuted = false;
  let localSecondaryCapture = false;
  let roomSecondaryOwnerId = null;
  let playbackForcedMuted = false;
  // A local B follower is also an audible song source. Do not double-play
  // Robot Monitor underneath B's own YouTube; preserve user mute preference.
  let choirLocalPlaybackActive = false;
  let roomPlaybackRoleForcedMute = false;
  let takeReviewForcedMuted = false;
  let foregroundAudioBoundary = 0;
  let micAudioBoundary = 0;
  let sourceSampleRate = MIX_SAMPLE_RATE;
  let micPrimaryMode = window.relayMicActionState?.primaryMode === 'takeover'
    ? 'takeover'
    : 'microphone';

  function int16ToFloat32(buffer) {
    const input = new Int16Array(buffer);
    const output = new Float32Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      output[i] = input[i] / (input[i] < 0 ? 0x8000 : 0x7fff);
    }
    return output;
  }

  function volumePercent() {
    return Math.max(0, Math.min(100, Math.round(Number(gainControl.value) || 0)));
  }

  function listenGain() {
    const percent = volumePercent();
    if (percent === 0) return 0;
    // Keep local playback at or below unity. The server mix is already
    // full-scale limited; multiplying it again here would create phone-only clipping.
    return (percent / 100) ** 1.5;
  }

  function effectiveMuted() {
    return userMuted || forcedMuteReason() !== null;
  }

  function audioGraphReady() {
    return Boolean(audioContext && playbackNode && gainNode);
  }

  function audioRendering() {
    return audioGraphReady() && audioContext.state === 'running';
  }

  function monitorTransportWanted() {
    return !effectiveMuted() && audioGraphReady() && audioEverRunning;
  }

  function forcedMuteReason() {
    if (micForcedMuted || roomMicForcedMuted || secondaryMicForcedMuted) return 'mic';
    if (playbackForcedMuted) return 'playback';
    if (takeReviewForcedMuted) return 'review';
    return null;
  }

  function listenState(phase = '') {
    const forcedReason = forcedMuteReason();
    const state = forcedReason === 'mic'
      ? 'mic-muted'
      : forcedReason === 'playback'
        ? 'playback-muted'
        : forcedReason === 'review'
          ? 'review-muted'
          : userMuted
            ? 'muted'
            : audioRendering()
              ? 'audible'
              : 'ready';
    return {
      state,
      phase,
      muted: effectiveMuted(),
      forcedReason,
      userMuted,
      volumePercent: volumePercent(),
      audioReady: audioRendering(),
      transportEnabled,
    };
  }

  // Listen owns WebAudio and mute truth. It deliberately does not own product
  // copy or visible control state: room-sound-ui.js is the single presenter.
  // What the Listen button presents now: a press of a Retry is a start.
  let presentedPhase = '';
  function render(phase = '') {
    presentedPhase = phase;
    const detail = listenState(phase);
    window.relayListenState = detail;
    window.dispatchEvent(new CustomEvent('relay-listen-state', { detail }));
  }

  window.addEventListener('relay-request-listen-state', () => render());

  function updateGain() {
    if (gainNode && audioContext) {
      const target = effectiveMuted() ? 0 : listenGain();
      gainNode.gain.setTargetAtTime(target, audioContext.currentTime, 0.01);
    }
  }

  function clearReconnect() {
    if (!reconnectTimer) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  function finishAudioInterruptionEvidence() {
    if (!audioEverRunning) return false;
    const recovery = audioInterruption.finish();
    if (recovery.requiresLiveEdge) liveEdgeRecoveryRequired = true;
    return recovery.requiresLiveEdge;
  }

  function acknowledgeMonitorFrame(target, frame) {
    const now = performance.now();
    if (now - lastMonitorAckAt < MONITOR_ACK_INTERVAL_MS) return;
    lastMonitorAckAt = now;
    try {
      target.send(JSON.stringify({
        type: 'monitor-ack',
        generation: frame.generation,
        receivedEndSampleIndex: frame.firstSampleIndex + frame.sampleCount,
        ...(latestPlaybackHealth ? { playbackHealth: {
          ...latestPlaybackHealth,
          ageMs: Math.max(0, performance.now() - latestPlaybackHealth.observedAt),
          sampleRate: audioContext?.sampleRate,
          contextState: audioContext?.state,
        } } : {}),
      }));
    } catch {}
  }

  function offerOpus() {
    if (opusRefused) return Promise.resolve(false);
    opusOffer ??= listenOpusDecodingSupported();
    // This connect registers PCM if the browser has not answered in time.
    return opusCapabilityWithin(opusOffer);
  }

  /** Decoded room mix, PCM or Opus, into the resampler and the worklet. */
  function enqueuePlayback(pcm, firstSampleIndex) {
    if (!audioRendering()) return;
    const samples = listenResampler.resample(pcm, {
      sourceRate: sourceSampleRate,
      targetRate: audioContext.sampleRate,
      firstSampleIndex,
    });
    if (samples.length > 0) {
      playbackNode.port.postMessage(samples.buffer, [samples.buffer]);
      lastPlaybackPostAt = performance.now();
    }
  }

  function resetPlaybackHealth(resetReceiveWindow = true) {
    playbackHealthEpoch += 1;
    latestPlaybackHealth = null;
    window.relayListenHealth = null;
    // A same-connection PCM gap resets playback, not network throughput.
    // Only retiring/replacing the transport owns the receive window and ACK clock.
    if (resetReceiveWindow) {
      receiveWindow = { startedAt: performance.now(), bytes: 0, kbps: undefined, measuredAt: 0 };
      lastMonitorAckAt = Number.NEGATIVE_INFINITY;
    }
    window.dispatchEvent(new CustomEvent('relay-listen-health', { detail: null }));
  }

  function resetPlaybackTemporalState(deClick = false) {
    resetPlaybackHealth();
    monitorPcmReceiver.reset();
    listenOpusDecoder.reset();
    listenResampler.reset();
    playbackNode?.port.postMessage({ type: 'reset', deClick, healthEpoch: playbackHealthEpoch });
  }

  function abandonTransportConnection(deClickPlayback = false) {
    transportEpoch += 1;
    clearReconnect();
    const opening = pendingSocket;
    pendingSocket = null;
    if (opening) {
      try { opening.close(); } catch {}
    }
    const closing = socket;
    socket = null;
    if (closing) {
      try { closing.close(); } catch {}
    }
    resetPlaybackTemporalState(deClickPlayback);
  }

  function closeTransport() {
    transportEnabled = false;
    reconnectBackoff.reset();
    liveEdgeRecoveryRequired = false;
    audioInterruption.reset();
    // Mute/ownership teardown discards queued PCM immediately, but the worklet
    // may still be audible while the local gain is ramping down. Preserve only
    // the last emitted sample for the existing 2 ms fade so this temporal reset
    // cannot create a one-sample cut to zero.
    abandonTransportConnection(audioRendering());
  }

  function scheduleReconnect() {
    if (!transportEnabled || !monitorTransportWanted() || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch(() => {
        if (!transportEnabled || !monitorTransportWanted()) return;
        render('reconnecting');
        scheduleReconnect();
      });
    }, reconnectBackoff.nextDelayMs());
  }

  // The broadcasts handleMessage reads. Relay sends this socket no others:
  // the room audio shares its stream, and at Opus bitrates the status traffic
  // the page ignores here was as large as the audio.
  const MONITOR_BROADCAST_TYPES = ['session-status', 'source-status'];

  function handleMessage(message) {
    if (message.type === 'session-status') {
      // The monitor socket already receives authoritative room state. Consume it
      // directly so feedback protection does not depend on the Presence socket
      // being healthy in this tab.
      applyRoomSessionStatus(message);
      return;
    }
    if (message.type === 'registered' && message.role === 'monitor') {
      window.relayListenCodec = message.monitorCodec === 'opus' ? 'opus' : 'pcm';
      return;
    }
    if (message.type === 'source-status') {
      const nextSourceSampleRate = Number(message.mixSampleRate ?? message.sampleRate) || MIX_SAMPLE_RATE;
      if (nextSourceSampleRate !== sourceSampleRate) listenResampler.reset();
      sourceSampleRate = nextSourceSampleRate;
    }
  }

  async function connect() {
    if (
      !transportEnabled
      || !monitorTransportWanted()
      || pendingSocket
      || socket
    ) return;
    const connectEpoch = transportEpoch;
    const withOpus = await offerOpus();
    if (
      connectEpoch !== transportEpoch
      || !transportEnabled
      || !monitorTransportWanted()
      || pendingSocket
      || socket
    ) return;
    // Prefer the same direct route as the microphones. The tunnel can buffer
    // audio beyond Relay's socket, which only Listen's ACKs can detect.
    const tunnelUrl = wsUrl({ compress: false });
    const directUrl = directSocketFailed ? tunnelUrl : wsUrl({ compress: false, direct: true });
    let opening = null;
    const next = await openAudioSocket({
      directUrl, tunnelUrl,
      onPending: candidate => { opening = candidate; pendingSocket = candidate; },
      onDirectFailure: () => { directSocketFailed = true; },
      stillWanted: () => connectEpoch === transportEpoch && transportEnabled && monitorTransportWanted(),
    }).finally(() => { if (pendingSocket === opening) pendingSocket = null; });
    window.relayListenTransport = next.url === directUrl && directUrl !== tunnelUrl ? 'direct' : 'tunnel';

    if (connectEpoch !== transportEpoch || !transportEnabled || !monitorTransportWanted()) {
      next.close();
      return;
    }

    const previous = socket;
    socket = next;
    if (previous && previous !== next) {
      try { previous.close(); } catch {}
    }
    reconnectBackoff.noteConnected(performance.now());
    receiveWindow = { startedAt: performance.now(), bytes: 0, kbps: undefined, measuredAt: 0 };
    lastMonitorAckAt = Number.NEGATIVE_INFINITY;
    // The first reconnect starts 100 ms after a drop, while up to 250 ms of
    // the old stream can still be playing. Discard it with the 2 ms de-click
    // rather than cutting the waveform to zero mid-cycle.
    resetPlaybackTemporalState(audioRendering());
    sendParticipantAuthentication(next);
    next.send(JSON.stringify({
      type: 'register',
      role: 'monitor',
      monitorPacketVersion: MONITOR_PCM_PACKET_VERSION,
      broadcastTypes: MONITOR_BROADCAST_TYPES,
      ...(withOpus ? { monitorCodecs: ['opus'] } : {}),
    }));

    next.addEventListener('message', (event) => {
      if (socket !== next || connectEpoch !== transportEpoch) return;
      if (typeof event.data === 'string') {
        // Only a malformed message is dropped; a fault in handling one surfaces.
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        handleMessage(message);
        return;
      }
      if (!(event.data instanceof ArrayBuffer) || !audioGraphReady()) return;

      const received = monitorPcmReceiver.receive(event.data);
      if (received.action !== 'accept') return;
      if (received.reset) resetPlaybackHealth(false);
      // Delivery, not playback: a frame counts as arrived even if a paused
      // audio graph then discards it.
      acknowledgeMonitorFrame(next, received.frame);
      const receivedAt = performance.now();
      receiveWindow.bytes += event.data.byteLength;
      const elapsed = receivedAt - receiveWindow.startedAt;
      if (elapsed >= 1000) {
        receiveWindow.kbps = receiveWindow.bytes * 8 / elapsed;
        receiveWindow.measuredAt = receivedAt;
        receiveWindow.startedAt = receivedAt;
        receiveWindow.bytes = 0;
      }

      // Keep framing continuity if Safari leaves this page running in the
      // background, but never build a playback backlog while WebAudio is not
      // rendering. A dropped accepted frame is concrete evidence that playback
      // fell behind; a brief resume with no dropped frame can continue in place.
      if (!audioRendering()) {
        if (audioEverRunning) {
          audioInterruption.begin();
          audioInterruption.noteDroppedPlayback();
        }
        return;
      }

      // WebKit can expose `state === running` before delivering statechange.
      // Finish interruption evidence before any recovered PCM reaches the
      // worklet, otherwise one stale frame can slip through that event-order gap.
      if (finishAudioInterruptionEvidence()) {
        restartMonitorAtLiveEdge();
        return;
      }
      if (liveEdgeRecoveryRequired) return;

      if (received.reset) {
        // A listener-specific gap resets playback, while the shared room
        // encoder keeps going. Retire its decoder only with the mix stream.
        if (received.reason === 'generation') listenOpusDecoder.reset();
        listenResampler.reset();
        playbackNode.port.postMessage({ type: 'reset', deClick: true, healthEpoch: playbackHealthEpoch });
      }
      if (received.frame.codec === 'opus') {
        try {
          listenOpusDecoder.decode(received.frame);
        } catch (error) {
          console.warn('Listen Opus decoding failed; rejoining on PCM', error);
          opusRefused = true;
          restartMonitorAtLiveEdge();
        }
        return;
      }
      // A server encoder failure can switch this socket to PCM. Retire any
      // asynchronous Opus output before the first PCM frame takes its place.
      listenOpusDecoder.reset();
      enqueuePlayback(int16ToFloat32(received.frame.pcm), received.frame.firstSampleIndex);
    });

    next.addEventListener('close', () => {
      if (socket !== next || connectEpoch !== transportEpoch) return;
      socket = null;
      resetPlaybackHealth();
      reconnectBackoff.noteClosed(performance.now());
      if (!transportEnabled || !monitorTransportWanted()) return;
      render('reconnecting');
      scheduleReconnect();
    });
    next.addEventListener('error', () => {
      try { next.close(); } catch {}
    });
  }

  function ensureTransport(phase = 'connecting') {
    if (!monitorTransportWanted()) return;
    transportEnabled = true;
    if (socket || pendingSocket || reconnectTimer) {
      render(phase);
      return;
    }
    render(phase);
    connect().catch(() => {
      if (!transportEnabled || !monitorTransportWanted()) return;
      render('reconnecting');
      scheduleReconnect();
    });
  }

  function restartMonitorAtLiveEdge() {
    liveEdgeRecoveryRequired = false;
    audioInterruption.reset();
    // A foreground recovery can resume the AudioContext before stale monitor
    // PCM has been discarded. De-click that immediate live-edge reset without
    // retaining any queued audio from the old transport.
    abandonTransportConnection(audioRendering());
    if (!monitorTransportWanted()) return;
    transportEnabled = true;
    ensureTransport('reconnecting');
  }

  /**
   * Requests a resume without giving anything the chance to wait on it.
   *
   * See ensureAudioGraph: on iOS Safari this promise can stay pending for the
   * life of the page. Callers may only ever fire it and move on.
   */
  function startResume(context) {
    if (!context || !shouldRequestAudioResume(context.state)) return;
    try {
      const pending = context.resume();
      if (pending && typeof pending.catch === 'function') {
        pending.catch((error) => console.warn('Listen AudioContext resume failed', error));
      }
    } catch (error) {
      console.warn('Listen AudioContext resume failed', error);
    }
  }

  function resumeAudioGraph() {
    startResume(audioContext);
  }

  function armAudioUnlock() {
    if (audioUnlockArmed || effectiveMuted() || audioRendering()) return;
    audioUnlockArmed = true;
    for (const type of AUDIO_ACTIVATION_EVENTS) window.addEventListener(type, activateFromGesture, { capture: true });
  }

  function disarmAudioUnlock() {
    if (!audioUnlockArmed) return;
    audioUnlockArmed = false;
    for (const type of AUDIO_ACTIVATION_EVENTS) window.removeEventListener(type, activateFromGesture, true);
  }

  function recoverAudioGraph() {
    if (effectiveMuted() || !audioContext) return;
    resumeAudioGraph();
    reconcile('resumed');
  }

  function scheduleIosAudioDestinationRecovery(boundaryId) {
    const context = audioContext;
    if (!context) return false;
    return iosAudioDestinationRecovery.schedule(boundaryId, {
      context,
      isCurrent: () => audioContext === context,
      isEligible: () => (
        document.visibilityState === 'visible'
        && !effectiveMuted()
        && audioGraphReady()
      ),
    });
  }

  function recoverForegroundAudio() {
    recoverAudioGraph();
    scheduleIosAudioDestinationRecovery(`foreground:${foregroundAudioBoundary}`);
  }

  function publishListenHealth(health) {
    if (health.healthEpoch !== playbackHealthEpoch) return;
    const detail = {
      ...health,
      ...(performance.now() - receiveWindow.measuredAt <= 2000 && receiveWindow.kbps !== undefined
        ? { receivedKbps: receiveWindow.kbps } : {}),
      observedAt: performance.now(),
    };
    window.relayListenHealth = detail;
    latestPlaybackHealth = { ...detail, sequence: ++playbackHealthSequence };
    window.dispatchEvent(new CustomEvent('relay-listen-health', { detail }));
  }

  /** The playback worklet node and its gain, on a context that may outlive them. */
  async function installPlaybackNode(context) {
    if (playbackModuleContext !== context) {
      await context.audioWorklet.addModule('/playback-worklet.js');
      playbackModuleContext = context;
    }
    // Replaced while the module loaded (a newer context, or another install
    // already won): the graph now playing is not this request's to touch.
    if (audioContext !== context || playbackNode) return false;
    const node = new AudioWorkletNode(context, 'playback-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    node.port.postMessage({
      type: 'configure',
      healthEpoch: playbackHealthEpoch,
      prebufferMs: PREBUFFER_MS,
      maxQueueMs: MAX_QUEUE_MS,
    });
    node.port.onmessage = (event) => {
      if (node === playbackNode) lastPlaybackNodeMessageAt = performance.now();
      if (node !== playbackNode || !transportEnabled || effectiveMuted() || !audioRendering()) return;
      if (event.data?.type === 'health') {
        publishListenHealth(event.data);
        return;
      }
      if (event.data?.type === 'buffering') render('buffering');
      if (event.data?.type === 'playing') render('playing');
    };
    node.addEventListener?.('processorerror', () => {
      if (node === playbackNode) replacePlaybackNode('processorerror');
    });

    const localGain = context.createGain();
    gainNode = localGain;
    playbackNode = node;
    lastPlaybackNodeMessageAt = performance.now();
    node.connect(localGain).connect(context.destination);
    updateGain();
    return true;
  }

  /** One node install at a time on a surviving context; shares audioSetupPromise. */
  function installNodeOnce(context) {
    if (audioSetupPromise) return audioSetupPromise;
    const setup = installPlaybackNode(context);
    audioSetupPromise = setup;
    const settle = () => { if (audioSetupPromise === setup) audioSetupPromise = null; };
    setup.then(settle, settle);
    return setup;
  }

  /** Within the replacement budget (three a minute), counting this one. */
  function takePlaybackNodeReplacement() {
    const now = performance.now();
    while (playbackNodeReplacements.length && now - playbackNodeReplacements[0] > 60_000) playbackNodeReplacements.shift();
    if (playbackNodeReplacements.length >= 3) return false;
    playbackNodeReplacements.push(now);
    return true;
  }

  /** As a failed start: Listen shows Retry and the next press builds a fresh node. */
  function offerPlaybackRetry() {
    userMuted = true;
    claimPlaybackAudio(false);
    closeTransport();
    render('start-failed');
  }

  function installReplacementNode(context) {
    installNodeOnce(context).then(() => {
      if (audioContext !== context || !playbackNode) return;
      if (monitorTransportWanted()) restartMonitorAtLiveEdge();
      else reconcile('resumed');
    }).catch((error) => {
      console.error('Listen playback node could not be replaced', error);
      if (audioContext !== context || playbackNode) return;
      // Nothing plays now, and the silence watchdog only watches a node:
      // try again within the same budget, then offer Retry.
      if (!takePlaybackNodeReplacement()) {
        offerPlaybackRetry();
        return;
      }
      setTimeout(() => {
        if (audioContext !== context || playbackNode || effectiveMuted()) return;
        installReplacementNode(context);
      }, 500);
    });
  }

  /**
   * A playback node that stopped running is replaced on the same context
   * (a new context could need another user gesture on phones), and the
   * monitor restarts at the live edge. The user's volume and any forced mute
   * carry over through updateGain/reconcile. Bounded: after three
   * replacements in a minute Listen shows Retry, as after a failed start,
   * and the next press builds a fresh node.
   */
  function replacePlaybackNode(reason) {
    const context = audioContext;
    const dead = playbackNode;
    if (!context || !dead) return;
    console.warn('Listen playback worklet stopped; replacing it', reason);
    playbackNode = null;
    try { dead.port.onmessage = null; dead.disconnect(); } catch {}
    try { gainNode?.disconnect(); } catch {}
    gainNode = null;
    resetPlaybackHealth(false);
    if (!takePlaybackNodeReplacement()) {
      offerPlaybackRetry();
      return;
    }
    render('interrupted');
    installReplacementNode(context);
  }

  // Only while the context runs and audio is being handed to the node: a
  // suspended or hidden-and-paused page, or a muted Listen, proves nothing.
  setInterval(() => {
    if (!playbackNode || !audioRendering() || !transportEnabled || effectiveMuted()) return;
    const now = performance.now();
    if (now - lastPlaybackPostAt > 1_000) return;
    if (now - lastPlaybackNodeMessageAt > 3_000) replacePlaybackNode('silent');
  }, 1_000);

  /** Resolves false when a newer request replaced this one before it finished. */
  async function ensureAudioGraph() {
    if (audioGraphReady()) {
      resumeAudioGraph();
      return true;
    }
    // Waiters share the whole request, so a replaced request answers them
    // false too, never with its own late failure.
    if (audioSetupPromise) return audioSetupPromise;
    // The context survived but its playback node was retired: replace only the node.
    if (audioContext && !playbackNode) {
      const context = audioContext;
      await installNodeOnce(context);
      if (audioContext !== context) return false;
      resumeAudioGraph();
      return true;
    }
    const setup = createAudioGraph();
    audioSetupPromise = setup;
    try {
      return await setup;
    } finally {
      if (audioSetupPromise === setup) audioSetupPromise = null;
    }
  }

  async function createAudioGraph() {
    // Tell iOS this document intends durable media playback before creating
    // the WebAudio graph. Unsupported browsers simply ignore the policy.
    claimPlaybackAudio(true);
    let context;
    try {
      context = new AudioContext({ latencyHint: 'interactive' });
    } catch (error) {
      claimPlaybackAudio(false);
      throw error;
    }
    audioContext = context;
    context.addEventListener('statechange', () => {
      if (audioContext !== context) return;
      if (context.state === 'running') {
        if (audioEverRunning) finishAudioInterruptionEvidence();
        audioEverRunning = true;
        stalledResumeGestures = 0;
        disarmAudioUnlock();
      } else if (!effectiveMuted()) {
        if (audioEverRunning) audioInterruption.begin();
        startResume(context);
        armAudioUnlock();
      }
      reconcile(context.state === 'running' ? 'resumed' : 'interrupted');
    });
    // Consume the user's first interaction immediately. Fetching the worklet
    // before resume can lose transient autoplay permission on mobile.
    // Asked for, never waited on. iOS Safari leaves this promise pending
    // indefinitely when it will not start the context yet - no error, no
    // resolution - and awaiting it here stranded the whole graph: the
    // worklet was never fetched, `reconcile()` never ran, and because
    // `audioSetupPromise` is only cleared in a `finally` that also never
    // ran, every later press awaited the same dead promise. The button
    // stopped responding for the rest of the session.
    startResume(context);

    try {
      await installPlaybackNode(context);
      return audioContext === context;
    } catch (error) {
      // This request owns only its own context. If a newer one replaced it
      // while the worklet loaded (a stuck context discarded by a gesture),
      // the graph now playing belongs to that request: leave it running,
      // and its callers leave the presentation to that request too.
      if (audioContext !== context) {
        try { await context.close(); } catch {}
        return false;
      }
      audioContext = null;
      playbackNode = null;
      gainNode = null;
      audioEverRunning = false;
      liveEdgeRecoveryRequired = false;
      audioInterruption.reset();
      claimPlaybackAudio(false);
      try { await context.close(); } catch {}
      throw error;
    }
  }

  function reconcile(phase = '') {
    updateGain();
    if (effectiveMuted()) {
      disarmAudioUnlock();
      closeTransport();
      render(phase);
      return;
    }
    if (!audioGraphReady()) {
      armAudioUnlock();
      render(phase || 'first-interaction');
      return;
    }
    if (!audioRendering()) {
      startResume(audioContext);
      armAudioUnlock();
      if (audioEverRunning) {
        audioInterruption.begin();
        ensureTransport('interrupted');
        return;
      }
      render('first-interaction');
      return;
    }

    if (audioEverRunning) finishAudioInterruptionEvidence();
    audioEverRunning = true;
    stalledResumeGestures = 0;
    disarmAudioUnlock();
    if (liveEdgeRecoveryRequired) {
      restartMonitorAtLiveEdge();
      return;
    }
    ensureTransport(phase || 'connecting');
  }

  function forceMicMute(phase = 'mic-active') {
    micMuteEpoch += 1;
    micForcedMuted = true;
    reconcile(phase);
  }

  function restoreAfterMic(phase = 'resumed') {
    micForcedMuted = false;
    if (roomMicForcedMuted || secondaryMicForcedMuted) {
      reconcile('mic-owned');
      return;
    }
    if (playbackForcedMuted) {
      reconcile('song-owned');
      return;
    }
    if (takeReviewForcedMuted) {
      reconcile('take-review');
      return;
    }
    if (userMuted) {
      reconcile('user-muted');
      return;
    }
    reconcile(phase);
  }

  function restoreAfterMicBoundary(phase = 'resumed') {
    // app.js emits terminal lifecycle only after capture teardown and the owned
    // AudioContext close have completed. Listen therefore restores playback
    // directly from that transaction boundary instead of guessing a later task.
    claimMicrophoneAudio(false);
    restoreAfterMic(phase);
    micAudioBoundary += 1;
    scheduleIosAudioDestinationRecovery(`post-mic:${micAudioBoundary}`);
  }

  function setRoomMicForcedMute(forced) {
    if (roomMicForcedMuted === forced) return;
    roomMicForcedMuted = forced;
    if (forced) {
      reconcile('mic-owned');
      return;
    }
    if (micForcedMuted || secondaryMicForcedMuted) {
      reconcile('mic-starting');
      return;
    }
    if (playbackForcedMuted) {
      reconcile('song-owned');
      return;
    }
    if (takeReviewForcedMuted) {
      reconcile('take-review');
      return;
    }
    if (userMuted) {
      reconcile('user-muted');
      return;
    }
    reconcile('resumed');
  }

  function setPlaybackForcedMute(forcedByRoomRole) {
    const forced = forcedByRoomRole || choirLocalPlaybackActive;
    if (playbackForcedMuted === forced) return;
    playbackForcedMuted = forced;
    if (forced) {
      reconcile('song-owned');
      return;
    }
    if (micForcedMuted || roomMicForcedMuted || secondaryMicForcedMuted) {
      reconcile('mic-owned');
      return;
    }
    if (takeReviewForcedMuted) {
      reconcile('take-review');
      return;
    }
    if (userMuted) {
      reconcile('user-muted');
      return;
    }
    reconcile('resumed');
  }

  function setTakeReviewForcedMute(forced) {
    if (takeReviewForcedMuted === forced) return;
    takeReviewForcedMuted = forced;
    // Take review is a local overlay just like Mic/holder feedback protection.
    // It must not rewrite the user's own mute preference; when review ends,
    // reconcile() resumes only if no other forced/user mute reason remains.
    reconcile(forced ? 'take-review' : 'resumed');
  }

  /**
   * Throws away a context that will not start, so the next one can.
   *
   * Safari can leave an AudioContext permanently unable to run: `resume()` is
   * accepted inside a real gesture, its promise never settles, and `state`
   * never leaves `suspended`. A successful running state resets the retry
   * budget, so a later OS interruption gets one real resume gesture before the
   * graph is replaced.
   */
  function discardStuckAudioGraph() {
    closeTransport();
    const stuck = audioContext;
    audioContext = null;
    playbackNode = null;
    gainNode = null;
    audioSetupPromise = null;
    audioEverRunning = false;
    liveEdgeRecoveryRequired = false;
    audioInterruption.reset();
    stalledResumeGestures = 0;
    if (stuck) {
      try { void stuck.close(); } catch {}
    }
  }

  let lastActivationPressMs = -Infinity;

  async function activateFromGesture(event) {
    // A press on the Listen button is that button's own action (its click
    // follows); unlocking here too would act twice on one press.
    if (event?.target instanceof Node && toggle.contains(event.target)) return;
    // Only the moment a press grants activation can start sound: on a phone
    // that is the finger lifting, not touching down. Each press counts once.
    if (!grantsAudioActivation(event)) return;
    const pressAt = Number.isFinite(event?.timeStamp) ? event.timeStamp : performance.now();
    if (pressAt - lastActivationPressMs < SAME_PRESS_MS) return;
    lastActivationPressMs = pressAt;
    if (audioContext && !audioRendering() && !effectiveMuted()) {
      if (stalledResumeGestures >= 1) {
        discardStuckAudioGraph();
      } else {
        stalledResumeGestures = 1;
        resumeAudioGraph();
      }
    }
    try {
      if (await ensureAudioGraph() === false) return;
      reconcile();
      if (audioContext && !audioRendering() && !effectiveMuted()) {
        stalledResumeGestures = Math.max(1, stalledResumeGestures);
      }
    } catch (error) {
      console.error(error);
      armAudioUnlock();
      render('retry');
    }
  }

  toggle.addEventListener('click', async () => {
    if (forcedMuteReason() !== null) return;
    // The button shows Retry (a failed start, or a failed unlock that left
    // userMuted false): pressing it means start, never mute. So does sound the
    // browser has not let start yet, which the button shows as off.
    const retryShown = presentedPhase === 'retry' || presentedPhase === 'start-failed';
    const heldBack = !userMuted && !audioRendering();
    // Playing at 0% is shown as off (room-sound-presentation.js): pressing it
    // turns sound on, never mutes it.
    const silentByVolume = !userMuted && !heldBack && volumePercent() === 0;
    userMuted = retryShown || heldBack || silentByVolume ? false : !userMuted;
    if (!userMuted && volumePercent() === 0) {
      gainControl.value = String(lastAudiblePercent);
      storeNumber(LISTEN_VOLUME_KEY, volumePercent());
    }
    claimPlaybackAudio(!userMuted);
    if (!userMuted) {
      try {
        if (await ensureAudioGraph() === false) return;
      } catch (error) {
        console.error(error);
        userMuted = true;
        claimPlaybackAudio(false);
        render('start-failed');
        return;
      }
    }
    reconcile();
  });

  gainControl.addEventListener('input', () => {
    if (volumePercent() > 0) lastAudiblePercent = volumePercent();
    storeNumber(LISTEN_VOLUME_KEY, volumePercent());
    updateGain();
    render('volume-change');
  });

  // Presence owns whether the primary Mic action is an ordinary request or a
  // takeover. Listen consumes that state directly rather than reading a DOM
  // label written by the Mic presenter.
  window.addEventListener('relay-mic-action-state', (event) => {
    micPrimaryMode = event.detail?.primaryMode === 'takeover' ? 'takeover' : 'microphone';
  });

  // Product semantics are negative: room audio is wanted by default, while
  // local source roles temporarily overlay forced mute reasons. Do not rewrite
  // the user's own mute preference when Mic or Song ownership comes and goes.
  // The capture-phase AudioSession claim happens before app.js starts
  // getUserMedia(), so iOS enters play-and-record before opening the input.
  publisherButton.addEventListener('click', () => {
    if (micPrimaryMode !== 'takeover') {
      claimMicrophoneAudio(true);
      forceMicMute('mic-starting');
    }
  }, { capture: true });
  takeoverButton.addEventListener('click', () => {
    claimMicrophoneAudio(true);
    forceMicMute('handoff-starting');
  }, { capture: true });
  window.addEventListener('relay-request-microphone', () => {
    claimMicrophoneAudio(true);
    forceMicMute('handoff-starting');
  }, { capture: true });
  window.addEventListener('relay-retry-microphone', () => {
    claimMicrophoneAudio(true);
    forceMicMute('mic-starting');
  }, { capture: true });
  window.addEventListener('relay-microphone-started', () => {
    claimMicrophoneAudio(true);
    forceMicMute('mic-owned');
  });
  window.addEventListener('relay-microphone-ended', () => {
    restoreAfterMicBoundary();
  });
  window.addEventListener('relay-microphone-start-failed', () => {
    restoreAfterMicBoundary('mic-failed-resume');
  });
  // The Mic on this page is replacing a stuck AudioContext and needs the output
  // to itself. Listen is muted for as long as the Mic is on, and unmuting it
  // resumes this context.
  window.addEventListener('relay-release-audio-output', (event) => {
    if (!effectiveMuted() || audioContext?.state !== 'running') return;
    event.detail.waitUntil(audioContext.suspend());
  });

  // Read by a silent Mic on this page: both contexts share Safari's one output.
  window.addEventListener('relay-listen-clock', (event) => {
    if (audioContext) event.detail.report({ state: audioContext.state, seconds: audioContext.currentTime });
  });

  function applyRoomSessionStatus(status) {
    const participantId = typeof window.relayParticipantId === 'string'
      ? window.relayParticipantId
      : null;
    const ownerId = typeof status?.micOwnerId === 'string'
      ? status.micOwnerId
      : null;
    setRoomMicForcedMute(Boolean(participantId && ownerId === participantId));
  }

  window.addEventListener('relay-session-status', (event) => applyRoomSessionStatus(event.detail));
  // Presence may have received its first snapshot before this module loaded.
  // Request an immediate replay so initial multi-tab ownership cannot race the
  // listener registration above.
  window.dispatchEvent(new Event('relay-request-session-status'));

  window.addEventListener('relay:playback-view', (event) => {
    roomPlaybackRoleForcedMute = shouldForceMuteListen({
      role: event.detail?.role,
      timeline: event.detail?.timeline,
    });
    setPlaybackForcedMute(roomPlaybackRoleForcedMute);
  });
  function reconcileSecondaryMicMute() {
    // Tabs of this browser share an identity and can use the same speaker.
    const forced = localSecondaryCapture
      || (roomSecondaryOwnerId !== null && roomSecondaryOwnerId === window.relayParticipantId);
    if (forced === secondaryMicForcedMuted) return;
    secondaryMicForcedMuted = forced;
    reconcile(forced ? 'mic-active' : 'resumed');
  }
  function acceptRoomDuet(status) {
    roomSecondaryOwnerId = status?.room?.duet?.secondaryId ?? null;
    reconcileSecondaryMicMute();
  }
  window.addEventListener('relay-choir-guest-state', ({ detail }) => {
    localSecondaryCapture = detail?.captureRequested === true || detail?.enabled === true;
    reconcileSecondaryMicMute();
  });
  window.addEventListener('relay-product-status', ({ detail }) => acceptRoomDuet(detail));
  acceptRoomDuet(window.relayProductAuthority?.lastKnownSnapshot);
  window.dispatchEvent(new Event('relay-request-choir-guest-state'));
  window.addEventListener('relay-choir-local-playback', (event) => {
    choirLocalPlaybackActive = event.detail?.active === true;
    setPlaybackForcedMute(roomPlaybackRoleForcedMute);
  });
  // A B follower may have initialized before Listen's own module.
  window.dispatchEvent(new Event('relay-request-choir-local-playback'));
  window.addEventListener('relay-take-review-playback', (event) => {
    setTakeReviewForcedMute(event.detail?.active === true);
  });

  // Browsers do not generally allow a newly navigated page to speak before a
  // user gesture. Keep the gate armed until AudioContext itself reports
  // `running`; requesting resume is not enough evidence that sound can play.
  armAudioUnlock();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      foregroundAudioBoundary += 1;
      iosAudioDestinationRecovery.cancel();
      return;
    }
    recoverForegroundAudio();
  });
  window.addEventListener('pageshow', recoverForegroundAudio);
  window.addEventListener('pagehide', () => {
    foregroundAudioBoundary += 1;
    iosAudioDestinationRecovery.cancel();
  });

  window.addEventListener('beforeunload', () => {
    iosAudioDestinationRecovery.cancel();
    disarmAudioUnlock();
    closeTransport();
    claimPlaybackAudio(false);
    claimMicrophoneAudio(false);
    if (audioContext) {
      try { audioContext.close(); } catch {}
    }
  }, { once: true });

  updateGain();
  render('first-interaction');
}
