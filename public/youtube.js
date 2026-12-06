import './playback-prewarm-trigger.js';
import { playbackContinuationDecision, reloadDesiredFromRoom } from './playback-continuation.js';
import { PlaybackHandoff } from './playback-handoff.js';
import { YouTubePlaybackTarget } from './youtube-playback-target.js';
import { shouldRestoreRoomAfterCommandTerminal } from './room-song-command-terminal.js';
import {
  ROOM_SONG_LOCAL_JUMP_TOLERANCE_SECONDS,
  ROOM_SONG_RATE_TOLERANCE,
  roomSongCommandConvergence,
  roomSongCommandLocalDeltaEvidence,
} from './room-song-command-convergence.js';
import { isNewPlayIntent, settledPlaybackState } from './song-playback-intent.js';
import { formatTime } from './time-format.js';

const t = (key, vars) => window.relayI18n?.t(key, vars) ?? key;
const input = document.querySelector('#youtube-url');
const loadButton = document.querySelector('#load-youtube');
const stateNode = document.querySelector('#youtube-state');
const timelineNode = document.querySelector('#youtube-timeline');
const noteNode = document.querySelector('#youtube-note');

const STATE_NAMES = new Map([
  [-1, 'song.state.preparing'],
  [0, 'song.state.ended'],
  [1, 'song.state.playing'],
  [2, 'song.state.paused'],
  [3, 'song.state.buffering'],
  [5, 'song.state.ready'],
]);

const ERROR_NAMES = new Map([
  [2, 'song.error.invalidId'],
  [5, 'song.error.playback'],
  [100, 'song.error.unavailable'],
  [101, 'song.error.embedding'],
  [150, 'song.error.embedding'],
  [153, 'song.error.referer'],
]);

// Confirmation-time media work is speculative. It must eventually retire even
// if Mic ownership succeeds but a formal playback handoff never arrives.
const SPECULATIVE_PREWARM_TIMEOUT_MS = 15_000;
// The direct release packet normally follows the promotion status on the same
// WebSocket. This timer is only damage containment for a broken/disconnected
// control path so an old page cannot remain audible forever.
const OUTGOING_RELEASE_FALLBACK_MS = 2_000;

let player = null;
let playerReady = false;
let playerEpoch = 0;
let loadedVideoId = null;
let telemetryTimer = null;
let previousSnapshot = null;
let apiPromise = null;
let speculativePrewarmTimer = null;
let outgoingReleaseTimer = null;
let autoplayRecoveryTimer = null;
let autoplayRecoveryGeneration = 0;
let localCommandPending = null;
let serverMutation = null;
let playbackRole = 'connecting';
let continuationRestoreKey = null;
let latestPlaybackRoom = null;
let speculativePrewarm = null;
let outgoingHandoffId = null;
let autoplayRecoveryRequired = false;
// The note under the player speaks only when playback needs this person: the
// browser held the sound, the player failed, or the link is not a video.
// Progress and routine facts stay silent, so the note does not reflow the
// page while a song plays. A problem lasts until the player is seen playing
// or another song is loaded.
let playerProblem = null;
// A link that is not a video is said under the field, in every layout the
// field shows in (song-surface.css), until the next Load or Cancel.
const songStage = input?.closest?.('.song-stage') ?? null;
let invalidLinkProblem = null;
let localPlaybackTarget = null;

function applyLocalPlayback(desired, { mode = 'reuse', seek = false, isCurrent = () => true } = {}) {
  localPlaybackTarget?.retire();
  const target = new YouTubePlaybackTarget(player, desired, {
    mode, seek, isCurrent: () => localPlaybackTarget === target && isCurrent(),
  });
  localPlaybackTarget = target;
  target.observe();
}


// Player construction and presentation are adapters; the handoff owns its
// identity, mutation sequence, mute provenance and delayed work.
const playbackHandoff = new PlaybackHandoff({
  getPlayer: () => playerReady ? player : null,
  ensurePlayer,
  onMutation: (mutation) => { serverMutation = mutation; },
  onTimelineBoundary: (videoId) => {
    if (videoId !== null) loadedVideoId = videoId;
    previousSnapshot = null;
  },
  onNote: () => quietNote(),
  onReady: (handoffId) => window.dispatchEvent(new CustomEvent('relay:song-handoff-ready', {
    detail: { handoffId },
  })),
  onFailure: (handoffId, reason) => window.dispatchEvent(new CustomEvent('relay:song-handoff-failed', {
    detail: { handoffId, reason },
  })),
  onStalled: (handoffId, readiness) => window.dispatchEvent(new CustomEvent('relay:song-handoff-stalled', {
    detail: { handoffId, ...readiness },
  })),
  sampleNow,
});

function parseVideoId(rawValue) {
  // Zero-width characters ride along with links copied from chat apps.
  const value = rawValue.replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value;
  const whole = videoIdFromLink(value);
  if (whole) return whole;
  // A share often comes with words around it ("分享 https://youtu.be/…",
  // "<https://…>", a title on the line above): take the first link in it
  // that names a video.
  const links = value.match(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:youtube(?:-nocookie)?\.com|youtu\.be)\/[^\s<>"'`）」』】]*/gi) ?? [];
  for (const link of links) {
    const id = videoIdFromLink(link);
    if (id) return id;
  }
  return null;
}

function videoIdFromLink(value, depth = 0) {
  let url;
  try {
    url = new URL(value);
  } catch {
    // A link copied without its scheme (youtu.be/..., www.youtube.com/watch?v=...).
    try {
      url = new URL(`https://${value}`);
    } catch {
      return null;
    }
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let candidate = null;

  if (host === 'youtu.be') {
    candidate = url.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (host === 'consent.youtube.com' && depth === 0) {
    // The cookie wall wraps the real link.
    const next = url.searchParams.get('continue');
    return next ? videoIdFromLink(next, depth + 1) : null;
  } else if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    if (url.pathname === '/watch') {
      candidate = url.searchParams.get('v');
    } else if (url.pathname === '/attribution_link' && depth === 0) {
      const inner = url.searchParams.get('u');
      return inner ? videoIdFromLink(`https://www.youtube.com${inner.startsWith('/') ? '' : '/'}${inner}`, depth + 1) : null;
    } else {
      const [kind, id] = url.pathname.split('/').filter(Boolean);
      if (['embed', 'shorts', 'live', 'v', 'watch'].includes(kind)) candidate = id ?? null;
    }
  }

  return candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
}

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;

  apiPromise = new Promise((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady;
    let script = null;

    /**
     * A failed attempt has to leave nothing behind.
     *
     * The memoized promise and the injected <script> are both guards against
     * loading the API twice, so either one surviving a failure makes the
     * failure permanent: the promise is handed to every later caller already
     * rejected, and the tag makes a retry wait on a callback that has no
     * script left to fire it. On the robot that turns a temporary outage -
     * booting before the network is up - into a page that cannot load a song
     * again until someone reloads it, which nobody is there to do.
     */
    const fail = (error) => {
      clearTimeout(timeout);
      window.onYouTubeIframeAPIReady = previousReady;
      apiPromise = null;
      script?.remove();
      reject(error);
    };

    const timeout = setTimeout(() => fail(new Error('YouTube IFrame API timed out.')), 15_000);

    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      previousReady?.();
      resolve(window.YT);
    };

    script = document.querySelector('script[data-relay-youtube-api]');
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.dataset.relayYoutubeApi = 'true';
      script.addEventListener('error', () => {
        fail(new Error('Could not load YouTube IFrame API.'));
      }, { once: true });
      document.head.append(script);
    }
  });

  return apiPromise;
}

function setPlayerState(state, detail = '') {
  const key = STATE_NAMES.get(state);
  const label = key ? t(key) : `state ${state}`;
  stateNode.textContent = detail ? `${label} · ${detail}` : label;
}

function reportedVideoId() {
  try {
    const value = player?.getVideoData?.()?.video_id;
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

function actualVideoId() {
  return reportedVideoId() ?? loadedVideoId;
}

function readSnapshot() {
  if (!playerReady || !player || !loadedVideoId) return null;

  const now = performance.now();
  const previous = previousSnapshot;
  const state = Number(player.getPlayerState());
  const currentTime = Number(player.getCurrentTime());
  const duration = Number(player.getDuration());
  const playbackRate = Number(player.getPlaybackRate());
  const bufferedFraction = Number(player.getVideoLoadedFraction());
  const currentVideoId = actualVideoId() ?? loadedVideoId;
  if (currentVideoId) loadedVideoId = currentVideoId;

  let timelineDeltaSeconds = 0;
  if (previous && previous.videoId === currentVideoId) {
    const elapsedSeconds = (now - previous.sampledAtPerformanceMs) / 1000;
    const expected = previous.state === 1 && state === 1
      ? previous.currentTime + elapsedSeconds * previous.playbackRate
      : previous.currentTime;
    timelineDeltaSeconds = currentTime - expected;
  }

  const snapshot = {
    videoId: currentVideoId,
    state,
    currentTime,
    duration,
    playbackRate,
    bufferedFraction,
    sampledAtMs: performance.timeOrigin + now,
    sampledAtPerformanceMs: now,
    timelineDeltaSeconds,
    previousVideoId: previous?.videoId ?? null,
    previousState: previous?.state ?? null,
    // What the player was doing before it started buffering, so a stall cannot
    // erase the state a classification is meant to compare against.
    previousSettledState: settledPlaybackState(previous),
    previousPlaybackRate: previous?.playbackRate ?? null,
  };

  previousSnapshot = snapshot;
  return snapshot;
}

function activeServerMutation() {
  if (!serverMutation) return null;
  // Room commands and same-tab reload restoration stay authoritative until the
  // server proves convergence. Local timeouts would otherwise erase the exact
  // mutation identity while the iframe is still loading or autoplay is waiting
  // on a user gesture.
  if (serverMutation.source === 'room-command' || serverMutation.source === 'restore') return serverMutation;
  if (performance.now() <= serverMutation.expiresAt) return serverMutation;
  serverMutation = null;
  return null;
}

function requestRoomSongCommand(detail) {
  // The server is the playback-authority boundary. In particular, a page that
  // still renders as observer may legitimately recover a stale/disconnected
  // leader. Do not veto that request from a possibly older client snapshot.
  localCommandPending = {
    action: detail.action,
    commandId: null,
    requestedAt: performance.now(),
  };
  quietNote();
  window.dispatchEvent(new CustomEvent('relay:room-song-command-intent', { detail }));
  return true;
}

function normalizedDesiredState(value) {
  const desired = value && typeof value === 'object' ? value : null;
  if (!desired) return null;
  const videoId = typeof desired.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(desired.videoId)
    ? desired.videoId
    : null;
  const positionSeconds = Number(desired.positionSeconds);
  const state = Number(desired.state);
  const playbackRate = Number(desired.playbackRate);
  if (
    !videoId
    || !Number.isFinite(positionSeconds)
    || positionSeconds < 0
    || ![1, 2, 5].includes(state)
    || !Number.isFinite(playbackRate)
    || playbackRate <= 0
  ) return null;
  // A desired state always carries a position, because it describes the room.
  // Only a command that exists to move the player says so, and an older page or
  // a payload without the flag keeps the previous behaviour of positioning.
  const mustApplyPosition = desired.mustApplyPosition !== false;
  return { videoId, positionSeconds, state, playbackRate, mustApplyPosition, ended: desired.ended === true };
}

function projectedDesiredPosition(mutation, now = performance.now()) {
  if (!mutation?.desired) return null;
  const elapsedSeconds = mutation.desired.state === 1
    ? Math.max(0, now - mutation.appliedAtPerformanceMs) / 1000
    : 0;
  return mutation.desired.positionSeconds + elapsedSeconds * mutation.desired.playbackRate;
}

function roomSongCommandTransitionsObserved(snapshot, mutation) {
  const transitions = new Set();
  if (!snapshot || !mutation) return transitions;
  const owned = Array.isArray(mutation.ownedMutations)
    ? mutation.ownedMutations
    : [mutation.action];
  const observed = mutation.observedCommandTransitions instanceof Set
    ? mutation.observedCommandTransitions
    : new Set();

  if (owned.includes('play') && !observed.has('play')) {
    // The IFrame is allowed to enter BUFFERING before it reports PLAYING. That
    // first intermediate edge belongs to Play when playback was not already
    // running, but the same causal transition may create correction debt once.
    if (Number(snapshot.state) === 3) {
      const settled = snapshot.previousSettledState ?? snapshot.previousState;
      if (Number(settled) !== 1) transitions.add('play');
    } else if (isNewPlayIntent(snapshot)) {
      transitions.add('play');
    }
  }
  if (
    owned.includes('pause')
    && !observed.has('pause')
    && snapshot.state === 2
    && snapshot.previousState !== 2
  ) transitions.add('pause');
  if (
    owned.includes('rate')
    && !observed.has('rate')
    && Number.isFinite(snapshot.previousPlaybackRate)
    && Number.isFinite(snapshot.playbackRate)
    && Math.abs(snapshot.playbackRate - snapshot.previousPlaybackRate) > ROOM_SONG_RATE_TOLERANCE
  ) transitions.add('rate');
  return transitions;
}

function snapshotConvergence(snapshot, mutation) {
  if (!snapshot || !mutation?.desired) return 'none';
  const projectedPositionSeconds = projectedDesiredPosition(
    mutation,
    snapshot.sampledAtPerformanceMs,
  );
  const convergence = roomSongCommandConvergence({
    desired: mutation.desired,
    observed: snapshot,
    projectedPositionSeconds,
    requirePosition: mutation.source === 'restore' && mutation.desired.state === 5
      ? false : mutation.desired.mustApplyPosition !== false,
  });

  // A state/rate command can create a one-off media-clock discontinuity while
  // its commanded dimension changes. Record only that observed discontinuity
  // as correction debt. Elapsed command age alone never grows position
  // authority once the player is already stable in the commanded state.
  if (mutation.source === 'room-command') {
    const elapsedSinceApplySeconds =
      Math.max(0, snapshot.sampledAtPerformanceMs - mutation.appliedAtPerformanceMs) / 1000;
    const commandTransitions = roomSongCommandTransitionsObserved(snapshot, mutation);
    const evidence = roomSongCommandLocalDeltaEvidence({
      desired: mutation.desired,
      timelineDeltaSeconds: snapshot.timelineDeltaSeconds,
      elapsedSinceApplySeconds,
      commandTransition: commandTransitions.size > 0,
      correctionDebtSeconds: mutation.correctionDebtSeconds ?? 0,
    });
    if (!evidence.explained) return 'none';
    if (!(mutation.observedCommandTransitions instanceof Set)) {
      mutation.observedCommandTransitions = new Set();
    }
    for (const transition of commandTransitions) {
      mutation.observedCommandTransitions.add(transition);
    }
    mutation.correctionDebtSeconds = evidence.correctionDebtSeconds;
  }

  return convergence;
}

function snapshotMatchesDesired(snapshot, mutation) {
  return snapshotConvergence(snapshot, mutation) !== 'none';
}

function roomCommandOwnsLocalAction(mutation, action) {
  if (mutation?.source !== 'room-command') return false;
  const owned = Array.isArray(mutation.ownedMutations)
    ? mutation.ownedMutations
    : [mutation.action];
  if (owned.includes(action)) return true;
  return action === 'seek' && mutation.desired?.mustApplyPosition === true;
}

function localMutationsForSnapshot(snapshot) {
  if (!snapshot || !snapshot.previousVideoId) return [];
  if (playbackHandoff.pending) return [];

  const mutationContext = activeServerMutation();
  if (mutationContext && mutationContext.source !== 'room-command') return [];

  // Both intermediate and final effects of the active command are authorized.
  // Server completion is stricter: BUFFERING remains pending until PLAYING.
  if (mutationContext?.source === 'room-command' && snapshotMatchesDesired(snapshot, mutationContext)) {
    return [];
  }

  if (snapshot.videoId !== snapshot.previousVideoId) {
    if (!roomCommandOwnsLocalAction(mutationContext, 'load')) {
      return [{ action: 'load', videoId: snapshot.videoId, positionSeconds: Math.max(0, snapshot.currentTime) }];
    }
  }

  // Evaluate every changed dimension independently and send each one, in this
  // order, as a chain the server folds together. One sample can hold two
  // gestures: pressing Play on a finished song jumps back to the start and
  // starts playing at once, and sending only the jump left the room ended
  // while this player played on unauthorized. An owned predecessor effect is
  // skipped, not allowed to hide a simultaneous unowned mutation.
  const mutations = [];
  if (Math.abs(snapshot.timelineDeltaSeconds) > ROOM_SONG_LOCAL_JUMP_TOLERANCE_SECONDS) {
    if (!roomCommandOwnsLocalAction(mutationContext, 'seek')) {
      mutations.push({ action: 'seek', positionSeconds: Math.max(0, snapshot.currentTime) });
    }
  }

  if (
    Number.isFinite(snapshot.previousPlaybackRate)
    && Number.isFinite(snapshot.playbackRate)
    && Math.abs(snapshot.playbackRate - snapshot.previousPlaybackRate) > ROOM_SONG_RATE_TOLERANCE
  ) {
    if (!roomCommandOwnsLocalAction(mutationContext, 'rate')) {
      mutations.push({ action: 'rate', playbackRate: snapshot.playbackRate });
    }
  }

  if (snapshot.state !== snapshot.previousState) {
    // Rebuffering re-enters PLAYING without anyone asking for it; restarting a
    // finished song also passes through BUFFERING. song-playback-intent.js owns
    // the distinction.
    if (isNewPlayIntent(snapshot)) {
      if (!roomCommandOwnsLocalAction(mutationContext, 'play')) mutations.push({ action: 'play' });
    } else if (snapshot.state === 2 && snapshot.previousState !== 2) {
      if (!roomCommandOwnsLocalAction(mutationContext, 'pause')) mutations.push({ action: 'pause' });
    }
  }

  return mutations;
}

function renderSnapshot(snapshot) {
  if (!snapshot) return;

  const buffered = Number.isFinite(snapshot.bufferedFraction)
    ? t('song.buffered', { percent: Math.round(snapshot.bufferedFraction * 100) })
    : t('song.bufferUnknown');

  timelineNode.textContent = `${formatTime(snapshot.currentTime)} / ${formatTime(snapshot.duration)} · ${snapshot.playbackRate || 1}× · ${buffered}`;

  // Telemetry repaints the note through quietNote(), which keeps a post-handoff
  // recovery CTA or a player problem; only observed PLAYING (or a stronger
  // explicit lifecycle transition) clears them. A bad link typed while the
  // song plays is not the player's problem: Load or Cancel clears that.
  if (snapshot.state === 1 && playerProblem !== invalidLinkProblem) playerProblem = null;
  quietNote();

  const mutationContext = activeServerMutation();

  // Speculative warming is strictly local. In particular, an empty/recoverable
  // surface must not turn the hidden muted playback performed while the Mic
  // confirmation is open into a new room command or a competing media clock.
  if (speculativePrewarm && !playbackHandoff.pending) return;

  // A normal observer never publishes a competing media clock. A server-applied
  // room command is different: the server has already authorized this exact
  // transport as the recovery target, so it must be allowed to publish proof
  // even before the next snapshot promotes the page from observer to holder.
  if (playbackRole === 'observer' && mutationContext?.source !== 'room-command') return;

  // During preparation the target player is deliberately loading while muted
  // before it owns the room clock. Do not turn that local preparation into
  // product input.
  if (playbackHandoff.pending?.phase === 'preparing') return;

  // Even after commit, the expected video id is not proof that the iframe has
  // switched. YouTube may temporarily return no video data while changing
  // media; loadedVideoId is only our intent. Never let that fallback complete a
  // handoff or overwrite the room clock with the outgoing video's position.
  if (
    playbackHandoff.pending?.phase === 'committing'
    && reportedVideoId() !== playbackHandoff.pending.videoId
  ) return;

  // Detect a newer native control gesture even while an earlier command is
  // awaiting acceptance/proof. Stable intermediate telemetry stays suppressed
  // until the latest local intent has a server apply.
  const mutations = localMutationsForSnapshot(snapshot);
  if (mutations.length > 0) {
    localPlaybackTarget?.retire();
    for (const mutation of mutations) requestRoomSongCommand(mutation);
    return;
  }
  if (localCommandPending) return;

  if (mutationContext?.suppressTelemetry) return;

  // A reload continuation creates a fresh iframe whose first observable state
  // can be CUED at 0 seconds. That transient state is not room truth. Publish
  // only after the fresh player has converged on the authoritative snapshot;
  // that packet is the proof SongSession needs to promote the new generation.
  if (
    mutationContext?.source === 'restore'
    && !snapshotMatchesDesired(snapshot, mutationContext)
  ) return;

  window.dispatchEvent(new CustomEvent('relay:youtube-telemetry', {
    detail: {
      videoId: snapshot.videoId,
      state: snapshot.state,
      currentTime: snapshot.currentTime,
      duration: snapshot.duration,
      playbackRate: snapshot.playbackRate,
      bufferedFraction: snapshot.bufferedFraction,
      sampledAtMs: snapshot.sampledAtMs,
      sampledAtPerformanceMs: snapshot.sampledAtPerformanceMs,
      timelineDeltaSeconds: snapshot.timelineDeltaSeconds,
    },
  }));
}

function sampleNow() {
  const snapshot = readSnapshot();
  if (snapshot) {
    if (snapshot.state === 1 && autoplayRecoveryRequired) clearAutoplayRecovery();
    setPlayerState(snapshot.state);
    // Detect newer native input before the old target can erase its evidence.
    // renderSnapshot retires that target when it requests a successor command.
    renderSnapshot(snapshot);
  }
  try { localPlaybackTarget?.observe(); } catch {}
  playbackHandoff.reconcile();
}

function startTelemetry() {
  if (telemetryTimer) clearInterval(telemetryTimer);
  sampleNow();
  telemetryTimer = setInterval(sampleNow, 250);
}

function clearSpeculativePrewarmTimer() {
  if (speculativePrewarmTimer !== null) clearTimeout(speculativePrewarmTimer);
  speculativePrewarmTimer = null;
}

function clearOutgoingReleaseTimer() {
  if (outgoingReleaseTimer !== null) clearTimeout(outgoingReleaseTimer);
  outgoingReleaseTimer = null;
}

function showPlayerProblem(render) {
  playerProblem = render;
  noteNode.textContent = render();
}

function quietNote() {
  noteNode.textContent = autoplayRecoveryRequired
    ? t('song.handoffAutoplayRecovery')
    : playerProblem?.() ?? '';
}

function clearAutoplayRecovery() {
  if (autoplayRecoveryTimer !== null) clearTimeout(autoplayRecoveryTimer);
  autoplayRecoveryTimer = null;
  autoplayRecoveryGeneration += 1;
  autoplayRecoveryRequired = false;
}

function retireOutgoingReleaseBarrier() {
  outgoingHandoffId = null;
  clearOutgoingReleaseTimer();
}

function armSpeculativePrewarmTimeout(prewarm) {
  clearSpeculativePrewarmTimer();
  speculativePrewarmTimer = setTimeout(() => {
    if (speculativePrewarm === prewarm && !playbackHandoff.pending) cancelPlaybackPrewarm();
  }, SPECULATIVE_PREWARM_TIMEOUT_MS);
}

function armOutgoingReleaseFallback(handoffId) {
  clearOutgoingReleaseTimer();
  outgoingReleaseTimer = setTimeout(() => {
    if (!handoffId || outgoingHandoffId !== handoffId) return;
    retireOutgoingReleaseBarrier();
    clearAutoplayRecovery();
    if (!playerReady || !player) return;
    serverMutation = {
      source: 'handoff-release-fallback',
      action: 'pause',
      suppressTelemetry: true,
      expiresAt: performance.now() + 1_200,
    };
    try { player.pauseVideo(); } catch {}
    quietNote();
  }, OUTGOING_RELEASE_FALLBACK_MS);
}

function realignCommittingHandoff(timeline) {
  return playbackHandoff.realign(timeline);
}

function projectedPrewarmPosition(prewarm, now = performance.now()) {
  if (!prewarm) return 0;
  const elapsedSeconds = prewarm.desiredState === 1
    ? Math.max(0, now - prewarm.startedAtPerformanceMs) / 1000
    : 0;
  return Math.max(0, prewarm.targetTime + elapsedSeconds * prewarm.playbackRate);
}

function restorePrewarmMute(prewarm) {
  if (!prewarm || !playerReady || !player) return;
  if (prewarm.wasMuted === false) {
    try { player.unMute(); } catch {}
  }
}

function primeSpeculativePrewarm() {
  if (!speculativePrewarm || playbackHandoff.pending || !playerReady || !player) return false;

  const prewarm = speculativePrewarm;
  const targetTime = projectedPrewarmPosition(prewarm);
  try {
    if (prewarm.wasMuted === null) {
      try {
        prewarm.wasMuted = Boolean(player.isMuted());
      } catch (error) {
        // Provenance is required before Relay changes audibility. If the player
        // cannot tell us whether it was muted, fail closed and leave it alone.
        console.warn('Could not read player mute state for speculative prewarm', error);
        clearSpeculativePrewarmTimer();
        if (speculativePrewarm === prewarm) speculativePrewarm = null;
        return false;
      }
    }
    player.mute();
    loadedVideoId = prewarm.videoId;
    previousSnapshot = null;
    applyLocalPlayback({ videoId: prewarm.videoId, positionSeconds: targetTime,
      state: prewarm.desiredState === 1 ? 1 : 5, playbackRate: prewarm.playbackRate }, {
      mode: prewarm.desiredState === 1 ? 'load' : 'cue',
      isCurrent: () => speculativePrewarm === prewarm && !playbackHandoff.pending,
    });
    return true;
  } catch (error) {
    console.warn('Could not prewarm room song playback', error);
    if (speculativePrewarm === prewarm) {
      clearSpeculativePrewarmTimer();
      restorePrewarmMute(prewarm);
      speculativePrewarm = null;
    }
    return false;
  }
}

async function startPlaybackPrewarm() {
  if (playbackHandoff.pending || localCommandPending) return false;
  if (playbackRole === 'holder' || playbackRole === 'preparing') return false;
  if (serverMutation?.source === 'room-command' || serverMutation?.source === 'restore') return false;

  const desired = reloadDesiredFromRoom(latestPlaybackRoom);
  if (!desired?.videoId) return false;

  // A second Mic tap while the same confirmation is open must not replace the
  // object that remembers whether the player was audible before Relay muted it.
  // Otherwise the second attempt observes Relay's own mute and loses the only
  // provenance needed to restore the user's original state.
  if (speculativePrewarm?.videoId === desired.videoId) {
    speculativePrewarm.targetTime = Math.max(0, desired.positionSeconds);
    speculativePrewarm.desiredState = desired.state;
    speculativePrewarm.playbackRate = desired.playbackRate;
    speculativePrewarm.startedAtPerformanceMs = performance.now();
    const prewarm = speculativePrewarm;
    armSpeculativePrewarmTimeout(prewarm);
    await ensurePlayer(desired.videoId, () => speculativePrewarm === prewarm && !playbackHandoff.pending,
      { cue: desired.state === 5 });
    if (speculativePrewarm !== prewarm || playbackHandoff.pending) return false;
    if (playerReady) primeSpeculativePrewarm();
    return true;
  }
  if (speculativePrewarm) cancelPlaybackPrewarm();

  const prewarm = {
    videoId: desired.videoId,
    targetTime: Math.max(0, desired.positionSeconds),
    desiredState: desired.state,
    playbackRate: desired.playbackRate,
    startedAtPerformanceMs: performance.now(),
    wasMuted: null,
  };
  speculativePrewarm = prewarm;
  armSpeculativePrewarmTimeout(prewarm);

  try {
    if (playerReady && player) prewarm.wasMuted = Boolean(player.isMuted());
    await ensurePlayer(prewarm.videoId, () => speculativePrewarm === prewarm && !playbackHandoff.pending,
      { cue: prewarm.desiredState === 5 });
    if (speculativePrewarm !== prewarm || playbackHandoff.pending) return false;
    if (playerReady) primeSpeculativePrewarm();
    return true;
  } catch (error) {
    console.warn('Could not initialize speculative room playback', error);
    if (speculativePrewarm === prewarm) {
      clearSpeculativePrewarmTimer();
      restorePrewarmMute(prewarm);
      speculativePrewarm = null;
    }
    return false;
  }
}

function cancelPlaybackPrewarm() {
  const prewarm = speculativePrewarm;
  clearSpeculativePrewarmTimer();
  speculativePrewarm = null;
  if (!prewarm || playbackHandoff.pending || !playerReady || !player) return;
  if (reportedVideoId() === prewarm.videoId) {
    try { player.pauseVideo(); } catch {}
  }
  restorePrewarmMute(prewarm);
}

function cuePendingHandoff() {
  return playbackHandoff.cue();
}

function applyAuthoritativeRestore() {
  if (serverMutation?.source !== 'restore' || !playerReady || !player) return false;
  const mutation = serverMutation;
  const desired = mutation.desired;
  if (!desired) return false;

  const projectedPosition = projectedDesiredPosition(mutation);
  const targetPosition = Number.isFinite(projectedPosition)
    ? Math.max(0, projectedPosition)
    : desired.positionSeconds;

  loadedVideoId = desired.videoId;
  previousSnapshot = null;
  mutation.desired = { ...desired, positionSeconds: targetPosition };
  mutation.appliedAtPerformanceMs = performance.now();

  applyLocalPlayback({ ...desired, positionSeconds: targetPosition }, {
    mode: desired.state === 5 ? 'cue' : reportedVideoId() !== desired.videoId ? 'load' : 'reuse',
    seek: true, isCurrent: () => serverMutation === mutation,
  });

  quietNote();
  setTimeout(sampleNow, 100);
  setTimeout(sampleNow, 260);
  return true;
}

function handleReady(event) {
  playerReady = true;
  const iframe = event.target.getIframe();
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  setPlayerState(event.target.getPlayerState(), 'ready');

  if (playbackHandoff.pending?.phase === 'preparing') {
    startTelemetry();
    cuePendingHandoff();
    return;
  }

  if (speculativePrewarm) {
    startTelemetry();
    primeSpeculativePrewarm();
    return;
  }

  const pendingRoomApply = serverMutation?.source === 'room-command'
    ? {
        commandId: serverMutation.commandId,
        revision: serverMutation.revision,
        action: serverMutation.action,
        desired: serverMutation.desired,
      }
    : null;
  if (pendingRoomApply) {
    // The first load can create the iframe before YT reports ready. Re-apply the
    // latest self-contained desired state here rather than relying on whatever
    // initial state the iframe happened to choose.
    applyRoomSongCommand(pendingRoomApply)
      .catch(console.error)
      .finally(startTelemetry);
    return;
  }

  if (serverMutation?.source === 'restore') {
    try {
      applyAuthoritativeRestore();
    } catch (error) {
      console.warn('Could not apply reload playback restore', error);
      serverMutation = null;
      continuationRestoreKey = null;
    }
  }

  startTelemetry();
}

function handleStateChange(event) {
  if (event.data === 1 && autoplayRecoveryRequired) clearAutoplayRecovery();
  setPlayerState(event.data);
  sampleNow();
}

function handlePlaybackRateChange(event) {
  setPlayerState(player?.getPlayerState?.() ?? -1, `${event.data}×`);
  sampleNow();
}

function handleError(event) {
  clearAutoplayRecovery();
  const key = ERROR_NAMES.get(event.data);
  const label = () => key ? t(key) : t('song.error.other', { code: event.data });
  setPlayerState(-1, label());
  showPlayerProblem(() => t('song.playerError', { code: event.data, label: label() }));
  if (speculativePrewarm && !playbackHandoff.pending) {
    const prewarm = speculativePrewarm;
    clearSpeculativePrewarmTimer();
    speculativePrewarm = null;
    restorePrewarmMute(prewarm);
  }
  if (playbackHandoff.pending?.phase === 'committing') {
    rollbackCommittedHandoff(`youtube-error-${event.data}`);
  } else if (playbackHandoff.pending) {
    window.dispatchEvent(new CustomEvent('relay:song-handoff-failed', {
      detail: {
        handoffId: playbackHandoff.pending.handoffId,
        reason: `youtube-error-${event.data}`,
      },
    }));
  }
  if (serverMutation?.source === 'room-command' && serverMutation.commandId) {
    window.dispatchEvent(new CustomEvent('relay:room-song-command-failed', {
      detail: {
        commandId: serverMutation.commandId,
        reason: `youtube-error-${event.data}`,
      },
    }));
  }
}

function rollbackCommittedHandoff(reason) {
  return playbackHandoff.rollback(reason);
}

function handleAutoplayBlocked() {
  if (speculativePrewarm && !playbackHandoff.pending) return;

  showPlayerProblem(() => t('song.autoplayBlocked'));

  if (playbackHandoff.pending?.phase === 'committing') {
    rollbackCommittedHandoff('autoplay-blocked');
    return;
  }

  if (serverMutation?.source === 'room-command' && serverMutation.desired?.state === 1) {
    const commandId = serverMutation.commandId;
    serverMutation = null;
    window.dispatchEvent(new CustomEvent('relay:room-song-command-failed', {
      detail: { commandId, reason: 'autoplay-blocked' },
    }));
  }
}

async function ensurePlayer(videoId, isCurrent = () => true, { cue = false } = {}) {
  const YT = await loadYouTubeApi();
  if (!isCurrent()) return null;
  loadedVideoId = videoId;

  let replacementWasMuted = false;
  if (player && cue && YouTubePlaybackTarget.needsFreshCuePlayer(player)) {
    // Generation fences stop callbacks, but cannot cancel a load already posted
    // to an iframe. Isolate that pipeline before granting a new CUED controller.
    const retired = player;
    replacementWasMuted = Boolean(retired.isMuted());
    retired.mute();
    localPlaybackTarget?.retire();
    playerEpoch += 1;
    player = null;
    playerReady = false;
    previousSnapshot = null;
    if (telemetryTimer) clearInterval(telemetryTimer);
    telemetryTimer = null;
    const mount = document.createElement('div');
    mount.id = 'youtube-player';
    retired.getIframe().replaceWith(mount);
    try { retired.destroy(); } catch (error) { console.warn('Could not destroy retired YouTube player', error); }
    if (!isCurrent()) return null;
  }
  if (player) return player;

  const epoch = ++playerEpoch;
  const currentEvent = (handler) => (event) => {
    if (epoch === playerEpoch) handler(event);
  };

  player = new YT.Player('youtube-player', {
    width: 640,
    height: 360,
    videoId,
    playerVars: {
      playsinline: 1,
      origin: location.origin,
    },
    events: {
      onReady: currentEvent((event) => {
        if (replacementWasMuted) event.target.mute();
        handleReady(event);
      }),
      onStateChange: currentEvent(handleStateChange),
      onPlaybackRateChange: currentEvent(handlePlaybackRateChange),
      onError: currentEvent(handleError),
      onAutoplayBlocked: currentEvent(handleAutoplayBlocked),
    },
  });
  return player;
}

async function applyRoomSongCommand(message) {
  const commandId = typeof message.commandId === 'string' ? message.commandId : null;
  const action = typeof message.action === 'string' ? message.action : null;
  const revision = Number(message.revision);
  const desired = normalizedDesiredState(message.desired);
  const supersedesCommandId = typeof message.supersedesCommandId === 'string'
    ? message.supersedesCommandId
    : null;
  const validActions = new Set(['load', 'play', 'pause', 'seek', 'rate']);
  const ownedMutations = Array.isArray(message.ownedMutations)
    ? [...new Set(message.ownedMutations.filter((value) => validActions.has(value)))]
    : [];
  if (ownedMutations.length === 0 && validActions.has(action)) ownedMutations.push(action);
  if (!commandId || !action || !Number.isSafeInteger(revision) || !desired) return;

  if (
    serverMutation?.source === 'room-command'
    && Number.isSafeInteger(serverMutation.revision)
    && serverMutation.revision > revision
  ) return;

  if (action === 'load') playbackHandoff.cancel();
  clearAutoplayRecovery();
  retireOutgoingReleaseBarrier();
  cancelPlaybackPrewarm();
  const inheritedMutation = serverMutation?.source === 'room-command'
    && supersedesCommandId === serverMutation.commandId
    ? serverMutation
    : null;
  const observedCommandTransitions = new Set(inheritedMutation?.observedCommandTransitions ?? []);
  // Re-commanding the same dimension needs a fresh transition observation.
  observedCommandTransitions.delete(action);
  serverMutation = {
    source: 'room-command',
    commandId,
    revision,
    action,
    desired,
    ownedMutations,
    appliedAtPerformanceMs: performance.now(),
    correctionDebtSeconds: inheritedMutation?.correctionDebtSeconds ?? 0,
    observedCommandTransitions,
    suppressTelemetry: false,
    expiresAt: Number.POSITIVE_INFINITY,
  };

  const mutation = serverMutation;
  try {
    await ensurePlayer(desired.videoId, () => serverMutation === mutation, { cue: desired.state === 5 });
    // A newer apply may have arrived while the YouTube API/player was loading.
    // Never let the older async continuation mutate playback afterward.
    if (serverMutation?.source !== 'room-command' || serverMutation.commandId !== commandId) return;
    if (!playerReady || !player) {
      quietNote();
      return;
    }

    // Keep the previous sample across a command apply. The convergence policy
    // distinguishes server effects while preserving enough history to detect a
    // genuinely newer native gesture before the next sample.
    loadedVideoId = desired.videoId;
    serverMutation.appliedAtPerformanceMs = performance.now();

    applyLocalPlayback(desired, {
      mode: desired.state === 5 ? 'cue' : reportedVideoId() !== desired.videoId ? 'load' : 'reuse',
      seek: desired.mustApplyPosition === true,
      isCurrent: () => serverMutation === mutation,
    });
    quietNote();
    setTimeout(() => {
      if (serverMutation?.commandId === commandId) sampleNow();
    }, 80);
    setTimeout(() => {
      if (serverMutation?.commandId === commandId) sampleNow();
    }, 220);
  } catch (error) {
    console.warn('Could not apply room song command', error);
    if (serverMutation?.commandId !== commandId) return;
    serverMutation = null;
    window.dispatchEvent(new CustomEvent('relay:room-song-command-failed', {
      detail: {
        commandId,
        reason: error instanceof Error ? error.message : 'apply-failed',
      },
    }));
  }
}

async function restoreAuthoritativeRoom(room) {
  if (!room || typeof room !== 'object') return;
  localCommandPending = null;
  clearAutoplayRecovery();
  cancelPlaybackPrewarm();

  const desired = reloadDesiredFromRoom(room);
  const videoId = desired?.videoId ?? null;
  if (!videoId) {
    continuationRestoreKey = null;
    if (serverMutation?.source === 'restore') serverMutation = null;
    if (playerReady && player) {
      serverMutation = {
        source: 'restore-empty',
        action: 'pause',
        suppressTelemetry: true,
        expiresAt: performance.now() + 1_500,
      };
      try { player.pauseVideo(); } catch {}
    }
    return;
  }

  try {
    serverMutation = {
      source: 'restore',
      action: 'restore',
      desired,
      appliedAtPerformanceMs: performance.now(),
      suppressTelemetry: false,
      expiresAt: Number.POSITIVE_INFINITY,
    };
    const mutation = serverMutation;
    await ensurePlayer(videoId, () => serverMutation === mutation, { cue: desired.state === 5 });
    if (serverMutation !== mutation) return;
    if (!playerReady || !player) {
      quietNote();
      return;
    }
    applyAuthoritativeRestore();
  } catch (error) {
    console.warn('Could not restore authoritative room song', error);
    if (serverMutation?.source === 'restore') serverMutation = null;
    continuationRestoreKey = null;
  }
}

async function prepareRoomSong(message) {
  const handoffId = typeof message.handoffId === 'string' ? message.handoffId : null;
  const videoId = typeof message.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(message.videoId)
    ? message.videoId
    : null;
  const targetTime = Number(message.serverTime);
  if (!handoffId || !videoId || !Number.isFinite(targetTime)) return;

  clearAutoplayRecovery();
  retireOutgoingReleaseBarrier();
  const preparedPrewarm = speculativePrewarm;
  const reusePreparedPlayer = Boolean(
    preparedPrewarm
    && preparedPrewarm.videoId === videoId
    && playerReady
    && player
    && reportedVideoId() === videoId,
  );
  clearSpeculativePrewarmTimer();
  speculativePrewarm = null;
  if (preparedPrewarm && !reusePreparedPlayer) {
    if (playerReady && player) {
      try { player.pauseVideo(); } catch {}
    }
  }

  localCommandPending = null;
  await playbackHandoff.prepare({
    handoffId,
    videoId,
    targetTime: Math.max(0, targetTime),
    desiredState: Number(message.state),
    playbackRate: Number.isFinite(Number(message.playbackRate)) && Number(message.playbackRate) > 0
      ? Number(message.playbackRate)
      : 1,
  }, {
    reusePreparedPlayer,
    wasMuted: preparedPrewarm?.wasMuted ?? null,
  });
}

function commitRoomSong(message) {
  const pending = playbackHandoff.pending;
  if (pending && pending.handoffId === message.handoffId && Number(message.state) === 5
      && player && YouTubePlaybackTarget.needsFreshCuePlayer(player)) {
    // Natural completion can change a moving commit into a dormant one. Prepare
    // its fresh iframe and acknowledge readiness again inside the server deadline.
    prepareRoomSong({ ...message, videoId: pending.videoId, playbackRate: pending.playbackRate })
      .catch(console.error);
    return;
  }
  playbackHandoff.commit(message);
}

function releaseRoomSong(message) {
  if (outgoingHandoffId && typeof message.handoffId === 'string' && message.handoffId !== outgoingHandoffId) {
    return;
  }
  if (!playerReady || !player) return;
  if (typeof message.videoId === 'string' && loadedVideoId !== message.videoId) return;

  retireOutgoingReleaseBarrier();
  clearAutoplayRecovery();
  serverMutation = {
    source: 'handoff-release',
    action: 'pause',
    suppressTelemetry: true,
    expiresAt: performance.now() + 2_000,
  };
  try {
    player.pauseVideo();
  } catch {}
  quietNote();
}

/**
 * The server gave up waiting for this player to take over.
 *
 * Dropping the pending state matters as much as the note: a stale prepared
 * handoff would otherwise keep answering with a `handoffId` the server has
 * already forgotten.
 */
function cancelRoomSongHandoff() {
  if (!playbackHandoff.pending) return;
  clearAutoplayRecovery();
  playbackHandoff.cancel();
}

function completeRoomSong(message) {
  if (!playbackHandoff.pending || message.handoffId !== playbackHandoff.pending.handoffId) return;
  clearAutoplayRecovery();
  const completed = playbackHandoff.complete(message.handoffId);
  if (completed && serverMutation?.source === 'handoff-commit') serverMutation = null;
  // WebKit can pause media on asynchronous unmute. Only observed PLAYING clears
  // the recovery state; an ordinary telemetry repaint cannot hide it.
  if (completed?.unmuteRequested && completed.desiredState === 1) {
    const recoveryGeneration = autoplayRecoveryGeneration;
    autoplayRecoveryTimer = setTimeout(() => {
      autoplayRecoveryTimer = null;
      if (recoveryGeneration !== autoplayRecoveryGeneration) return;
      if (Number(player?.getPlayerState?.()) !== 1) {
        autoplayRecoveryRequired = true;
        noteNode.textContent = t('song.handoffAutoplayRecovery');
      }
    }, 300);
  }
}

function clearInvalidLink() {
  if (!invalidLinkProblem) return;
  if (playerProblem === invalidLinkProblem) playerProblem = null;
  invalidLinkProblem = null;
  if (songStage) delete songStage.dataset.songLinkInvalid;
  input.removeAttribute('aria-invalid');
  quietNote();
}

function loadVideo() {
  const videoId = parseVideoId(input.value);
  if (!videoId) {
    // The player's state line still describes the player; the note under
    // the field says what is wrong with the link.
    invalidLinkProblem = () => `${t('song.invalidVideo')} · ${t('song.invalidVideoHelp')}`;
    showPlayerProblem(invalidLinkProblem);
    if (songStage) songStage.dataset.songLinkInvalid = 'true';
    input.setAttribute('aria-invalid', 'true');
    return;
  }

  clearInvalidLink();
  playerProblem = null;
  quietNote();
  requestRoomSongCommand({ action: 'load', videoId, positionSeconds: 0 });
}

function trackedRoomCommandId() {
  return localCommandPending?.commandId
    ?? (serverMutation?.source === 'room-command' ? serverMutation.commandId : null);
}

function restoreRoomAfterCommandTerminal(room, trackedCommandId, appliedCommandId = null) {
  if (!shouldRestoreRoomAfterCommandTerminal({
    role: playbackRole,
    trackedCommandId,
    appliedCommandId,
  })) return false;
  // This is a true transaction rollback, not command convergence. If a command
  // really failed after mutating the iframe, restore the complete authoritative
  // room snapshot. Normal Play/Pause must not arrive here merely because the
  // room projection differs; the convergence state machine above prevents that.
  restoreAuthoritativeRoom(room).catch(console.error);
  return true;
}

window.addEventListener('relay:playback-view', (event) => {
  const detail = event.detail ?? {};
  latestPlaybackRoom = detail.room && typeof detail.room === 'object'
    ? detail.room
    : null;
  const nextRole = detail.role;
  if (!['empty', 'holder', 'preparing', 'observer'].includes(nextRole)) return;

  if (
    speculativePrewarm
    && (!latestPlaybackRoom?.videoId || latestPlaybackRoom.videoId !== speculativePrewarm.videoId)
  ) {
    cancelPlaybackPrewarm();
  }

  const timeline = detail.timeline && typeof detail.timeline === 'object'
    ? detail.timeline
    : null;

  // This runs on every fresh authoritative timeline, not only role changes. A
  // target that resumes several seconds behind after BUFFERING therefore gets a
  // chance to seek forward before its next final proof can promote it.
  realignCommittingHandoff(timeline);

  const leaderGeneration = Number(timeline?.playbackGeneration);
  const currentGeneration = Number(detail.playbackGeneration);
  const sameTransport = Boolean(
    timeline
    && typeof detail.transportId === 'string'
    && timeline.playbackTransportId === detail.transportId,
  );
  const exactCurrentLeader = Boolean(
    sameTransport
    && Number.isInteger(leaderGeneration)
    && Number.isInteger(currentGeneration)
    && leaderGeneration === currentGeneration,
  );
  const activeOutgoingHandoffId = exactCurrentLeader
    && timeline?.handoffState !== 'idle'
    && typeof timeline?.handoffId === 'string'
    ? timeline.handoffId
    : null;
  if (activeOutgoingHandoffId) {
    outgoingHandoffId = activeOutgoingHandoffId;
    clearOutgoingReleaseTimer();
  } else if (nextRole === 'holder' && timeline?.handoffState === 'idle' && outgoingHandoffId) {
    // The handoff was cancelled while this page remained/returned holder. A
    // stale fallback must not pause the still-authoritative old player later.
    retireOutgoingReleaseBarrier();
  }

  const continuingSameTransport = Boolean(
    nextRole === 'holder'
    && typeof detail.room?.videoId === 'string'
    && sameTransport
    && Number.isInteger(leaderGeneration)
    && Number.isInteger(currentGeneration)
    && currentGeneration > leaderGeneration,
  );
  const continuationComplete = Boolean(
    nextRole === 'holder'
    && sameTransport
    && Number.isInteger(leaderGeneration)
    && Number.isInteger(currentGeneration)
    && currentGeneration === leaderGeneration,
  );

  if (continuingSameTransport) {
    const restoreKey = playbackContinuationDecision({
      role: nextRole,
      room: detail.room,
      timeline,
      transportId: detail.transportId,
      playbackGeneration: currentGeneration,
    }).key;
    if (restoreKey && continuationRestoreKey !== restoreKey) {
      continuationRestoreKey = restoreKey;
      restoreAuthoritativeRoom(detail.room).catch((error) => {
        continuationRestoreKey = null;
        console.error(error);
      });
    }
  } else if (continuationComplete) {
    continuationRestoreKey = null;
    if (serverMutation?.source === 'restore') serverMutation = null;
  }

  if (nextRole === playbackRole) return;

  playbackRole = nextRole;
  if (nextRole === 'observer') {
    continuationRestoreKey = null;
    localCommandPending = null;
    if (serverMutation?.source === 'room-command' || serverMutation?.source === 'restore') serverMutation = null;

    // A successful handoff promotion is broadcast before the server's direct
    // release packet. The old holder must not treat that generic observer role
    // change as the audible cutover barrier or both phones can be silent while
    // B is still muted waiting for `song-handoff-complete`. Remembering the
    // active outgoing handoff lets the same-socket direct release do the pause.
    if (outgoingHandoffId) {
      armOutgoingReleaseFallback(outgoingHandoffId);
      quietNote();
      return;
    }

    clearAutoplayRecovery();
    if (playerReady && player) {
      serverMutation = {
        source: 'observer-quiet',
        action: 'pause',
        suppressTelemetry: true,
        expiresAt: performance.now() + 1_200,
      };
      try { player.pauseVideo(); } catch {}
    }
    return;
  }

  if (serverMutation?.source === 'observer-quiet') serverMutation = null;
});

window.addEventListener('relay:playback-prewarm-intent', () => {
  startPlaybackPrewarm().catch(console.error);
});
window.addEventListener('relay:playback-prewarm-cancel', () => {
  cancelPlaybackPrewarm();
});

window.addEventListener('relay:recover-room-song', () => {
  requestRoomSongCommand({ action: 'play' });
});

window.addEventListener('relay:room-song-command-sent', (event) => {
  if (!localCommandPending) return;
  localCommandPending.commandId = event.detail?.commandId ?? null;
});
window.addEventListener('relay:room-song-command-accepted', (event) => {
  if (localCommandPending?.commandId === event.detail?.commandId) {
    quietNote();
  }
});
window.addEventListener('relay:room-song-command-apply', (event) => {
  const detail = event.detail ?? {};
  if (localCommandPending?.commandId === detail.commandId) localCommandPending = null;
  applyRoomSongCommand(detail).catch(console.error);
});
window.addEventListener('relay:room-song-command-rejected', (event) => {
  const detail = event.detail ?? {};
  const trackedCommandId = trackedRoomCommandId();
  if (trackedCommandId && detail.commandId && trackedCommandId !== detail.commandId) return;
  localCommandPending = null;
  if (serverMutation?.source === 'room-command') serverMutation = null;
  quietNote();
  restoreRoomAfterCommandTerminal(detail.room, trackedCommandId);
});
window.addEventListener('relay:room-song-command-complete', (event) => {
  const commandId = event.detail?.commandId;
  const trackedCommandId = trackedRoomCommandId();
  if (!trackedCommandId || !commandId || trackedCommandId !== commandId) return;
  if (serverMutation?.commandId === commandId) serverMutation = null;
  if (localCommandPending?.commandId === commandId) localCommandPending = null;
  quietNote();
});
window.addEventListener('relay:room-song-command-failed-ack', (event) => {
  const detail = event.detail ?? {};
  const commandId = detail.commandId;
  const trackedCommandId = trackedRoomCommandId();
  if (!trackedCommandId || !commandId || trackedCommandId !== commandId) return;
  const appliedCommandId = serverMutation?.source === 'room-command'
    ? serverMutation.commandId
    : null;
  localCommandPending = null;
  if (serverMutation?.source === 'room-command') serverMutation = null;
  quietNote();
  restoreRoomAfterCommandTerminal(detail.room, trackedCommandId, appliedCommandId);
});
window.addEventListener('relay:room-song-command-status', (event) => {
  const detail = event.detail ?? {};
  const pendingCommandId = detail.pendingCommandId;
  const trackedCommandId = trackedRoomCommandId();
  if (!trackedCommandId || pendingCommandId !== null) return;

  const appliedCommandId = serverMutation?.source === 'room-command'
    ? serverMutation.commandId
    : null;

  // Completion is delivered before the terminal pending=null status on the
  // same WebSocket. Reaching this branch therefore means timeout, disconnect,
  // or another terminal cleanup for the latest command this page still tracks.
  localCommandPending = null;
  if (serverMutation?.source === 'room-command') serverMutation = null;
  quietNote();
  restoreRoomAfterCommandTerminal(detail.room, trackedCommandId, appliedCommandId);
});

window.addEventListener('relay:song-handoff-prepare', (event) => {
  prepareRoomSong(event.detail ?? {}).catch(console.error);
});
window.addEventListener('relay:song-handoff-commit', (event) => {
  commitRoomSong(event.detail ?? {});
});
window.addEventListener('relay:song-handoff-release', (event) => {
  releaseRoomSong(event.detail ?? {});
});
window.addEventListener('relay:song-handoff-complete', (event) => {
  completeRoomSong(event.detail ?? {});
});
window.addEventListener('relay:song-handoff-cancelled', () => {
  cancelRoomSongHandoff();
});

loadButton.addEventListener('click', loadVideo);
// Cancel (or a song change) closes the editor: its complaint goes with it.
if (songStage && typeof MutationObserver === 'function') {
  // Every playback view writes the attribute again; only true -> false closes.
  new MutationObserver((records) => {
    if (songStage.dataset.songEditing !== 'false') return;
    if (records.some((record) => record.oldValue === 'true')) clearInvalidLink();
  }).observe(songStage, { attributes: true, attributeOldValue: true, attributeFilter: ['data-song-editing'] });
}

input.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  loadVideo();
});

function rerenderLocale() {
  if (playerReady && player && loadedVideoId) setPlayerState(Number(player.getPlayerState()));
  else stateNode.textContent = t('song.notLoaded');
  if (previousSnapshot) {
    const buffered = Number.isFinite(previousSnapshot.bufferedFraction)
      ? t('song.buffered', { percent: Math.round(previousSnapshot.bufferedFraction * 100) })
      : t('song.bufferUnknown');
    timelineNode.textContent = `${formatTime(previousSnapshot.currentTime)} / ${formatTime(previousSnapshot.duration)} · ${previousSnapshot.playbackRate || 1}× · ${buffered}`;
  } else {
    timelineNode.textContent = '--:-- / --:--';
  }
  quietNote();
}

window.addEventListener('relay-locale-changed', rerenderLocale);
rerenderLocale();
