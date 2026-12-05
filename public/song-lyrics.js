const toggle = document.getElementById('show-song-lyrics');
const panel = document.getElementById('song-lyrics');
const text = document.getElementById('song-lyrics-text');
const source = document.getElementById('song-lyrics-source');
const slot = panel.parentElement;
const heading = toggle.closest('.song-heading-row');
const songStage = heading.closest('.song-stage');
const key = new URLSearchParams(location.search).get('key');

let videoId = null;
let roomVideoId = null;
let request = null;
let retryTimer = null;
let lookupState = 'idle';
// The lookup gave up on errors that may pass (network, 409, 5xx), not on an answer.
let failedTransiently = false;
let httpStatus = null;
let open = false;
// When the Relay last answered that this song has no lyrics. It keeps that
// answer five minutes (src/song-lyrics.ts), then asks the lyrics service again.
const MISSING_KEPT_MS = 5 * 60_000;
let missingAtMs = 0;

// On a wide screen, lyrics that would be cramped in the room's column (fewer
// than six lines, e.g. while the playback holder sings under the YouTube
// player) move beside the room, from the song section's first
// line down to the Mic's sentence; the Mic's band, 16 px below it, keeps the
// full width under both. The slot stays in the column, so the column's space
// is still what is measured and the choice never flips back and forth.
// Without room beside it (a narrow window), the page's rule stands: two
// lines in the column, or no Lyrics at all.
const shell = slot.closest('.live-shell');
const sentence = document.querySelector('.performance-stage > .voice-copy');
const ROOMY_LINES = 6;
const SIDE_GAP = 12; // past the shell's 20 px padding: 32 px from the room
const SIDE_MARGIN = 24;
const SIDE_MIN_WIDTH = 240;
const SIDE_MAX_WIDTH = 440;

function sideBox(minHeight) {
  if (!shell || !sentence) return null;
  const room = shell.getBoundingClientRect();
  const width = Math.min(SIDE_MAX_WIDTH, document.documentElement.clientWidth - room.right - SIDE_GAP - SIDE_MARGIN);
  if (width < SIDE_MIN_WIDTH) return null;
  const said = sentence.getBoundingClientRect();
  if (said.height === 0) return null;
  // The song section's first line is the top of its content box: the heading
  // row has no box of its own while Change song is open (display: contents).
  const stage = songStage.getBoundingClientRect();
  const stageStyle = getComputedStyle(songStage);
  const top = stage.top + parseFloat(stageStyle.borderTopWidth) + parseFloat(stageStyle.paddingTop);
  const height = said.bottom - top;
  if (height < minHeight) return null;
  return { left: room.width + SIDE_GAP, top: top - room.top, width, height };
}

function placeSide(box) {
  const side = box !== null;
  if (side) {
    shell.style.position = 'relative';
    Object.assign(panel.style, {
      position: 'absolute', left: `${box.left}px`, top: `${box.top}px`,
      width: `${Math.round(box.width)}px`, height: `${Math.round(box.height)}px`,
    });
  } else if (slot.dataset.side === 'true') {
    shell.style.removeProperty('position');
    for (const name of ['position', 'left', 'top', 'width', 'height']) panel.style.removeProperty(name);
  }
  slot.dataset.side = String(side);
}

function updateScrollHint() {
  panel.dataset.moreAbove = String(panel.scrollTop > 1);
  panel.dataset.moreBelow = String(panel.scrollTop + panel.clientHeight < panel.scrollHeight - 1);
}

function render() {
  const style = getComputedStyle(panel);
  const minHeight = 2 * parseFloat(style.lineHeight)
    + parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd);
  const triggerSpace = toggle.hidden ? Math.max(0, 44 - heading.offsetHeight) : 0;
  const column = slot.clientHeight - triggerSpace;
  const roomy = ROOMY_LINES * parseFloat(style.lineHeight)
    + parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd);
  const side = lookupState === 'available' && column < roomy ? sideBox(minHeight) : null;
  placeSide(side);
  const fits = column >= minHeight || side !== null;
  toggle.hidden = lookupState !== 'available' || !fits;
  panel.hidden = toggle.hidden || !open;
  toggle.setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) updateScrollHint();

  const state = lookupState === 'available' && !fits ? 'no-space' : lookupState;
  const previous = window.relayLyricsDiagnostics;
  if (previous?.state === state && previous.videoId === videoId && previous.httpStatus === httpStatus) return;
  const detail = { state, videoId, httpStatus };
  window.relayLyricsDiagnostics = detail;
  window.dispatchEvent(new CustomEvent('relay:lyrics-diagnostics', { detail }));
}

async function load(song, retriesLeft = 2) {
  const controller = new AbortController();
  request = controller;
  const url = new URL('/api/song-lyrics', location.origin);
  url.searchParams.set('videoId', song);
  if (key) url.searchParams.set('key', key);
  const deadline = setTimeout(() => controller.abort(), 10_000);
  let retryDelay = 15_000;
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (controller !== request) return;
    httpStatus = response.status;
    if (response.status === 409 || response.status >= 500) {
      const retryAfter = response.headers.get('Retry-After');
      if (response.status === 409) retryDelay = 1_000;
      if (retryAfter && /^\d+$/.test(retryAfter)) {
        retryDelay = Math.max(1_000, Math.min(3_600_000, Number(retryAfter) * 1_000));
      }
      throw new Error('Lyrics temporarily unavailable');
    }
    if (!response.ok) {
      lookupState = 'failed';
      failedTransiently = false;
      render();
      return;
    }
    const result = await response.json();
    if (controller !== request || result.videoId !== videoId) return;
    if (result.lyrics?.text) {
      text.textContent = result.lyrics.text;
      source.textContent = result.lyrics.source ?? '';
      source.hidden = !source.textContent;
    }
    lookupState = result.lyrics?.text ? 'available' : 'missing';
    missingAtMs = Date.now();
    render();
  } catch {
    if (controller !== request) return;
    lookupState = retriesLeft > 0 ? 'retrying' : 'failed';
    failedTransiently = retriesLeft <= 0;
    render();
    if (retriesLeft > 0) {
      retryTimer = setTimeout(() => load(song, retriesLeft - 1), retryDelay);
    }
  } finally {
    clearTimeout(deadline);
  }
}

function selectSong() {
  const next = songStage.dataset.localFile !== 'on'
    && typeof roomVideoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(roomVideoId) ? roomVideoId : null;
  if (next === videoId) {
    // Room updates come often: only an expired answer of no lyrics is asked
    // again here, never a failing service.
    if (missingExpired()) retryAfterRecovery();
    return;
  }

  request?.abort();
  request = null;
  clearTimeout(retryTimer);
  videoId = next;
  failedTransiently = false;
  lookupState = next ? 'loading' : 'idle';
  httpStatus = null;
  open = false;
  panel.scrollTop = 0;
  text.textContent = '';
  source.textContent = '';
  render();
  if (videoId) void load(videoId);
}

// Retries are spent within a minute or so; a lookup that gave up on a
// passing error asks again when the phone is back online or the page is
// looked at again. So does an answer of no lyrics, once the Relay no longer keeps
// it (then also when the room says the same song again): lyrics added since
// are found.
function missingExpired() {
  return lookupState === 'missing' && Date.now() - missingAtMs > MISSING_KEPT_MS;
}

function retryAfterRecovery() {
  if (!videoId) return;
  if (!(lookupState === 'failed' && failedTransiently) && !missingExpired()) return;
  if (document.visibilityState === 'hidden') return;
  failedTransiently = false;
  lookupState = 'loading';
  render();
  void load(videoId);
}
window.addEventListener('online', retryAfterRecovery);
document.addEventListener('visibilitychange', retryAfterRecovery);

window.addEventListener('relay:playback-view', ({ detail }) => {
  roomVideoId = detail?.room?.videoId ?? null;
  selectSong();
});
new MutationObserver(selectSong).observe(songStage, { attributeFilter: ['data-local-file'] });
new ResizeObserver(render).observe(slot);
// The side box follows the room's size, the window, and the Mic's sentence,
// which moves when the Mic's state changes the stage's padding.
{
  const follow = new ResizeObserver(render);
  for (const node of [shell, sentence, songStage, heading]) if (node) follow.observe(node);
  window.addEventListener('resize', render);
  new MutationObserver(render).observe(document.body, { attributeFilter: ['data-self-mic', 'data-room-mic', 'data-choir-guest'] });
}

toggle.addEventListener('click', () => {
  open = !open;
  render();
});
panel.addEventListener('scroll', updateScrollHint, { passive: true });
