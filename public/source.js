import { probeTimingDiagnostics } from './probe-timing-diagnostics.js';
import { RobotPlayerRetry } from './robot-player-retry.js';
import { wsUrl } from './ws-url.js';
import { formatTime } from './time-format.js';

const armButton = document.querySelector('#arm-source');
const stateNode = document.querySelector('#source-state');
const detailNode = document.querySelector('#source-detail');
const mirrorState = document.querySelector('#mirror-state');
const mirrorTimeline = document.querySelector('#mirror-timeline');
const captureState = document.querySelector('#capture-state');
const sourceVolume = document.querySelector('#source-volume');
const sourceVolumeValue = document.querySelector('#source-volume-value');
const sourceMicGain = document.querySelector('#source-mic-gain');
const sourceMicGainValue = document.querySelector('#source-mic-gain-value');
const timingStatus = document.querySelector('#timing-calibration-status');
const gainAdvice = document.querySelector('#gain-advice');
const vocalFineTune = document.querySelector('#vocal-fine-tune');
const vocalFineTuneValue = document.querySelector('#vocal-fine-tune-value');

const STATE_NAMES = new Map([
  [-1, 'waiting'],
  [0, 'ended'],
  [1, 'playing'],
  [2, 'paused'],
  [3, 'buffering'],
  [5, 'cued'],
]);

const ERROR_NAMES = new Map([
  [2, 'invalid video ID'],
  [5, 'HTML5 playback error'],
  [100, 'video unavailable'],
  [101, 'embedding disabled by owner'],
  [150, 'embedding disabled by owner'],
  [153, 'missing Referer / client identity'],
]);

const ROBOT_DELTA_SETTLE_MS = 1000;
const MAX_MIC_GAIN_DB = 40;

// The robot has no Chrome extension: `scripts/robot-source.sh` routes Chromium
// through a PipeWire sink into backing:stdin. Advice that names the extension
// is wrong there, and this page is the same page in both deployments.
const ROBOT_MODE = new URLSearchParams(location.search).get('robot') === '1';
for (const node of document.querySelectorAll('[data-extension-only]')) node.hidden = ROBOT_MODE;
for (const node of document.querySelectorAll('[data-robot-only]')) node.hidden = !ROBOT_MODE;
const INFRASTRUCTURE_KEY = new URLSearchParams(location.hash.slice(1)).get('infra') ?? '';

let socket = null;
let reconnectTimer = null;
let player = null;
let playerReady = false;
let armed = false;
let latestTimeline = null;
let latestSourceStatus = null;
let latestCalibration = null;
let latestMixHealth = null;
let loadedVideoId = null;
let lastSeekAt = 0;
let playerError = null;
const playerRetry = new RobotPlayerRetry();
// What the server last heard about this player; reset on every connection so
// a new socket starts informed.
let reportedPlayerStatusKey = null;
let robotSuperseded = false;
let robotDeltaSuppressedUntil = 0;
// Every seek must be answered by at least one fresh player offset before the
// next one. Without that the server never gets to re-anchor its content mapping
// between corrections.
let offsetReportedSinceSeek = true;
let activeBackingProbeRequestId = null;
let backingProbeOwner = 'primary';
let scheduledBackingProbeId = null;

function signed(value, suffix = '') {
  const number = Math.round(Number(value) || 0);
  return `${number > 0 ? '+' : ''}${number}${suffix}`;
}

function send(payload) {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(payload));
  return true;
}

/**
 * Tells the server whether this player can play the room's video. A video the
 * Robot cannot play - region-restricted, removed, not embeddable - leaves the
 * room without its Song, and only this page can see why.
 */
function reportPlayerStatus() {
  if (!ROBOT_MODE) return;
  const status = { videoId: loadedVideoId, errorCode: playerError };
  const key = JSON.stringify(status);
  if (key === reportedPlayerStatusKey) return;
  if (send({ type: 'robot-player-status', ...status })) reportedPlayerStatusKey = key;
}

/**
 * Shows the live microphone peak before and after the Mic gain.
 *
 * Reads the running mix health rather than the calibration: calibration asks
 * the singer to stay quiet, so the level it measures is the room, not the
 * voice. Peak is what matters here because peak is what hits the limiter.
 * Whether that level is a problem is the server's Mic level warning, not this
 * page's to judge.
 */
function renderGainAdvice() {
  if (!gainAdvice) return;
  const rawPeak = latestMixHealth?.micPeakDbfs;
  const peak = rawPeak === null || rawPeak === undefined ? Number.NaN : Number(rawPeak);

  if (!Number.isFinite(peak)) {
    gainAdvice.textContent = '連上手機麥克風後，這裡會即時顯示實際電平。';
    return;
  }

  const current = Math.round(Number(sourceMicGain.value) || 0);
  gainAdvice.textContent = `麥克風峰值 ${peak.toFixed(1)} dBFS · 加上 Mic gain 後 ${(peak + current).toFixed(1)} dBFS`;
}

/**
 * The mixer clamps the read-ahead to what the prebuffer affords. When it has
 * to, the vocal sits late by the difference, and nothing else would say so.
 */
function clampNote() {
  const requested = Number(latestSourceStatus?.requestedMicAdvanceMs);
  const applied = Number(latestSourceStatus?.appliedMicAdvanceMs);
  if (!Number.isFinite(requested) || !Number.isFinite(applied)) return '';
  const shortfall = Math.round(requested - applied);
  if (Math.abs(shortfall) < 5) return '';
  return ` · ⚠ 緩衝不足 ${Math.abs(shortfall)} ms，人聲會偏掉；調高 RELAY_LIVE_PREBUFFER_MS`;
}

function safePlayerTime() {
  if (!playerReady || !player) return Number.NaN;
  try {
    return Number(player.getCurrentTime());
  } catch {
    return Number.NaN;
  }
}

function safePlayerState() {
  if (!playerReady || !player) return Number.NaN;
  try {
    return Number(player.getPlayerState());
  } catch {
    return Number.NaN;
  }
}

function safePlaybackRate() {
  if (!playerReady || !player || typeof player.getPlaybackRate !== 'function') return Number.NaN;
  try {
    return Number(player.getPlaybackRate());
  } catch {
    return Number.NaN;
  }
}

function parkSupersededRobot() {
  if (!ROBOT_MODE || robotSuperseded) return;
  robotSuperseded = true;
  activeBackingProbeRequestId = null;
  closeProbeContext();
  armed = false;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  try {
    player?.pauseVideo();
    player?.mute();
  } catch {}
  stateNode.textContent = 'Robot source superseded';
  detailNode.textContent = 'A newer robot source owns playback. This page is parked and will not reconnect.';
  mirrorState.textContent = 'superseded · muted';
}

function applyBalance() {
  const songLevel = Math.max(0, Math.min(100, Number(sourceVolume.value) || 0));
  const micGainDb = Math.max(0, Math.min(MAX_MIC_GAIN_DB, Number(sourceMicGain.value) || 0));

  sourceVolumeValue.value = `${Math.round(songLevel)}%`;
  sourceMicGainValue.value = `${micGainDb > 0 ? '+' : ''}${Math.round(micGainDb)} dB`;

  // Only this page can act on song level - it owns the player - which is why
  // the value lives on the server and arrives here as a message.
  if (playerReady && player) {
    try {
      player.setVolume(songLevel);
    } catch {}
  }

  // The verdict compares the slider against the measurement, so it has to move
  // with the slider and not just with a fresh calibration.
  renderGainAdvice();
}

function applyFineTune() {
  const valueMs = Math.max(-100, Math.min(100, Number(vocalFineTune.value) || 0));
  vocalFineTuneValue.value = signed(valueMs, ' ms');
}

// Must match src/calibration-probe.ts, which builds the reference the server
// correlates against, and public/app.js, which plays the microphone leg.
const PROBE_NOTES = [
  { offsetMs: 0, frequencyHz: 1046.5, gain: 0.24 },
  { offsetMs: 125, frequencyHz: 1318.5, gain: 0.27 },
  { offsetMs: 330, frequencyHz: 1568, gain: 0.32 },
];
const PROBE_NOTE_SECONDS = 0.105;

let probeAudioContext = null;
let probeSoundUntil = 0;

function closeProbeContext() {
  const context = probeAudioContext;
  probeAudioContext = null;
  probeSoundUntil = 0;
  scheduledBackingProbeId = null;
  if (context) void context.close().catch(() => {});
}

/**
 * Opens the probe's audio context and keeps its output stream from being
 * reclaimed.
 *
 * An idle WebAudio graph gets its underlying output stream torn down, and the
 * context goes on reporting `running` while it happens - so the first probe
 * after page load worked and every later one played into nothing, with
 * `state === 'suspended'` never true to catch it. What that looks like from
 * the server is a backing leg correlating at exactly -1 against an all-zero
 * window while the sink's monitor demonstrably still carries the chime.
 *
 * A `ConstantSourceNode` at offset 0 keeps a source node running for the life
 * of the page, which keeps the stream open. It has to be exactly zero: this
 * output is the song's own path into the mix, so anything audible here ends up
 * in the take.
 */
function probeContext() {
  if (probeAudioContext) return probeAudioContext;

  probeAudioContext = new AudioContext({ latencyHint: 'interactive' });
  const keepAlive = probeAudioContext.createConstantSource();
  keepAlive.offset.value = 0;
  keepAlive.connect(probeAudioContext.destination);
  keepAlive.start();
  return probeAudioContext;
}

/**
 * Plays the probe into this page's normal audio output.
 *
 * On the robot that output is `PULSE_SINK=relay_browser`, the same null sink
 * the mirrored YouTube plays into, so the probe reaches the server through
 * PipeWire and `backing:stdin` by exactly the route the song does - which is
 * the whole point: what it measures is that route's delay.
 *
 * Nothing here is audible to anyone. The sink has no speaker behind it.
 */
async function playBackingProbe(requestId, leadMs) {
  const receivedAtMs = performance.now();
  const ownerSocket = socket;
  if (robotSuperseded || activeBackingProbeRequestId !== requestId) return;
  try {
    const context = probeContext();
    // Unconditionally, not only when it reports 'suspended': the state a stale
    // stream leaves behind is 'running', so trusting the state is what let this
    // fail silently. The resume may still settle late, so request identity must
    // be re-proved before any oscillator is scheduled into the backing path.
    await context.resume();
    if (socket !== ownerSocket || context !== probeAudioContext
      || robotSuperseded || activeBackingProbeRequestId !== requestId) return;
    if (context.state !== 'running') {
      throw new Error(`Robot probe AudioContext is ${context.state}.`);
    }

    const scheduledAtMs = performance.now();
    const startTime = context.currentTime + leadMs / 1000;
    scheduledBackingProbeId = requestId;
    for (const note of PROBE_NOTES) {
      const at = startTime + note.offsetMs / 1000;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = note.frequencyHz;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(note.gain, at + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + PROBE_NOTE_SECONDS);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + PROBE_NOTE_SECONDS);
      probeSoundUntil = at + PROBE_NOTE_SECONDS;
    }

    // No generation: the capture this lands in belongs to `backing:stdin`,
    // not to this page, so that page intentionally has no capture generation
    // to report. Request identity still belongs here: a timeout/retry can retire
    // this browser side effect even while the old resume promise is unresolved.
    if (activeBackingProbeRequestId !== requestId) return;
    if (!send({ type: 'calibration-probe-played', target: 'backing', requestId,
      timingDiagnostics: probeTimingDiagnostics(context, receivedAtMs, startTime, scheduledAtMs) })) closeProbeContext();
    activeBackingProbeRequestId = null;
  } catch (error) {
    console.warn('backing probe failed', error);
    if (socket !== ownerSocket || activeBackingProbeRequestId !== requestId) return;
    closeProbeContext();
    activeBackingProbeRequestId = null;
    send({
      type: 'calibration-probe-failed',
      target: 'backing',
      requestId,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

function renderCalibration() {
  const sourceConnected = Boolean(latestSourceStatus?.connected);
  const micConnected = Boolean(latestSourceStatus?.micConnected);
  const phonePlaying = Boolean(latestTimeline?.connected) && Number(latestTimeline?.state) === 1;
  const collecting = latestCalibration?.state === 'collecting';
  const probeActive = latestCalibration?.probeActive === true;
  // A Robot boot probe measures the two capture paths and needs no Song at all;
  // only content correlation needs a playing phone timeline.
  const needsPhonePlaying = latestCalibration?.robotRoute !== true;

  if (robotSuperseded) {
    timingStatus.textContent = '這個 Robot Source 已被較新的頁面取代；不再參與播放或校正。';
    return;
  }

  if (probeActive) {
    const phase = String(latestCalibration?.probePhase ?? '');
    const attempts = latestCalibration?.probeAttempts ?? {};
    const max = Number(latestCalibration?.probeMaxAttempts) || 1;
    const target = phase.startsWith('backing') ? '歌曲路徑' : '手機麥克風';
    const attempt = Number(phase.startsWith('backing') ? attempts.backing : attempts.mic) || 1;
    timingStatus.textContent = `校正中 · ${target} ${Math.min(attempt, max)}/${max} · 這段先不要唱。`;
    return;
  }

  if (collecting) {
    const progress = Math.round((Number(latestCalibration.progress) || 0) * 100);
    const need = Number(latestCalibration.windowsNeeded) || 1;
    const rounds = need > 1
      ? ` · 已一致 ${Number(latestCalibration.windowsAgreed) || 0}/${need} 次`
      : '';
    const provisionalNote = latestCalibration.provisional
      ? ` · 已套用暫定值 ${signed(latestCalibration.micLagMs, ' ms')}，持續確認中`
      : '';
    timingStatus.textContent = latestCalibration.automatic
      ? `自動校正中 ${progress}%${rounds}${provisionalNote} · 手機保持喇叭播放，這段先不要唱。`
      : `Collecting ${progress}%${rounds}${provisionalNote} · 手機保持喇叭播放，先不要說話。`;
    return;
  }

  if (latestCalibration?.state === 'complete') {
    const confidence = Number(latestCalibration.confidence);
    const windows = Array.isArray(latestCalibration.segmentLagsMs)
      ? latestCalibration.segmentLagsMs.map((value) => `${signed(value)} ms`).join(' / ')
      : '';
    const stale = latestCalibration.calibrationStale
      ? ' · ⚠ 已過期，建議重跑'
      : '';
    timingStatus.textContent = `✓ Mic path ${signed(latestCalibration.micLagMs, ' ms')} · confidence ${Number.isFinite(confidence) ? confidence.toFixed(2) : '--'}${windows ? ` · windows ${windows}` : ''}${stale}`;
    return;
  }

  if (latestCalibration?.state === 'failed') {
    timingStatus.textContent = latestCalibration.probeError
      ? `校正停止 · ${latestCalibration.probeError} · 可按 Calibrate timing 手動重試。`
      : latestCalibration.automatic
        ? `自動校正等待可用音訊中 · 上次未成功：${latestCalibration.error ?? '訊號不足'}`
        : `Calibration failed · ${latestCalibration.error ?? 'signal not usable'}。`;
    return;
  }

  if (latestSourceStatus?.timingMode === 'acoustic-calibration') {
    const stale = latestSourceStatus.calibrationStale
      ? ' · ⚠ 設定已改變（麥克風重連 / 播放器 seek），校準值過期，建議重跑'
      : '';
    timingStatus.textContent = `Applied acoustic calibration · Mic path ${signed(latestSourceStatus.calibratedMicLagMs, ' ms')} · fine tune ${signed(latestSourceStatus.vocalFineTuneMs, ' ms')}${stale}${clampNote()}`;
    return;
  }

  if (!sourceConnected || !micConnected) {
    timingStatus.textContent = '先連上手機 Microphone 與 Chrome Source。';
  } else if (needsPhonePlaying && !phonePlaying) {
    timingStatus.textContent = latestCalibration?.autoCalibrate
      ? '手機開始播放後會自動校正，不需要有人在這台電腦前面。'
      : '手機播放 YouTube 後即可按 Calibrate timing。';
  } else {
    const estimate = signed(latestSourceStatus?.micNetworkCompensationMs, ' ms');
    timingStatus.textContent = latestCalibration?.autoCalibrate
      ? `即將自動校正 · 目前人聲補償 ${estimate}。`
      : `Ready · 目前人聲補償 ${estimate}。`;
  }
}

function renderTimeline() {
  const timeline = latestTimeline;
  const connected = Boolean(timeline?.connected);
  const videoId = typeof timeline?.videoId === 'string' ? timeline.videoId : null;
  const target = Number(timeline?.youtubeTime ?? timeline?.serverTime);
  const state = Number(timeline?.state);
  const playerState = safePlayerState();
  const current = safePlayerTime();
  const deltaMs = Number.isFinite(current) && Number.isFinite(target)
    ? (current - target) * 1000
    : Number.NaN;

  armButton.disabled = robotSuperseded || armed || !playerReady || !connected || !videoId;

  if (robotSuperseded) {
    stateNode.textContent = 'Robot source superseded';
    detailNode.textContent = 'A newer robot source owns playback.';
    mirrorState.textContent = 'superseded · muted';
    mirrorTimeline.textContent = '--:-- · Δ ignored';
    renderCalibration();
    return;
  }

  if (!connected || !videoId) {
    stateNode.textContent = 'Waiting for phone timeline';
    detailNode.textContent = '手機開始播放 YouTube 後，這裡會自動找到同一支影片。';
    mirrorState.textContent = 'waiting';
    mirrorTimeline.textContent = '--:-- · Δ -- ms';
    renderCalibration();
    return;
  }

  stateNode.textContent = playerError === null
    ? (armed ? 'Source armed' : 'Timeline ready')
    : `YouTube source error ${playerError}`;
  detailNode.textContent = `${videoId} · phone ${STATE_NAMES.get(state) ?? state} · target ${formatTime(target)}`;
  const actualState = playerError === null
    ? Number.isFinite(playerState)
      ? (STATE_NAMES.get(playerState) ?? playerState)
      : 'waiting'
    : `error ${playerError} · ${ERROR_NAMES.get(playerError) ?? 'player failure'}`;
  mirrorState.textContent = `${actualState}${armed ? ' · following' : ' · muted until enabled'}`;
  mirrorTimeline.textContent = `${formatTime(current)} / target ${formatTime(target)} · Δ ${Number.isFinite(deltaMs) ? `${Math.round(deltaMs)} ms` : '-- ms'}`;
  renderCalibration();
}

function applyTimeline() {
  const timeline = latestTimeline;
  if (robotSuperseded) {
    try {
      if (player?.getPlayerState() === 1) player.pauseVideo();
      player?.mute();
    } catch {}
    renderTimeline();
    return;
  }
  if (!playerReady || !player || !timeline?.connected || !timeline.videoId) {
    renderTimeline();
    return;
  }

  // Follow the holder's latest projected position, even while the stable
  // room clock is accumulating phase error. The 450 ms fence must bound
  // Robot versus the holder, not only Robot versus a free-running anchor.
  const target = Number(timeline.youtubeTime ?? timeline.serverTime);
  const desiredState = Number(timeline.state);
  if (!Number.isFinite(target)) return;

  try {
    if (loadedVideoId !== timeline.videoId) {
      playerError = null;
      playerRetry.reset();
      player.cueVideoById({ videoId: timeline.videoId, startSeconds: Math.max(0, target) });
      loadedVideoId = timeline.videoId;
      reportPlayerStatus();
      lastSeekAt = performance.now();
      robotDeltaSuppressedUntil = lastSeekAt + ROBOT_DELTA_SETTLE_MS;
      // Loading a preview while Source is unarmed is not an authoritative
      // playback discontinuity. Only the player actually feeding Relay may
      // invalidate timing calibration.
      if (armed) send({ type: 'source-seeked', reason: 'load' });
      renderTimeline();
      return;
    }

    // A player that failed answers no seek: each one only told the server of a
    // jump that never happened. Leave it alone until the song is loaded again.
    if (armed && playerRetry.failed) {
      const now = performance.now();
      if (desiredState === 1 && playerRetry.take(now)) {
        console.warn('[robot-player] HTML5 error; loading the song again', loadedVideoId);
        player.loadVideoById({ videoId: loadedVideoId, startSeconds: Math.max(0, target) });
        lastSeekAt = now;
        robotDeltaSuppressedUntil = now + ROBOT_DELTA_SETTLE_MS;
        send({ type: 'source-seeked', reason: 'load' });
      }
      renderTimeline();
      return;
    }

    // The room clock advances at the Song's playback rate. A follower stuck at
    // 1x while the room plays at 2x accumulates error at one second per second,
    // which no amount of seeking can fix: every correction is already stale by
    // the next tick. Rate is part of following the room, not a decoration.
    const desiredRate = Number(timeline.playbackRate);
    const currentRate = safePlaybackRate();
    if (
      armed
      && Number.isFinite(desiredRate)
      && desiredRate > 0
      && Number.isFinite(currentRate)
      && Math.abs(currentRate - desiredRate) > 0.001
      && typeof player.setPlaybackRate === 'function'
    ) {
      player.setPlaybackRate(desiredRate);
    }

    const current = safePlayerTime();
    const errorSeconds = Number.isFinite(current) ? current - target : Number.NaN;
    const now = performance.now();
    const playerState = safePlayerState();
    // Source owns convergence to the room media clock. Relay owns whether a
    // concrete seek may preserve an existing content mapping. Bootstrap can be
    // minutes away from the phone timeline, so requiring an already-confirmed
    // content anchor *before* seek would deadlock the very calibration that
    // creates that anchor.
    //
    // The floor between seeks is the settle window, not a shorter cadence: a
    // seek suppresses offset reporting for ROBOT_DELTA_SETTLE_MS, so seeking
    // again before it expires guarantees the server never sees the fresh delta
    // that would let it re-anchor. While the offset path is open, also require
    // that one actually arrived, so a persistent convergence error degrades
    // into slow corrections rather than an unbounded seek loop.
    const offsetPathOpen = ROBOT_MODE && armed && desiredState === 1 && playerState === 1;
    const shouldSeek = armed
      && Number.isFinite(errorSeconds)
      && Math.abs(errorSeconds) > 0.45
      && now >= robotDeltaSuppressedUntil
      && (offsetReportedSinceSeek || !offsetPathOpen);

    // A seek is a discontinuity, not a measurement. Do not publish the offset
    // from the same snapshot that triggers seekTo(), and do not publish the
    // IFrame's transient currentTime while it is buffering/settling afterwards.
    if (shouldSeek) {
      const seekTarget = Math.max(0, target);
      player.seekTo(seekTarget, true);
      lastSeekAt = now;
      robotDeltaSuppressedUntil = now + ROBOT_DELTA_SETTLE_MS;
      offsetReportedSinceSeek = false;
      send({
        type: 'source-seeked',
        // Only a seek taken while the room is actually playing can preserve a
        // live content mapping. Repositioning a paused player has no backing
        // audio to preserve and cannot publish the offset that would commit the
        // transition, so calling it a follower correction opens a quarantine
        // that can only ever expire into a degraded mapping.
        reason: desiredState === 1 ? 'follower-correction' : 'paused-reposition',
        fromMediaTime: current,
        toMediaTime: seekTarget,
      });
    } else if (
      offsetPathOpen
      && now >= robotDeltaSuppressedUntil
      && Number.isFinite(errorSeconds)
    ) {
      offsetReportedSinceSeek = true;
      send({ type: 'robot-player-offset', offsetMs: errorSeconds * 1000,
        timingDiagnostics: { playerSeconds: current, targetSeconds: target,
          youtubeSeconds: timeline.youtubeTime, timelineDifferenceMs: timeline.differenceMs,
          timelineAgeMs: timeline.ageMs, transportEstimateMs: timeline.transportEstimateMs },
        songObservation: { videoId: loadedVideoId, mediaSeconds: player.getCurrentTime(),
          playbackRate: player.getPlaybackRate(), state: player.getPlayerState(), observedAtUnixMs: Date.now() },
      });
    }

    if (!armed) {
      if (player.getPlayerState() === 1) player.pauseVideo();
      renderTimeline();
      return;
    }

    if (desiredState === 1) {
      if (player.getPlayerState() !== 1) player.playVideo();
    } else if (player.getPlayerState() === 1 || player.getPlayerState() === 3) {
      player.pauseVideo();
    }
  } catch (error) {
    console.warn('Could not apply source timeline', error);
  }

  renderTimeline();
}

function renderSourceStatus(message) {
  latestSourceStatus = message;
  const micState = message.micConnected ? 'Mic connected' : 'Mic disconnected';
  const timing = message.timingMode === 'acoustic-calibration'
    ? `calibrated ${signed(message.calibratedMicLagMs, ' ms')}`
    : `network ${signed(message.micNetworkCompensationMs, ' ms')}`;

  captureState.textContent = !message.connected
    ? `Capture not connected · ${ROBOT_MODE ? '等待 backing bridge（robot-source.sh）連上。' : 'click the Relay extension icon on this tab.'}`
    : message.backingStreaming === false
      ? `⚠ 擷取來源已連線，但沒有音訊送進來${ROBOT_MODE ? ' · 檢查 backing bridge 與 PipeWire 路由。' : ' · 這個分頁重整過的話，請再點一次 Relay 擴充功能圖示。'}`
      : `● Capture connected · ${message.sampleRate ?? '--'} Hz · ${micState} · buffer ${message.prebufferMs ?? '--'} ms · timing ${timing}`;
  renderMixHealth();

  if (Number.isFinite(Number(message.vocalFineTuneMs))) {
    vocalFineTune.value = String(Number(message.vocalFineTuneMs));
    applyFineTune();
  }
  renderCalibration();
}

function renderMixHealth() {
  if (!latestMixHealth?.active || !captureState.textContent.startsWith('●')) return;

  const notes = [];
  if (latestMixHealth.unheadered) {
    notes.push('⚠ 有 client 還在送沒有 header 的 PCM，請重新載入該頁 / 擴充功能');
  }
  if (latestMixHealth.micStarvedFrames > 0) {
    notes.push(`⚠ 人聲緩衝不足 ${latestMixHealth.micStarvedFrames} frames`);
  }
  if (latestMixHealth.micGapMs > 0) {
    notes.push(`⚠ 人聲缺口 ${latestMixHealth.micGapMs} ms`);
  }
  if (latestMixHealth.backingGapMs > 0) {
    notes.push(`⚠ 歌曲缺口 ${latestMixHealth.backingGapMs} ms`);
  }
  // Recent drops only: the lifetime total never falls, so it would keep the
  // warning up long after a slow listener recovered or left.
  if (latestMixHealth.monitorRecentDroppingListeners > 0) {
    notes.push(
      `⚠ ${latestMixHealth.monitorRecentDroppingListeners} 位 Listen 跟不上，`
      + `最近 10 秒共丟棄 ${latestMixHealth.monitorRecentDroppedFrames} frames`,
    );
  }
  notes.push(`headroom mic ${latestMixHealth.micHeadroomMs} ms / song ${latestMixHealth.backingHeadroomMs} ms`);
  captureState.textContent += ` · ${notes.join(' · ')}`;
}

function connect() {
  if (robotSuperseded) return;
  clearTimeout(reconnectTimer);
  const next = new WebSocket(wsUrl());
  socket = next;

  next.addEventListener('open', () => {
    if (socket !== next || robotSuperseded) {
      next.close();
      return;
    }
    if (INFRASTRUCTURE_KEY) {
      send({ type: 'infrastructure-authenticate', key: INFRASTRUCTURE_KEY });
    } else if (ROBOT_MODE) {
      timingStatus.textContent = 'Robot Source 缺少 RELAY_INFRA_KEY；不會取得來源控制權。';
    }
    send({ type: 'youtube-timeline-request' });
    send({ type: 'source-status-request' });
    send({ type: 'timing-calibration-status-request' });
    if (armed) applyBalance();
  });

  next.addEventListener('message', (event) => {
    if (socket !== next || robotSuperseded || typeof event.data !== 'string') return;

    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }

    if (message.type === 'infrastructure-authenticated') {
      if (ROBOT_MODE) {
        send({ type: 'robot-source-hello' });
        reportedPlayerStatusKey = null;
        reportPlayerStatus();
      }
      return;
    }

    if (message.type === 'infrastructure-auth-rejected') {
      timingStatus.textContent = message.message ?? 'Infrastructure authentication failed.';
      return;
    }

    if (message.type === 'robot-source-replaced') {
      if (ROBOT_MODE) {
        parkSupersededRobot();
        if (socket === next) socket = null;
        next.close();
        renderTimeline();
      }
      return;
    }

    if (message.type === 'youtube-timeline-status') {
      latestTimeline = message;
      // `serverTime` is already projected to the instant the server emitted
      // this snapshot. Re-applying the same snapshot on a local timer used to
      // make its age look like player drift, feeding a false +0..250 ms sawtooth
      // into boot calibration's delta. Apply only on fresh snapshots instead;
      // the server already emits them every 250 ms while telemetry is live.
      applyTimeline();
      return;
    }

    if (message.type === 'mix-settings') {
      if (Number.isFinite(Number(message.micGainDb))) {
        sourceMicGain.value = String(message.micGainDb);
      }
      if (Number.isFinite(Number(message.songLevel))) {
        sourceVolume.value = String(message.songLevel);
      }
      applyBalance();
      return;
    }

    if (message.type === 'source-status') {
      renderSourceStatus(message);
      return;
    }

    if (message.type === 'choir-probe-retired') {
      if (backingProbeOwner === 'choir' && activeBackingProbeRequestId === message.requestId) activeBackingProbeRequestId = null;
      if (scheduledBackingProbeId === message.requestId && probeAudioContext
        && probeAudioContext.currentTime < probeSoundUntil) closeProbeContext();
      return;
    }

    if (message.type === 'timing-calibration-status') {
      latestCalibration = message;
      if (
        activeBackingProbeRequestId !== null && backingProbeOwner === 'primary'
        && (message.probeActive !== true || message.probePhase !== 'backing-requested')
      ) {
        activeBackingProbeRequestId = null;
      }
      renderCalibration();
      return;
    }

    if (message.type === 'calibration-command-rejected') {
      timingStatus.textContent = message.reason === 'take-active'
        ? '錄音進行中；請先結束目前 Take，再重新校正。'
        : `Calibration unavailable · ${message.reason ?? 'unknown reason'}`;
      return;
    }

    if (message.type === 'play-calibration-probe') {
      if (ROBOT_MODE && !robotSuperseded && message.target === 'backing') {
        const requestId = Number(message.requestId);
        if (!Number.isSafeInteger(requestId) || requestId < 0) return;
        backingProbeOwner = message.owner === 'choir' ? 'choir' : 'primary';
        activeBackingProbeRequestId = requestId;
        void playBackingProbe(requestId, Number(message.leadMs) || 200);
      }
      return;
    }

    if (message.type === 'mix-health') {
      latestMixHealth = message;
      renderGainAdvice();
      if (latestSourceStatus) renderSourceStatus(latestSourceStatus);
      return;
    }

    if (message.type === 'error') {
      timingStatus.textContent = message.message ?? 'Relay error.';
    }
  });

  next.addEventListener('close', () => {
    if (socket !== next) return;
    activeBackingProbeRequestId = null;
    closeProbeContext();
    socket = null;
    latestTimeline = null;
    latestSourceStatus = null;
    renderTimeline();
    if (!robotSuperseded) reconnectTimer = setTimeout(connect, 1_000);
  });

  next.addEventListener('error', () => next.close());
}

armButton.addEventListener('click', () => {
  if (robotSuperseded) return;
  armed = true;
  armButton.disabled = true;
  try {
    player?.unMute();
  } catch {}
  applyBalance();
  applyTimeline();
});

window.onYouTubeIframeAPIReady = () => {
  // Idempotent because the retry timer may call this itself. Two players on
  // one page would both hold the sink and both answer probes.
  if (player) return;
  player = new window.YT.Player('source-player', {
    height: '360',
    width: '640',
    playerVars: {
      playsinline: 1,
      controls: 1,
      origin: location.origin,
    },
    events: {
      onReady: () => {
        playerReady = true;
        if (robotSuperseded) {
          try {
            player.mute();
            player.pauseVideo();
          } catch {}
        }
        renderTimeline();
        applyBalance();
        applyTimeline();
      },
      onStateChange: (event) => {
        if (Number(event.data) !== -1) playerError = null;
        playerRetry.noteState(Number(event.data), performance.now());
        reportPlayerStatus();
        renderTimeline();
      },
      onError: (event) => {
        playerError = Number(event.data);
        playerRetry.noteError(event.data, performance.now());
        reportPlayerStatus();
        renderTimeline();
      },
    },
  });
};

/**
 * The robot opens this page at boot and nobody is there to reload it.
 *
 * A script tag the browser could not fetch is never retried, so a Pi that
 * reaches Chromium before it reaches the network would otherwise leave `player`
 * null for the entire session. That failure is close to invisible from
 * outside: the WebSocket connects, the launcher's three processes are all
 * alive, and the robot registers as a source - there is simply never a player
 * behind it. So keep asking until there is one.
 */
const API_RETRY_MS = 20_000;
let apiScript = null;

function loadYouTubeApi() {
  // Once the API object exists the load succeeded; re-injecting would only
  // race the ready callback that creates the player.
  if (window.YT?.Player) return;
  apiScript?.remove();
  apiScript = document.createElement('script');
  apiScript.src = 'https://www.youtube.com/iframe_api';
  document.head.append(apiScript);
}

/**
 * One timer rather than an error listener as well. Retrying the moment a fetch
 * fails would hammer DNS for as long as the network is down, and the interval
 * already covers both failure modes: a script that never arrived, and one that
 * arrived without ever calling back.
 */
const apiRetryTimer = setInterval(() => {
  if (player) {
    clearInterval(apiRetryTimer);
    return;
  }
  // The API arrived but its ready callback did not. Re-injecting cannot help -
  // the global is already there - so build the player from here instead of
  // going on waiting for a call that has had its chance.
  if (window.YT?.Player) {
    window.onYouTubeIframeAPIReady();
    return;
  }
  loadYouTubeApi();
}, API_RETRY_MS);

loadYouTubeApi();

applyBalance();
applyFineTune();
renderTimeline();
connect();
