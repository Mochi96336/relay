// 一次錄音：捲動驅動。每幕的畫面是 update(幕在站內的序號, p) 的純函數。
import { stations, scenes } from '../data/scenes.js';
import { asksOf } from '../data/links.js';
import { withFrom } from './lib/back.js';
import { loadAll, evidenceTag, EVIDENCE } from './lib/data.js';
import { defs as svgDefs, set } from './lib/svg.js';
import { project, resetSlices } from './lib/project.js';
import { clamp } from './lib/motion.js';

const MODULES = {
  prologue: () => import('./scenes/prologue.js'),
  capture: () => import('./scenes/capture.js'),
  transport: () => import('./scenes/transport.js'),
  measure: () => import('./scenes/measure.js'),
  arbitrate: () => import('./scenes/arbitrate.js'),
  read: () => import('./scenes/read.js'),
  mix: () => import('./scenes/mix.js'),
  take: () => import('./scenes/take.js'),
};

const [replay, constants] = await loadAll('replay.json', 'constants.json');
// 腳本裡的 {{名稱}}：從重播資料算出來
const VARS = {
  probeRatio: Math.round(replay.probeSearch.noteStart.atTrue),
  probeRunnerMs: Math.round(replay.probeSearch.noteStart.atRunnerUp.ms),
  probeRunnerRatio: replay.probeSearch.noteStart.atRunnerUp.value.toFixed(2),
  contentTrue: replay.content.varied.trueLagMs,
  contentLag: replay.content.varied.result.micLagMs,
  contentWindows: replay.content.varied.result.segmentLagsMs.join('、'),
};
const fill = (str) => str.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in VARS ? VARS[k] : `{{${k}}}`));
for (const s of scenes) { s.title = fill(s.title); s.body = fill(s.body); }
const at = new URLSearchParams(location.search).get('at');
const stationById = new Map(stations.map((s) => [s.id, s]));
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

const svg = document.getElementById('stage-svg');
const stepsEl = document.getElementById('steps');
const railEl = document.getElementById('rail');
const capEl = document.getElementById('stage-cap');
// 舞台上方的關鍵數字：每幕 update 時呼叫 ctx.big(數字, 透明度, 一句說明, 說明的透明度)；沒呼叫就留空
const bigEl = document.getElementById('m-big');
const subEl = document.getElementById('m-sub');
let head = null;
const big = (s, o = 1, sub = '', so = o) => { head = { s, o, sub, so }; };
function applyHead() {
  const h = head || { s: '', o: 0, sub: '', so: 0 };
  if (bigEl.textContent !== h.s) bigEl.textContent = h.s;
  if (subEl.textContent !== h.sub) subEl.textContent = h.sub;
  bigEl.style.opacity = h.o; subEl.style.opacity = h.sub ? h.so : 0;
}

// ── 閱讀時間 → 捲動長度（lemo：中文字數 ÷ 4.5 ＋ 1.5 秒）───────
const chars = (s) => (s.title + s.body).replace(/\s/g, '').length;
export const readSeconds = (s) => chars(s) / 4.5 + 1.5 + (s.pause ? 2.5 : 0);
const PX_PER_SECOND = 46;           // 正常閱讀時的捲動速度
// 量好就固定：手機網址列收放只改高度，不能讓 39 幕跟著變長變短，不然捲動位置會落到別幕
const root = document.documentElement;
const size = { w: root.clientWidth, h: innerHeight };
function stepHeight(s) {
  const vh = size.h;
  const portrait = innerWidth <= 720;
  // 畫面動作佔一段，閱讀佔一段
  return Math.round((portrait ? 0.55 : 0.7) * vh + readSeconds(s) * PX_PER_SECOND);
}

// ── 文字欄 ───────────────────────────────────────────
const audio = new Audio();
let playingBtn = null;
function resetPlayer() {
  if (!playingBtn) return;
  playingBtn.setAttribute('aria-pressed', 'false');
  playingBtn.querySelector('.glyph').innerHTML = PLAY;
  playingBtn = null;
}
audio.addEventListener('ended', resetPlayer);
audio.addEventListener('error', resetPlayer);
const PLAY = '<svg viewBox="0 0 10 10"><path d="M2 1L9 5L2 9Z"/></svg>';
const STOP = '<svg viewBox="0 0 10 10"><rect x="2" y="2" width="6" height="6"/></svg>';

function constLine(keys = []) {
  const items = keys.map((k) => constants[k]).filter(Boolean);
  if (!items.length) return null;
  const p = document.createElement('p');
  p.className = 'consts';
  p.innerHTML = '數字出處　' + items.map((c) => {
    const v = (c.value || '').replace(/^Math\.max\(128, Math\.round\(sampleRate \* 0\.02\)\)$/, '20 ms').replace(/_/g, ',');
    const where = `${c.path.split('/').pop()}:${c.line}`;
    return `<a href="${c.url}" target="_blank" rel="noopener" title="${c.plain}"><b>${v.length > 18 ? c.plain : v}</b> ${where}${c.pr ? `（#${c.pr}）` : ''}</a>`;
  }).join('　');
  return p;
}

const stepEls = [];
let prevStation = null;
scenes.forEach((s, i) => {
  const st = stationById.get(s.station);
  const art = document.createElement('article');
  art.className = 'step' + (s.branch ? ' is-branch' : '') + (s.station !== prevStation ? ' step-first-of-station' : '');
  art.id = s.id;
  art.dataset.i = i;
  const local = scenes.filter((x) => x.station === s.station);
  const k = local.indexOf(s);
  art.innerHTML = `<div class="text">
    <p class="where"><span class="n">${st.n}</span><span>${st.name}</span><span class="muted">${k + 1}／${local.length}</span></p>
    ${s.branch ? `<p class="branch">分岔：${s.branch}</p>` : ''}
    <h2>${s.title}</h2>
    <p class="body">${s.body}</p>
    <div class="meta"></div>
  </div>`;
  const meta = art.querySelector('.meta');
  meta.append(evidenceTag(s.evidence, s.evidenceNote || ''));
  const asks = asksOf(s.id);
  if (asks.length) {
    const box = document.createElement('div');
    box.className = 'ask';
    box.innerHTML = '<p class="ask-k">延伸問題</p>';
    for (const [q, to] of asks) { const a = document.createElement('a'); a.href = withFrom(`atlas.html#${to}`); a.textContent = q; box.append(a); }
    art.querySelector('.text').append(box);
  }
  const cl = constLine(s.consts);
  if (cl) art.querySelector('.text').append(cl);
  if (s.listen) {
    const box = document.createElement('div');
    box.className = 'listen';
    box.innerHTML = `<span class="label">${s.listen.label}</span>`;
    for (const [label, file] of s.listen.items) {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('aria-pressed', 'false');
      b.innerHTML = `<span class="glyph">${PLAY}</span>${label}`;
      b.addEventListener('click', () => {
        const same = playingBtn === b;
        audio.pause();
        resetPlayer();
        if (same) return;
        audio.src = `audio/${file}`; audio.currentTime = 0;
        b.setAttribute('aria-pressed', 'true'); b.querySelector('.glyph').innerHTML = STOP; playingBtn = b;
        audio.play().catch((error) => {
          if (playingBtn === b && error.name !== 'AbortError') resetPlayer();
        });
      });
      box.append(b);
    }
    art.querySelector('.text').append(box);
  }
  stepsEl.append(art);
  stepEls.push(art);
  prevStation = s.station;
});

function sizeSteps() { scenes.forEach((s, i) => { stepEls[i].style.minHeight = `${stepHeight(s)}px`; }); }
sizeSteps();

// ── 站的導覽 ─────────────────────────────────────────
const ol = document.createElement('ol');
for (const st of stations) {
  const first = scenes.find((s) => s.station === st.id);
  const li = document.createElement('li');
  li.innerHTML = `<a href="#${first.id}" data-station="${st.id}"><span class="n">${st.n}</span><span>${st.name}</span></a><div class="bar"><i></i></div>`;
  ol.append(li);
}
railEl.append(ol);
railEl.addEventListener('click', (ev) => {
  const a = ev.target.closest('a'); if (!a) return;
  ev.preventDefault(); jumpTo(a.getAttribute('href').slice(1), 0.02);
});

// ── 舞台 ─────────────────────────────────────────────
let layout = null;
let current = { station: null, mod: null };
function makeLayout() {
  const portrait = innerWidth <= 720;
  return portrait
    ? { W: 600, H: 640, portrait, f: 1.45 }
    : { W: 1000, H: 620, portrait, f: 1 };
}
const newLayer = () => document.createElementNS(svg.namespaceURI, 'g');
let revision = 0;
// 共用聲音重新投影，其餘圖形按各自範圍切片。倒捲、直接定位都從相同的上一幕尾格起算。
let outgoing;
function lastFrame(scene, loader) {
  if (outgoing?.scene === scene && outgoing.layout === layout) return outgoing;
  const layer = newLayer();
  layer.setAttribute('aria-hidden', 'true');
  let title;
  const mod = loader.create(layer, {
    L: layout, defs:svgDefs(layer, 'prior-' + scene.station), replay, constants,
    big:(s,o=1,sub='',so=o) => { title = {s,o,sub,so}; }, fs:n => n * layout.k,
  });
  mod.update(scenes.filter(x => x.station === scene.station).indexOf(scene), .9999, scene);
  if (!title && scene.head) title = {s:scene.head[0],o:1,sub:scene.head[1],so:1};
  return {scene, layout, layer, title};
}
async function ensureStation(id, request) {
  if (current.station === id && current.mod) return current.mod;
  const loader = await MODULES[id]();
  if (request !== revision) return null;
  svg.replaceChildren();
  set(svg, { viewBox: `0 0 ${layout.W} ${layout.H}`, role: 'img' });
  const layer = newLayer();
  svg.append(layer);
  const d = svgDefs(layer, 'st-' + id);
  // 字級：SVG 會跟著舞台縮放。量出實際比例，讓畫面上的字約等於設計值（不小於 layout.f，最多再放大 1.2 倍；再大窄螢幕會擠）
  const box = svg.getBoundingClientRect();
  const scale = Math.min(box.width / layout.W, box.height / layout.H) || 1;
  layout.k = clamp(1 / scale, layout.f, layout.f * 1.2); layout.scale = scale;
  // 圖在 SVG 方框裡置中（高度受限時左右會留邊）：標題左緣＝留邊＋各站的 X
  const placeHead = () => {
    const b = svg.getBoundingClientRect(); const k = Math.min(b.width / layout.W, b.height / layout.H) || 1;
    svg.parentElement.style.setProperty('--x0', `${(b.width - layout.W * k) / 2 + (layout.portrait ? 34 : 70) * k}px`);
  };
  placeHead();
  current = { station: id, layer, mod: loader.create(layer, { L: layout, defs: d, replay, constants, big, fs: (n) => n * layout.k }) };
  return current.mod;
}

let lastKey = '';
let place = null;   // 讀到哪：[第幾幕, 幕內進度]；還在開頭或已捲過最後一幕就不記
// 靜態構圖須留在本幕的 [0, 1) 內。p2 的差距標示在尾端會收起。
const stillProgress = { p2: 0.9 };
async function frame() {
  if (root.clientWidth !== size.w) return relayout();   // 寬度剛變、還沒重排：先把位置放回去
  const vh = size.h;
  const probe = layout.portrait ? vh * 0.9 : vh * 0.5;
  let idx = 0;
  for (let i = 0; i < stepEls.length; i++) {
    const r = stepEls[i].getBoundingClientRect();
    if (r.top <= probe) idx = i;
  }
  const r = stepEls[idx].getBoundingClientRect();
  let p = clamp((probe - r.top) / Math.max(1, r.height));
  const s = scenes[idx];
  place = r.top <= probe && r.bottom > probe ? [idx, p] : null;
  if (reduced.matches) p = stillProgress[s.id] ?? 0.96;
  if (r.top <= probe && !at && location.hash !== `#${s.id}`) history.replaceState(history.state, '', `${location.search}#${s.id}`);   // 網址跟著幕走：離開再回來還在這一幕
  else if (idx === 0 && r.top > probe && !at && location.hash) history.replaceState(history.state, '', location.pathname + location.search);
  const key = `${idx}:${p.toFixed(4)}`;
  if (key === lastKey) return;
  lastKey = key;
  const request = ++revision;
  // 序幕、同一段封包與提示音特寫已有連續座標，維持它們自己的時間。
  const continuous = ['p2','p3','p4','t3','m4'].includes(s.id);
  const before = !reduced.matches && !continuous && idx > 0 && p < .12 ? scenes[idx - 1] : null;
  const loader = before && await MODULES[before.station]();
  if (request !== revision) return;
  const mod = await ensureStation(s.station, request);
  if (!mod || request !== revision) return;
  const local = scenes.filter((x) => x.station === s.station);
  resetSlices();
  head = null;
  // 讓序幕共用的波形在跨站號處減速，避免小幅捲動造成整排樣本換格。
  if (!reduced.matches && s.station === 'prologue') {
    const edge = Math.min(p,1-p);
    if (edge < .06) {
      const r=edge/.06;
      const eased=edge*r*(2-r);
      p = p<.5 ? eased : 1-eased;
    }
  }
  mod.update(local.indexOf(s), p, s);
  // 畫面沒有自己的關鍵數字時，用 scenes.js 的 head：[數字, 一句說明]
  if (!head && s.head) big(s.head[0], clamp((p - 0.08) / 0.2), s.head[1], clamp((p - 0.14) / 0.2));
  if (before) {
    const a = clamp(p / .12);
    const prior = lastFrame(before, loader);
    if (outgoing !== prior) {
      outgoing?.layer.remove();
      outgoing = prior;
      svg.prepend(prior.layer);
    }
    project(prior.layer,current.layer,a);
    if (a < .5) head=prior.title;
  } else {
    outgoing?.layer.remove();
    outgoing = null;
  }
  applyHead();
  // 導覽與圖說
  const st = stationById.get(s.station);
  railEl.querySelectorAll('a').forEach((a) => {
    const on = a.dataset.station === s.station;
    if (on) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current');
  });
  railEl.querySelectorAll('li').forEach((li, k) => {
    const stId = stations[k].id;
    const locals = scenes.filter((x) => x.station === stId);
    const done = stations.findIndex((x) => x.id === s.station);
    const w = k < done ? 1 : k > done ? 0 : (local.indexOf(s) + (reduced.matches ? 1 : p)) / locals.length;
    li.querySelector('.bar i').style.width = `${w * 100}%`;
  });
  capEl.innerHTML = `<span>${st.n === '序' ? '序幕' : st.n + '　' + st.name}　${local.indexOf(s) + 1}／${local.length}</span><span>${EVIDENCE[s.evidence]}${s.evidenceNote ? '：' + s.evidenceNote : ''}</span>`;
}
let ticking = false;
function onScroll() { if (ticking) return; ticking = true; requestAnimationFrame(async () => { ticking = false; await frame(); }); }

function jumpTo(id, p = 0) {
  const i = scenes.findIndex((s) => s.id === id); if (i < 0) return;
  const el = stepEls[i];
  const vh = size.h; const probe = layout.portrait ? vh * 0.9 : vh * 0.5;
  const top = el.getBoundingClientRect().top + scrollY;
  scrollTo({ top: top - probe + p * el.offsetHeight + 1, behavior: 'instant' });
  lastKey = ''; onScroll();
}

// 鍵盤：← → 換幕
addEventListener('keydown', (ev) => {
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.target.closest('input, textarea, select, button')) return;
  if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
  const cur = Number(lastKey.split(':')[0]) || 0;
  const next = clamp(cur + (ev.key === 'ArrowRight' ? 1 : -1), 0, scenes.length - 1);
  ev.preventDefault(); jumpTo(scenes[next].id, 0.35);
});

addEventListener('scroll', onScroll, { passive: true });
function relayout() {
  const w = root.clientWidth, h = innerHeight;
  if (w === size.w && (h === size.h || (matchMedia('(pointer: coarse)').matches && Math.abs(h - size.h) < size.h * 0.25))) return;   // 只是網址列收放
  size.w = w; size.h = h;
  const nl = makeLayout();
  const box = svg.getBoundingClientRect();
  const scale = Math.min(box.width / nl.W, box.height / nl.H) || 1;
  if (!layout || nl.portrait !== layout.portrait || Math.abs(scale - (layout.scale ?? scale)) > 0.06) { layout = nl; current = { station: null, mod: null }; }
  sizeSteps();
  if (place) {   // 轉向、改尺寸：留在同一幕的同一個進度
    const el = stepEls[place[0]], probe = layout.portrait ? h * 0.9 : h * 0.5;
    scrollTo({ top: el.getBoundingClientRect().top + scrollY - probe + place[1] * el.offsetHeight, behavior: 'instant' });
  }
  lastKey = ''; onScroll();
}
addEventListener('resize', relayout);
reduced.addEventListener('change', () => { lastKey = ''; onScroll(); });

layout = makeLayout();
set(svg, { viewBox: `0 0 ${layout.W} ${layout.H}` });   // 圖先有高度，下面算的位置才準
const start = at ? [at.split(':')[0], Number(at.split(':')[1] ?? 0.5)]
  : history.state?.place ?? (location.hash.length > 1 ? [location.hash.slice(1), 0.3] : null);   // 上一頁、重新整理：回到離開時的那一處
if (start) jumpTo(...start);
// 位置自己記，不和瀏覽器的還原搶先後
history.scrollRestoration = 'manual';
addEventListener('pagehide', () => history.replaceState({ ...history.state, place: place && [scenes[place[0]].id, place[1]] }, ''));
addEventListener('hashchange', () => jumpTo(location.hash.slice(1), 0.3));
await frame();
