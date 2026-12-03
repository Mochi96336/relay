import { RULES, clear, draw, inspect } from './lab-check.js';

const data = JSON.parse(document.getElementById('lab-data').textContent);
const zh = data.locale === 'zh-Hant';
const T = zh
  ? {
      prev: '上一個', next: '下一個', width: '寬度', content: '內容', fit: '裝置', desktop: '桌面',
      default: '一般', long: '長名稱', crowd: '很多人', check: '檢查', gray: '灰階', blur: '模糊',
      all: '全部', one: '單一', live: '正式版', take: '錄音', takeMic: '拿起', release: '放下', interrupt: '中斷', handoff: '換人', gaps: '斷斷續續', delayed: '網路延遲', interruptedDelayed: '中斷（網路）', liveStalled: 'Mic 開著但中斷', micReconnecting: 'Mic 重連', stale: '狀態延遲', soundOff: '房間聲音關', roomCut: '房間收不到', songStart: '歌開始', quiet: '安靜（歌還沒開始）', findings: '檢查結果', none: '沒有發現', loading: '載入中…', open: '單獨開啟',
      rules: {
        touch: '觸控小於 44 px', capsule: '膠囊形按鍵', box: '卡片以外的盒子', accent: '強調色',
        overflow: '超出畫面', contrast: '對比不足', truncated: '文字被截斷',
      },
    }
  : {
      prev: 'Previous', next: 'Next', width: 'Width', content: 'Content', fit: 'Device', desktop: 'Desktop',
      default: 'Default', long: 'Long names', crowd: 'Crowd', check: 'Check', gray: 'Grayscale', blur: 'Blur',
      all: 'All', one: 'One', live: 'Live', take: 'Take', takeMic: 'Pick up', release: 'Put down', interrupt: 'Interrupt', handoff: 'Hand over', gaps: 'Gaps', delayed: 'Delayed', interruptedDelayed: 'Stopped (network)', liveStalled: 'Live but stopped', micReconnecting: 'Mic reconnecting', stale: 'Status late', soundOff: 'Room sound off', roomCut: 'Room not receiving', songStart: 'Song starts', quiet: 'quiet (no song yet)', findings: 'Findings', none: 'Nothing found', loading: 'Loading…', open: 'Open',
      rules: {
        touch: 'Touch under 44 px', capsule: 'Capsule control', box: 'Box besides the card', accent: 'Accent',
        overflow: 'Off screen', contrast: 'Low contrast', truncated: 'Text cut off',
      },
    };

const WIDTHS = { fit: null, 360: 780, 390: 844, 430: 932, 1280: 800 };
const CONTENTS = ['default', 'long', 'crowd'];
const states = data.states.map(({ state }) => state);
const params = new URLSearchParams(location.search);
const flag = (name) => params.get(name) === '1';
const settings = {
  state: states.includes(params.get('state')) ? params.get('state') : states[0],
  width: params.get('w') in WIDTHS ? params.get('w') : (innerWidth < 600 ? 'fit' : '390'),
  content: CONTENTS.includes(params.get('content')) ? params.get('content') : 'default',
  view: params.get('view') === 'all' ? 'all' : 'one',
  check: flag('check'),
  gray: flag('gray'),
  blur: flag('blur'),
  // A draft's stylesheets against the live ones; on a phone one is shown at a time.
  variant: (data.variants ?? []).includes(params.get('variant')) ? params.get('variant') : '',
  shown: params.get('shown') === 'live' ? 'live' : 'variant',
};
const shownRules = new Set(RULES.map(({ id }) => id).filter((id) => id !== 'contrast' && id !== 'truncated'));

const $ = (selector) => document.querySelector(selector);
const stateSelect = $('#lab-state');
const widthSelect = $('#lab-width');
const contentSelect = $('#lab-content');
const stage = $('#lab-stage');
const results = $('#lab-results');
const variantSelect = $('#lab-variant');
const flipButton = $('#lab-flip');
const sideBySide = () => matchMedia('(min-width: 900px)').matches;

function frameSrc(state, variant = '') {
  const query = new URLSearchParams({ state });
  if (variant) query.set('variant', variant);
  if (settings.content !== 'default') query.set('content', settings.content);
  if (!zh) query.set('lang', 'en');
  if (data.key) query.set('key', data.key);
  return `/design-lab/frame?${query}`;
}

function syncUrl() {
  const query = new URLSearchParams();
  if (!zh) query.set('lang', 'en');
  if (data.key) query.set('key', data.key);
  if (settings.view === 'all') query.set('view', 'all');
  else query.set('state', settings.state);
  query.set('w', settings.width);
  if (settings.content !== 'default') query.set('content', settings.content);
  if (settings.variant) query.set('variant', settings.variant);
  if (settings.variant && settings.shown === 'live') query.set('shown', 'live');
  for (const name of ['check', 'gray', 'blur']) if (settings[name]) query.set(name, '1');
  history.replaceState(null, '', `/design-lab?${query}`);
  for (const link of document.querySelectorAll('[data-lab-lang]')) {
    const next = new URLSearchParams(query);
    if (link.dataset.labLang === 'en') next.set('lang', 'en'); else next.delete('lang');
    link.href = `/design-lab?${next}`;
  }
}

function frameSize(width, columns = 1) {
  // On a wide screen the results take a 320 px column beside the frame.
  const main = document.querySelector('.lab-main');
  const wide = settings.view === 'one' && sideBySide();
  const available = (main.clientWidth - 32 - (wide ? 320 + 24 : 0) - (columns - 1) * 16) / columns;
  if (width === 'fit' && columns === 1) {
    // Edge to edge (the frame bleeds over the page gutter), one screen tall below the bar.
    const bar = document.querySelector('.lab-bar').getBoundingClientRect().height;
    return { width: available + 32, height: Math.max(560, innerHeight - bar), scale: 1 };
  }
  const w = width === 'fit' ? 390 : Number(width);
  return { width: w, height: WIDTHS[width], scale: Math.min(1, available / w) };
}

// The gallery loads its frames one after another. Each frame fetches about a
// hundred uncached files; a dozen frames at once through the tunnel dropped
// some of them, leaving frames half styled with their state never applied.
const FRAME_READY_LIMIT_MS = 10_000;
const frameQueue = [];
let frameLoading = null;

function queueFrame(frame, src) {
  frameQueue.push({ frame, src });
  pumpFrames();
}

function forgetFrame(frame) {
  const queued = frameQueue.findIndex((entry) => entry.frame === frame);
  if (queued >= 0) frameQueue.splice(queued, 1);
  if (frameLoading === frame) {
    frameLoading = null;
    queueMicrotask(pumpFrames);
  }
}

function pumpFrames() {
  if (frameLoading) return;
  const next = frameQueue.shift();
  if (!next) return;
  if (!next.frame.isConnected) { pumpFrames(); return; }
  const { frame: loading, src } = next;
  frameLoading = loading;
  const started = performance.now();
  const ready = () => { try { return Boolean(loading.contentWindow?.__relayVisualReady); } catch { return false; } };
  const settle = () => {
    if (frameLoading !== loading) return;
    if (ready() || !loading.isConnected || performance.now() - started > FRAME_READY_LIMIT_MS) {
      frameLoading = null;
      pumpFrames();
      return;
    }
    setTimeout(settle, 100);
  };
  loading.src = src;
  setTimeout(settle, 100);
}

function mountFrame(container, state, width, variant = '', columns = 1) {
  const size = frameSize(width, columns);
  container.dataset.width = columns > 1 && width === 'fit' ? '390' : width;
  container.style.width = `${size.width * size.scale}px`;
  container.style.height = `${size.height * size.scale}px`;
  let frame = container.querySelector('iframe');
  const src = frameSrc(state, variant);
  if (!frame || frame.dataset.src !== src) {
    if (frame) forgetFrame(frame);
    frame?.remove();
    frame = document.createElement('iframe');
    frame.dataset.src = src;
    frame.title = data.states.find((entry) => entry.state === state)?.label ?? state;
    container.append(frame);
    if (settings.view === 'all') queueFrame(frame, src);
    else frame.src = src;
  }
  frame.style.width = `${size.width}px`;
  frame.style.height = `${size.height}px`;
  frame.style.transform = size.scale === 1 ? '' : `scale(${size.scale})`;
  frame.style.filter = [settings.gray ? 'grayscale(1)' : '', settings.blur ? 'blur(4px)' : ''].filter(Boolean).join(' ');
  return frame;
}

// Single view ---------------------------------------------------------------

let frame = null;
let findings = [];
let activeFinding = null;
let checkTimer = 0;
let listSignature = '';

function frameWindow() {
  try { return frame?.contentWindow?.__relayVisualReady ? frame.contentWindow : null; } catch { return null; }
}

function runCheck() {
  const win = frameWindow();
  if (!win) return;
  if (!settings.check) {
    clear(win);
    findings = [];
    renderResults();
    return;
  }
  findings = inspect(win).map((finding) => ({ ...finding, active: activeFinding?.el === finding.el && activeFinding?.rule === finding.rule }));
  draw(win, findings, shownRules);
  renderResults();
}

let scheduled = false;
function scheduleCheck() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; runCheck(); });
}

function renderResults() {
  results.hidden = !settings.check || settings.view === 'all';
  if (results.hidden) { listSignature = ''; return; }
  const signature = JSON.stringify([...shownRules, findings.map((f) => [f.rule, f.label, f.detail, f.active])]);
  if (signature === listSignature) return;
  listSignature = signature;
  const groups = RULES.map((rule) => ({ rule, items: findings.filter((f) => f.rule === rule.id) }));
  const heading = document.createElement('h2');
  heading.textContent = frameWindow() ? T.findings : T.loading;
  const body = [heading];
  for (const { rule, items } of groups) {
    const section = document.createElement('section');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'lab-rule';
    toggle.setAttribute('aria-pressed', String(shownRules.has(rule.id)));
    toggle.style.setProperty('--rule', rule.color);
    toggle.innerHTML = '<i aria-hidden="true"></i>';
    toggle.append(`${T.rules[rule.id]} `, Object.assign(document.createElement('small'), { textContent: `${rule.ref} · ${items.length}` }));
    toggle.addEventListener('click', () => {
      if (shownRules.has(rule.id)) shownRules.delete(rule.id); else shownRules.add(rule.id);
      runCheck();
    });
    section.append(toggle);
    if (shownRules.has(rule.id) && items.length) {
      const list = document.createElement('ul');
      for (const finding of items) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'lab-finding';
        if (finding.active) button.setAttribute('aria-current', 'true');
        button.append(finding.label, ' ', Object.assign(document.createElement('small'), { textContent: finding.detail }));
        button.addEventListener('click', () => {
          activeFinding = finding.active ? null : finding;
          if (activeFinding) finding.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          runCheck();
        });
        item.append(button);
        list.append(item);
      }
      section.append(list);
    }
    body.push(section);
  }
  results.replaceChildren(...body);
}

function step(delta) {
  const index = states.indexOf(settings.state);
  settings.state = states[(index + delta + states.length) % states.length];
  render();
}

const watched = new WeakSet();
function watchFrame(target) {
  activeFinding = null;
  const started = Date.now();
  const wait = () => {
    if (frame !== target) return;
    const win = frameWindow();
    if (win && watched.has(win)) { runCheck(); return; }
    if (win) watched.add(win);
    if (!win) {
      if (Date.now() - started < 15_000) setTimeout(wait, 100);
      return;
    }
    // Settle: the driver's last events land just after it reports ready.
    setTimeout(runCheck, 300);
    win.document.addEventListener('scroll', scheduleCheck, { capture: true, passive: true });
    win.addEventListener('resize', scheduleCheck);
    // Swipe between states, except on a slider.
    let start = null;
    win.document.addEventListener('touchstart', (event) => {
      const touch = event.touches[0];
      start = event.touches.length === 1 && !event.target.closest?.('input, [role="slider"]') ? { x: touch.clientX, y: touch.clientY } : null;
    }, { passive: true });
    win.document.addEventListener('touchend', (event) => {
      if (!start) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      start = null;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) step(dx < 0 ? 1 : -1);
    }, { passive: true });
  };
  wait();
}

// Render ----------------------------------------------------------------------

function render() {
  syncUrl();
  stateSelect.value = settings.state;
  widthSelect.value = settings.width;
  contentSelect.value = settings.content;
  for (const button of document.querySelectorAll('[data-lab-toggle]')) {
    button.setAttribute('aria-pressed', String(settings[button.dataset.labToggle]));
  }
  $('#lab-view').textContent = settings.view === 'all' ? T.one : T.all;
  document.body.dataset.labView = settings.view;
  stateSelect.disabled = settings.view === 'all';
  for (const id of ['#lab-prev', '#lab-next']) $(id).disabled = settings.view === 'all';
  $('#lab-open').href = frameSrc(settings.state, settings.variant && settings.shown !== 'live' ? settings.variant : '');
  if (variantSelect) variantSelect.value = settings.variant;
  if (flipButton) {
    flipButton.hidden = !settings.variant || settings.view === 'all' || sideBySide();
    flipButton.textContent = `${settings.shown === 'live' ? T.live : settings.variant} ⇄`;
  }

  if (settings.view === 'all') {
    frame = null;
    if (!stage.querySelector('.lab-grid')) {
      const grid = document.createElement('div');
      grid.className = 'lab-grid';
      for (const { state, label } of data.states) {
        const tile = document.createElement('section');
        const title = document.createElement('button');
        title.type = 'button';
        title.className = 'lab-tile-title';
        title.append(label, ' ', Object.assign(document.createElement('code'), { textContent: state }));
        title.addEventListener('click', () => { settings.state = state; settings.view = 'one'; render(); });
        const box = document.createElement('div');
        box.className = 'lab-frame';
        box.dataset.state = state;
        tile.append(title, box);
        grid.append(tile);
      }
      stage.replaceChildren(grid);
    }
    for (const box of stage.querySelectorAll('.lab-frame')) mountFrame(box, box.dataset.state, settings.width === 'fit' ? '390' : settings.width, settings.variant);
  } else {
    const pair = Boolean(settings.variant);
    const side = pair && sideBySide();
    const wanted = pair ? ['', settings.variant] : [''];
    let single = stage.querySelector(':scope > .lab-single');
    if (!single || single.dataset.variants !== wanted.join('|')) {
      single = document.createElement('div');
      single.className = 'lab-single';
      single.dataset.variants = wanted.join('|');
      for (const variant of wanted) {
        const pane = document.createElement('figure');
        pane.className = 'lab-pane';
        if (pair) pane.append(Object.assign(document.createElement('figcaption'), { textContent: variant || T.live }));
        const box = document.createElement('div');
        box.className = 'lab-frame';
        pane.append(box);
        single.append(pane);
      }
      stage.replaceChildren(single);
    }
    single.dataset.side = String(side);
    const panes = [...single.querySelectorAll('.lab-pane')];
    const focus = !pair || (!side && settings.shown === 'live') ? 0 : 1;
    const mounted = panes.map((pane, index) => {
      pane.hidden = pair && !side && index !== focus;
      return mountFrame(pane.querySelector('.lab-frame'), settings.state, settings.width, wanted[index], side ? 2 : 1);
    });
    // Only the pane in focus carries the check overlay.
    for (const [index, other] of mounted.entries()) {
      if (index === focus) continue;
      try { if (other.contentWindow?.__relayVisualReady) clear(other.contentWindow); } catch {}
    }
    const next = mounted[focus];
    if (next !== frame) {
      frame = next;
      findings = [];
      listSignature = '';
      watchFrame(frame);
    } else {
      runCheck();
    }
  }
  renderReplayBar();
  renderResults();
}

stateSelect.addEventListener('change', () => { settings.state = stateSelect.value; render(); });
widthSelect.addEventListener('change', () => { settings.width = widthSelect.value; render(); });
contentSelect.addEventListener('change', () => { settings.content = contentSelect.value; render(); });
variantSelect?.addEventListener('change', () => { settings.variant = variantSelect.value; settings.shown = 'variant'; render(); });
flipButton?.addEventListener('click', () => { settings.shown = settings.shown === 'live' ? 'variant' : 'live'; render(); });
$('#lab-prev').addEventListener('click', () => step(-1));
$('#lab-next').addEventListener('click', () => step(1));
$('#lab-view').addEventListener('click', () => { settings.view = settings.view === 'all' ? 'one' : 'all'; render(); });
for (const button of document.querySelectorAll('[data-lab-toggle]')) {
  button.addEventListener('click', () => {
    const name = button.dataset.labToggle;
    settings[name] = !settings[name];
    render();
  });
}
document.addEventListener('keydown', (event) => {
  if (settings.view !== 'one' || event.target.closest('select, input')) return;
  if (event.key === 'ArrowLeft') step(-1);
  if (event.key === 'ArrowRight') step(1);
});
let resizeTimer = 0;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150); });
// Recheck while open: states settle (lyrics load, waveform rows) after ready.
checkTimer = setInterval(() => { if (settings.check && settings.view === 'one') runCheck(); }, 2000);

// Replay -----------------------------------------------------------------------
// Real takes' room telemetry, measured offline by Relay's own analysis worker,
// fed to every frame on the stage at the page's own 80 ms cadence, so the live
// page and a draft are driven by the same samples at the same moment.

const replay = { take: (data.telemetry ?? [])[0] ?? null, samples: null, loading: null, index: 0, phase: 'live', timer: null, roomCut: false, soundOff: false, quietUntil: null };
// A quiet room before the song: a phone's own noise, no pitch.
const QUIET_MS = 3000;
const quietSample = () => ({ rmsDbfs: -62 + Math.random() * 2, spectrumBands: [0, 0, 0, 0, 0], f0Hz: null, pitchConfidence: 0 });
const REPLAY_STATES = new Set(['replay', 'replay-singer']);
// Phases in which the Mic is up and the take's samples play.
const VOICE_PHASES = new Set(['live', 'dropping', 'delayed', 'live-stalled']);
let replayBar = null;

async function loadTake(name) {
  replay.take = name;
  replay.samples = null;
  if (!name) return;
  const query = data.key ? `?key=${encodeURIComponent(data.key)}` : '';
  const loading = fetch(`/design-lab/telemetry/${name}${query}`).then((response) => response.json());
  replay.loading = loading;
  const samples = await loading;
  if (replay.loading !== loading) return;
  replay.samples = samples;
  // Start past the intro, where the singing is.
  replay.index = Math.min(250, samples.length - 1);
  renderReplayBar();
}

function replayWindows() {
  return [...stage.querySelectorAll('iframe')].map((frame) => {
    try { return frame.contentWindow?.__labReplay ? frame.contentWindow : null; } catch { return null; }
  }).filter(Boolean);
}

function setPhase(name) {
  clearTimeout(replay.timer);
  replay.phase = name;
  for (const win of replayWindows()) win.__labReplay.phase(name);
  renderReplayBar();
}

setInterval(() => {
  const windows = replayWindows();
  if (!windows.length) return;
  // A frame that loaded after the last phase change catches up.
  for (const win of windows) {
    if (win.document.body.dataset.replayPhase !== replay.phase && replay.phase !== 'handoff') win.__labReplay.phase(replay.phase);
    win.__labReplay.roomCut?.(replay.roomCut);
    win.__labReplay.soundOff?.(replay.soundOff);
  }
  if (!VOICE_PHASES.has(replay.phase) || !replay.samples) return;
  let sample;
  if (replay.quietUntil !== null) {
    sample = quietSample();
    if (performance.now() >= replay.quietUntil) {
      // The song starts from its beginning, and so does the take.
      replay.quietUntil = null;
      replay.index = 0;
      for (const win of windows) win.__labReplay.song?.(true);
      renderReplayBar();
    }
  } else {
    sample = replay.samples[replay.index];
    replay.index = (replay.index + 1) % replay.samples.length;
  }
  for (const win of windows) win.__labReplay.sample(sample);
  if (replay.index % 12 === 0) renderReplayBar();
}, 80);

function renderReplayBar() {
  const show = settings.view === 'all' || REPLAY_STATES.has(settings.state);
  if (!show || !(data.telemetry ?? []).length) { replayBar?.remove(); replayBar = null; return; }
  if (!replayBar) {
    replayBar = document.createElement('div');
    replayBar.className = 'lab-bar-tools lab-replay';
    const label = document.createElement('label');
    label.append(T.take, ' ');
    const select = document.createElement('select');
    select.id = 'lab-take';
    for (const name of data.telemetry) select.append(new Option(name, name));
    select.addEventListener('change', () => loadTake(select.value));
    label.append(select);
    const button = (id, text, run) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.dataset.replay = id;
      element.textContent = text;
      element.addEventListener('click', run);
      return element;
    };
    const clock = document.createElement('span');
    clock.className = 'lab-replay-clock';
    replayBar.append(label,
      button('take', T.takeMic, () => { setPhase('starting'); replay.timer = setTimeout(() => setPhase('live'), 1200); }),
      button('release', T.release, () => setPhase('free')),
      button('interrupt', T.interrupt, () => setPhase('interrupted')),
      button('handoff', T.handoff, () => { setPhase('handoff'); replay.phase = 'live'; renderReplayBar(); }),
      button('gaps', T.gaps, () => setPhase('dropping')),
      button('delayed', T.delayed, () => setPhase('delayed')),
      button('interrupted-delayed', T.interruptedDelayed, () => setPhase('interrupted-delayed')),
      button('live-stalled', T.liveStalled, () => setPhase('live-stalled')),
      button('mic-reconnecting', T.micReconnecting, () => setPhase('mic-reconnecting')),
      button('stale', T.stale, () => setPhase('stale')),
      button('song-start', T.songStart, () => {
        // The Mic is already open in a quiet room when the song begins.
        replay.quietUntil = performance.now() + QUIET_MS;
        for (const win of replayWindows()) win.__labReplay.song?.(false);
        if (!VOICE_PHASES.has(replay.phase)) setPhase('live');
        renderReplayBar();
      }),
      button('room-cut', T.roomCut, () => { replay.roomCut = !replay.roomCut; renderReplayBar(); }),
      button('sound-off', T.soundOff, () => {
        replay.soundOff = !replay.soundOff;
        for (const win of replayWindows()) win.__labReplay.soundOff?.(replay.soundOff);
        renderReplayBar();
      }),
      clock);
    document.querySelector('.lab-bar').append(replayBar);
  }
  replayBar.querySelector('#lab-take').value = replay.take ?? '';
  const pressed = {
    starting: 'take', live: 'take', free: 'release', interrupted: 'interrupt',
    dropping: 'gaps', delayed: 'delayed', 'interrupted-delayed': 'interrupted-delayed', 'live-stalled': 'live-stalled', 'mic-reconnecting': 'mic-reconnecting', stale: 'stale',
  }[replay.phase];
  for (const element of replayBar.querySelectorAll('[data-replay]')) element.setAttribute('aria-pressed', String(element.dataset.replay === pressed));
  replayBar.querySelector('[data-replay="room-cut"]').setAttribute('aria-pressed', String(replay.roomCut));
  // Only the singer's own phone has a room copy to lose.
  replayBar.querySelector('[data-replay="room-cut"]').hidden = settings.state !== 'replay-singer';
  // Room sound is the listener's to switch off; holding the Mic pauses it.
  replayBar.querySelector('[data-replay="sound-off"]').setAttribute('aria-pressed', String(replay.soundOff));
  replayBar.querySelector('[data-replay="sound-off"]').hidden = settings.state === 'replay-singer';
  const seconds = replay.samples ? Math.round(replay.samples[replay.index].t) : 0;
  replayBar.querySelector('[data-replay="song-start"]').setAttribute('aria-pressed', String(replay.quietUntil !== null));
  replayBar.querySelector('.lab-replay-clock').textContent = replay.quietUntil !== null
    ? `${replay.phase} · ${T.quiet}`
    : replay.samples
      ? `${replay.phase} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
      : replay.phase;
}

if (replay.take) loadTake(replay.take);
render();
