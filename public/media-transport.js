import { WAVE_LINE, shapeLevels, wavePath } from './audio-shape.js';
import { formatTime } from './time-format.js';

// The one way this phone plays a sound on Live: the local file
// (local-file-ui.js) and a recording under review (take-history.js). Play is
// a glyph; the line is the sound's waveform when its shape is known, a plain
// line until then, lit up to the position; the time runs under its two ends.
// The caller owns the engine and says what it is doing through render().

const t = (key) => window.relayI18n?.t(key) ?? key;
/** One bar per this many CSS px of line. */
const BAR_PITCH_PX = 4;
/** Arrow keys on the line move this far. */
const KEY_STEP_S = 5;

export function mountMediaTransport(root, { onToggle, onSeek }) {
  const play = root.querySelector('.media-transport-play');
  const track = root.querySelector('.media-transport-track');
  const seek = root.querySelector('.media-transport-seek');
  const paths = [...root.querySelectorAll('.media-transport-wave path')];
  const played = root.querySelector('.media-transport-wave-played');
  const elapsed = root.querySelector('.media-transport-elapsed');
  const remaining = root.querySelector('.media-transport-remaining');

  let state = { playing: false, position: 0, duration: null, playable: true };
  let levels = null;
  let drawn = null;
  let seeking = false;

  function draw() {
    const width = track.clientWidth;
    const bars = levels && width > 0 ? Math.max(16, Math.floor(width / BAR_PITCH_PX)) : 0;
    const key = bars > 0 ? `${bars}` : 'line';
    if (drawn === key) return;
    drawn = key;
    const d = bars > 0 ? wavePath(levels, bars) : WAVE_LINE;
    for (const path of paths) path.setAttribute('d', d);
    root.dataset.wave = bars > 0 ? 'on' : 'off';
  }

  function render(next = {}) {
    state = { ...state, ...next };
    const duration = Number.isFinite(state.duration) && state.duration > 0 ? state.duration : null;
    const position = Math.max(0, seeking ? Number(seek.value) : Number(state.position) || 0);

    play.dataset.playing = String(state.playing === true);
    const label = t(state.playing ? 'localFile.pause' : 'localFile.play');
    if (play.getAttribute('aria-label') !== label) play.setAttribute('aria-label', label);
    play.disabled = !state.playing && state.playable === false;

    seek.max = String(duration ?? 0);
    seek.disabled = duration === null;
    if (!seeking) seek.value = String(position);
    seek.setAttribute('aria-label', t('localFile.position'));
    const fraction = duration ? Math.min(1, position / duration) : 0;
    played.style.clipPath = `inset(0 ${(100 - fraction * 100).toFixed(2)}% 0 0)`;

    const now = formatTime(position);
    const left = duration ? `−${formatTime(Math.max(0, duration - position))}` : '--:--';
    if (elapsed.textContent !== now) elapsed.textContent = now;
    if (remaining.textContent !== left) remaining.textContent = left;
    seek.setAttribute('aria-valuetext', `${now} / ${formatTime(duration)}`);
    draw();
  }

  function seekTo(seconds) {
    const duration = Number(seek.max) || 0;
    onSeek(Math.min(Math.max(0, seconds), duration));
  }

  play.addEventListener('click', () => onToggle());
  seek.addEventListener('input', () => {
    seeking = true;
    render();
  });
  seek.addEventListener('change', () => {
    seeking = false;
    seekTo(Number(seek.value));
    render();
  });
  // The line's own step is a fine one; a key moves 5 s.
  seek.addEventListener('keydown', (event) => {
    const delta = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    seekTo((Number(state.position) || 0) + delta * KEY_STEP_S);
  });
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => draw()).observe(track);
  }

  return {
    render,
    /** The sound's loudness per slice in dBFS (audio-shape.js), or null for the plain line. */
    setShape(rmsDb) {
      levels = Array.isArray(rmsDb) && rmsDb.length > 0 ? shapeLevels(rmsDb) : null;
      drawn = null;
      draw();
    },
    get seeking() { return seeking; },
  };
}
