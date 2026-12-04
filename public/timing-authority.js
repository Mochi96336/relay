import { openRelaySocket } from './relay-socket.js';

const RECONNECT_MS = 1_000;
const REFRESH_MS = 250;
// Six missed polls tolerates short response jitter without treating an OPEN
// transport as indefinitely authoritative.
const FRESHNESS_TTL_MS = REFRESH_MS * 6;
// A socket whose handshake has not completed by then is abandoned for a new one.
const OPEN_DEADLINE_MS = 5_000;
// An OPEN socket that has answered nothing for this long - never since it
// opened, or not since its last answer - is replaced. Twice the freshness TTL,
// so the value is already withdrawn and a short delay never churns the socket.
const STALLED_AFTER_MS = FRESHNESS_TTL_MS * 2;
// acceptSourceStatus reads only source status, and polls for it; Relay
// broadcasts this socket nothing else.
const TIMING_AUTHORITY_BROADCAST_TYPES = ['source-status'];

let socket = null;
let reconnectTimer = null;
let refreshTimer = null;
let freshnessDeadlineTimer = null;
let lastObservedAt = null;
// The current socket's deadline: handshake, then first answer, then each next.
let socketDeadlineTimer = null;
// The value is read only beside Realign, in the room menu: polling four times
// a second for a closed menu cost every listener about 3 KiB/s. Without the
// menu (no room page) the value is always wanted.
const roomMenu = typeof document === 'undefined' ? null : document.querySelector?.('#room-more') ?? null;
const valueShown = () => !roomMenu || roomMenu.open === true;

function currentState() {
  const state = window.relayTimingAuthority;
  if (state && typeof state === 'object') return state;
  return { authorityFresh: false, valueMs: null };
}

/**
 * Why a fresh authority has no value to show: `mix-idle` while no Mic and song
 * are being mixed, `robot-position` while a boot measurement waits for the
 * Robot's player position. Null whenever there is a value, or no authority.
 */
function publish(authorityFresh, valueMs = null, pendingReason = null) {
  const hasValue = authorityFresh === true && typeof valueMs === 'number' && Number.isFinite(valueMs);
  const state = {
    authorityFresh: authorityFresh === true,
    valueMs: hasValue ? valueMs : null,
    pendingReason: authorityFresh === true && !hasValue ? pendingReason : null,
  };
  const previous = currentState();
  window.relayTimingAuthority = state;
  if (
    previous.authorityFresh === state.authorityFresh
    && previous.valueMs === state.valueMs
    && (previous.pendingReason ?? null) === state.pendingReason
  ) return;
  window.dispatchEvent(new CustomEvent('relay-timing-authority', { detail: state }));
}

function stopRefresh() {
  if (refreshTimer !== null) clearInterval(refreshTimer);
  refreshTimer = null;
}

function stopFreshnessDeadline() {
  if (freshnessDeadlineTimer !== null) clearTimeout(freshnessDeadlineTimer);
  freshnessDeadlineTimer = null;
}

function expireTimingAuthority() {
  lastObservedAt = null;
  stopFreshnessDeadline();
  publish(false, null);
}

function observeSourceStatus() {
  lastObservedAt = Date.now();
  stopFreshnessDeadline();
  freshnessDeadlineTimer = setTimeout(() => {
    freshnessDeadlineTimer = null;
    if (lastObservedAt === null) return;
    expireTimingAuthority();
  }, FRESHNESS_TTL_MS);
}

function requestSourceStatus() {
  if (socket?.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: 'source-status-request' }));
}

function startRefresh() {
  if (refreshTimer !== null) return;
  refreshTimer = setInterval(requestSourceStatus, REFRESH_MS);
}

/** Polls while the value is shown; a stalled answer counts only then. */
function followShown() {
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (valueShown()) {
    if (refreshTimer !== null) return;
    armSocketDeadline(socket, STALLED_AFTER_MS);
    requestSourceStatus();
    startRefresh();
  } else {
    // The last value expires on its own freshness deadline.
    stopRefresh();
    stopSocketDeadline();
  }
}

function stopSocketDeadline() {
  if (socketDeadlineTimer !== null) clearTimeout(socketDeadlineTimer);
  socketDeadlineTimer = null;
}

function armSocketDeadline(target, ms) {
  stopSocketDeadline();
  socketDeadlineTimer = setTimeout(() => {
    socketDeadlineTimer = null;
    retireSocket(target);
  }, ms);
}

/**
 * Gives up on `target` if it is still the current socket: it stops speaking
 * for the value at once, and its own late answers or close event are ignored
 * (each handler checks it is still the current socket), so only the next
 * connection can publish or poll.
 */
function retireSocket(target) {
  if (socket !== target) return;
  socket = null;
  stopSocketDeadline();
  stopRefresh();
  expireTimingAuthority();
  try { target.close(); } catch {}
  scheduleReconnect();
}

function scheduleReconnect() {
  if (reconnectTimer !== null) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, RECONNECT_MS);
}

function waitingForRobotPlayerDelta(message) {
  return message?.robotRoute === true
    && message?.activeCalibrationKind === 'boot-probe'
    && message?.timingMode === 'network-estimate'
    && message?.robotDeltaFresh !== true;
}

function acceptSourceStatus(message) {
  if (message?.type !== 'source-status') return;
  observeSourceStatus();
  // The value beside Realign is the alignment calibration asked for. The
  // frontier correction holds the read head behind audio that has not arrived
  // (capture slip, a late anchor); added in, it showed -2800 ms beside Realign
  // on 2026-10-09 while the calibration was +15 ms and, for capture slip, the
  // voice was not late at all.
  const correction = Number.isFinite(message.micFrontierCorrectionMs) ? message.micFrontierCorrectionMs : 0;
  const applied = typeof message.appliedMicAdvanceMs === 'number'
    ? message.appliedMicAdvanceMs + correction
    : message.appliedMicAdvanceMs;
  // A completed Robot path probe without a fresh player delta is not a 0 ms
  // user alignment. The mixer temporarily falls back to its network estimate
  // until advance = Lmic - Lbacking + playerDelta can be completed. Do not
  // publish that fallback as though it were the calibrated user-facing value.
  const waitingForRobot = waitingForRobotPlayerDelta(message);
  const valueMs = message.active === true
    && !waitingForRobot
    && typeof applied === 'number'
    && Number.isFinite(applied)
    ? applied
    : null;
  publish(true, valueMs, message.active !== true ? 'mix-idle' : waitingForRobot ? 'robot-position' : null);
}

function connect() {
  if (typeof WebSocket !== 'function' || typeof location === 'undefined') return;
  if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;

  stopRefresh();
  expireTimingAuthority();

  const next = openRelaySocket();
  socket = next;
  armSocketDeadline(next, OPEN_DEADLINE_MS);

  next.addEventListener('open', () => {
    if (socket !== next) return;
    stopSocketDeadline();
    // Keep observing across idle -> active transitions. An inactive mix means
    // there is no applied value to paint yet; it must not stop the authority
    // adapter or the first later calibration can remain invisible forever.
    next.send(JSON.stringify({ type: 'broadcast-subscribe', types: TIMING_AUTHORITY_BROADCAST_TYPES }));
    followShown();
  });

  next.addEventListener('message', (event) => {
    if (socket !== next || typeof event.data !== 'string') return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message?.type === 'source-status' && refreshTimer !== null) armSocketDeadline(next, STALLED_AFTER_MS);
    acceptSourceStatus(message);
  });

  next.addEventListener('close', () => {
    if (socket !== next) return;
    socket = null;
    stopSocketDeadline();
    stopRefresh();
    expireTimingAuthority();
    scheduleReconnect();
  });

  next.addEventListener('error', () => {
    try { next.close(); } catch {}
  });
}

if (!window.relayTimingAuthority) {
  window.relayTimingAuthority = { authorityFresh: false, valueMs: null };
}
roomMenu?.addEventListener?.('toggle', followShown);
connect();
