import { RULES, clear, draw, inspect } from './lab-check.js';

const data = JSON.parse(document.getElementById('lab-data').textContent);
const zh = data.locale === 'zh-Hant';
const T = zh
  ? {
      prev: '上一個', next: '下一個', width: '寬度', content: '內容', fit: '裝置', desktop: '桌面',
      default: '一般', long: '長名稱', crowd: '很多人', check: '檢查', gray: '灰階', blur: '模糊',
      all: '全部', one: '單一', findings: '檢查結果', none: '沒有發現', loading: '載入中…', open: '單獨開啟',
      rules: {
        touch: '觸控小於 44 px', capsule: '膠囊形按鍵', box: '卡片以外的盒子', accent: '強調色',
        overflow: '超出畫面', contrast: '對比不足', truncated: '文字被截斷',
      },
    }
  : {
      prev: 'Previous', next: 'Next', width: 'Width', content: 'Content', fit: 'Device', desktop: 'Desktop',
      default: 'Default', long: 'Long names', crowd: 'Crowd', check: 'Check', gray: 'Grayscale', blur: 'Blur',
      all: 'All', one: 'One', findings: 'Findings', none: 'Nothing found', loading: 'Loading…', open: 'Open',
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
};
const shownRules = new Set(RULES.map(({ id }) => id).filter((id) => id !== 'contrast' && id !== 'truncated'));

const $ = (selector) => document.querySelector(selector);
const stateSelect = $('#lab-state');
const widthSelect = $('#lab-width');
const contentSelect = $('#lab-content');
const stage = $('#lab-stage');
const results = $('#lab-results');

function frameSrc(state) {
  const query = new URLSearchParams({ state });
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
  for (const name of ['check', 'gray', 'blur']) if (settings[name]) query.set(name, '1');
  history.replaceState(null, '', `/design-lab?${query}`);
  for (const link of document.querySelectorAll('[data-lab-lang]')) {
    const next = new URLSearchParams(query);
    if (link.dataset.labLang === 'en') next.set('lang', 'en'); else next.delete('lang');
    link.href = `/design-lab?${next}`;
  }
}

function frameSize(width) {
  // On a wide screen the results take a 320 px column beside the frame.
  const main = document.querySelector('.lab-main');
  const wide = settings.view === 'one' && matchMedia('(min-width: 900px)').matches;
  const available = main.clientWidth - 32 - (wide ? 320 + 24 : 0);
  if (width === 'fit') {
    // Edge to edge (the frame bleeds over the page gutter), one screen tall below the bar.
    const bar = document.querySelector('.lab-bar').getBoundingClientRect().height;
    return { width: available + 32, height: Math.max(560, innerHeight - bar), scale: 1 };
  }
  const w = Number(width);
  return { width: w, height: WIDTHS[width], scale: Math.min(1, available / w) };
}

function mountFrame(container, state, width) {
  const size = frameSize(width);
  container.dataset.width = width;
  container.style.width = `${size.width * size.scale}px`;
  container.style.height = `${size.height * size.scale}px`;
  let frame = container.querySelector('iframe');
  const src = frameSrc(state);
  if (!frame || frame.dataset.src !== src) {
    frame?.remove();
    frame = document.createElement('iframe');
    frame.dataset.src = src;
    frame.src = src;
    frame.title = data.states.find((entry) => entry.state === state)?.label ?? state;
    if (settings.view === 'all') frame.loading = 'lazy';
    container.append(frame);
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

function watchFrame(target) {
  activeFinding = null;
  const started = Date.now();
  const wait = () => {
    if (frame !== target) return;
    const win = frameWindow();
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
  $('#lab-open').href = frameSrc(settings.state);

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
    for (const box of stage.querySelectorAll('.lab-frame')) mountFrame(box, box.dataset.state, settings.width === 'fit' ? '390' : settings.width);
  } else {
    let box = stage.querySelector(':scope > .lab-frame');
    if (!box) {
      box = document.createElement('div');
      box.className = 'lab-frame';
      stage.replaceChildren(box);
    }
    const next = mountFrame(box, settings.state, settings.width);
    if (next !== frame) {
      frame = next;
      findings = [];
      listSignature = '';
      watchFrame(frame);
    } else {
      runCheck();
    }
  }
  renderResults();
}

stateSelect.addEventListener('change', () => { settings.state = stateSelect.value; render(); });
widthSelect.addEventListener('change', () => { settings.width = widthSelect.value; render(); });
contentSelect.addEventListener('change', () => { settings.content = contentSelect.value; render(); });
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

render();
