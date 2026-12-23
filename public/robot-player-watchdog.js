import { youtubeErrorMeansUnplayable } from '../shared/robot-player-errors.js';

const CHECK_INTERVAL_MS = 1_000;
const ERROR_GRACE_MS = 5_000;
const NOT_READY_GRACE_MS = 15_000;
const STALL_GRACE_MS = 12_000;
const RELOAD_WINDOW_MS = 5 * 60_000;
const MAX_RELOADS_PER_WINDOW = 3;
/** Long enough for the first player to finish introducing itself to YouTube. */
const FIRST_PAGE_MS = 5_000;
const FIRST_PAGE_KEY = 'relay.robot-player-watchdog.first-page-done';
const HISTORY_KEY = 'relay.robot-player-watchdog.reloads';

export function decideRobotPlayerRecovery({
  hasTimeline,
  phonePlaying,
  playerError,
  playerErrorCode = null,
  playerLoaded,
  errorAgeMs,
  notReadyAgeMs,
  stalledForMs,
}) {
  if (!hasTimeline) return null;
  // A video this player cannot play stays unplayable after a reload. Reloading
  // only took the Robot source offline three times before giving up silently;
  // the page reports the error to the server instead.
  if (playerError && youtubeErrorMeansUnplayable(playerErrorCode)) return null;
  if (playerError && errorAgeMs >= ERROR_GRACE_MS) return 'youtube-player-error';
  if (!playerLoaded && notReadyAgeMs >= NOT_READY_GRACE_MS) return 'youtube-player-not-ready';
  if (phonePlaying && playerLoaded && stalledForMs >= STALL_GRACE_MS) return 'youtube-player-stalled';
  return null;
}

/**
 * YouTube often refuses the first page of a new browser profile: its media stops
 * after 60 seconds with error 5. Measured on the Robot, 3 of 6 first pages were
 * accepted and every one after a reload was. The Robot starts with a new profile
 * each time, so it spends that first page before anyone sings.
 */
export function firstPageReloadDue({ done, playerAgeMs }) {
  return !done && playerAgeMs >= FIRST_PAGE_MS;
}

/** False when this browser cannot remember it, which must not become a reload loop. */
function markFirstPageDone(storage) {
  try {
    storage.setItem(FIRST_PAGE_KEY, '1');
    return storage.getItem(FIRST_PAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function trimReloadHistory(history, nowMs) {
  return history.filter((at) => Number.isFinite(at) && nowMs - at < RELOAD_WINDOW_MS);
}

export function reloadBudgetAvailable(history, nowMs) {
  return trimReloadHistory(history, nowMs).length < MAX_RELOADS_PER_WINDOW;
}

/** The YouTube error code the source page shows, or null. */
export function playerErrorCodeFromState(text) {
  const match = String(text).match(/^YouTube source error (\d+)/);
  return match ? Number(match[1]) : null;
}

export function playerLoadedFromMirrorState(text) {
  const state = String(text).trim().toLowerCase();
  return !/^(?:not loaded|waiting)(?:\s*·|$)/.test(state);
}

function parseClock(text) {
  const match = String(text).match(/^(\d+):(\d{2})\s*\/\s*target/);
  if (!match) return Number.NaN;
  return Number(match[1]) * 60 + Number(match[2]);
}

function readReloadHistory(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(HISTORY_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.map(Number) : [];
  } catch {
    return [];
  }
}

function installRobotPlayerWatchdog() {
  const robotMode = new URLSearchParams(location.search).get('robot') === '1';
  if (!robotMode) return;

  const stateNode = document.querySelector('#source-state');
  const detailNode = document.querySelector('#source-detail');
  const mirrorState = document.querySelector('#mirror-state');
  const mirrorTimeline = document.querySelector('#mirror-timeline');
  if (!stateNode || !detailNode || !mirrorState || !mirrorTimeline) return;

  let errorSince = null;
  let notReadySince = null;
  let lastProgressAt = performance.now();
  let lastPlayerTime = Number.NaN;
  let exhaustedReported = false;
  let playerSince = null;
  let firstPageDone = sessionStorage.getItem(FIRST_PAGE_KEY) === '1';

  const check = () => {
    const now = performance.now();
    // The API swaps the placeholder for its iframe when the player is made.
    if (!firstPageDone && document.querySelector('iframe#source-player')) playerSince ??= now;
    if (firstPageReloadDue({ done: firstPageDone, playerAgeMs: playerSince === null ? 0 : now - playerSince })) {
      firstPageDone = true;
      if (markFirstPageDone(sessionStorage)) {
        console.info('[robot-watchdog] first page of this browser; reloading once');
        location.reload();
        return;
      }
    }
    const stateText = stateNode.textContent ?? '';
    const detailText = detailNode.textContent ?? '';
    const mirrorText = mirrorState.textContent ?? '';
    const timelineText = mirrorTimeline.textContent ?? '';

    const hasTimeline = /^[\w-]{6,}\s+·\s+phone\s+/i.test(detailText);
    const phonePlaying = /·\s*phone\s+playing\s*·/i.test(`· ${detailText} ·`);
    const playerError = stateText.startsWith('YouTube source error');
    const playerLoaded = playerLoadedFromMirrorState(mirrorText);
    const playerTime = parseClock(timelineText);

    if (playerError) errorSince ??= now;
    else errorSince = null;

    if (hasTimeline && !playerLoaded) notReadySince ??= now;
    else notReadySince = null;

    if (!phonePlaying) {
      lastProgressAt = now;
      lastPlayerTime = playerTime;
    } else if (Number.isFinite(playerTime)) {
      if (!Number.isFinite(lastPlayerTime) || Math.abs(playerTime - lastPlayerTime) >= 1) {
        lastProgressAt = now;
        lastPlayerTime = playerTime;
      }
    }

    const reason = decideRobotPlayerRecovery({
      hasTimeline,
      phonePlaying,
      playerError,
      playerErrorCode: playerErrorCodeFromState(stateText),
      playerLoaded,
      errorAgeMs: errorSince === null ? 0 : now - errorSince,
      notReadyAgeMs: notReadySince === null ? 0 : now - notReadySince,
      stalledForMs: now - lastProgressAt,
    });
    if (!reason) return;

    const wallNow = Date.now();
    const history = trimReloadHistory(readReloadHistory(sessionStorage), wallNow);
    if (!reloadBudgetAvailable(history, wallNow)) {
      if (!exhaustedReported) {
        exhaustedReported = true;
        console.error(`[robot-watchdog] ${reason}; reload budget exhausted`, history);
      }
      return;
    }

    history.push(wallNow);
    sessionStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    console.warn(`[robot-watchdog] ${reason}; reloading source page (${history.length}/${MAX_RELOADS_PER_WINDOW})`);
    location.reload();
  };

  const timer = setInterval(check, CHECK_INTERVAL_MS);
  window.addEventListener('beforeunload', () => clearInterval(timer), { once: true });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installRobotPlayerWatchdog();
}
