// 機制圖譜（試做）：整頁是一張大地圖。遠看是整個系統的線與段落；近看是每顆 ◇。
// 點 ◇：地圖移到它、在它正下方原地展開（最多一個畫面），其他 ◇ 退成只剩 ◇、標題和線。
// 案例是選擇性疊加：每一包沿線移動，經過的路亮起。
import { WORLD, Y, lanes, segments, layout, eventX, tags, phases, detailed, detailedOrder, cases } from '../data/atlas-next.js';
import { skeleton } from '../data/atlas-skeleton.js';
import { figure, hasFigure } from './atlas-next-figs.js';
import { placeOf } from '../data/links.js';
import { withFrom } from './lib/back.js';
import { questions, questionsOf, legacyTarget } from '../data/atlas-questions.js';

const NS = 'http://www.w3.org/2000/svg';
const h = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v; else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k instanceof Node ? k : document.createTextNode(k));
  return n;
};
const s = (tag, attrs = {}, kids = []) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k === 'cls' ? 'class' : k, v);
  for (const k of kids) n.append(k instanceof Node ? k : document.createTextNode(k));
  return n;
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ── 節點表 ───────────────────────────────────────
const NODES = {};
for (const [id, [x, y, short]] of Object.entries(layout)) {
  const sk = skeleton[id] || {};
  const d = detailed[id];
  NODES[id] = { id, x, y, short: d?.short || short || sk.short || '', q: d?.q || sk.q || '', kind: d?.kind || sk.kind || '', d, sk, tier: d?.tier || 'main', lane: id[0] };
}
// 結構清單裡不是問句的兩顆，補成問句（只有 ◇ 是問句）
const Q_FIX = {};
for (const [id, q] of Object.entries(Q_FIX)) NODES[id].q = q;
NODES.A8.y = Y.a + 96;           // 例外路徑放在下層
NODES.A6.y = Y.a - 118;          // 只判一次：主線上方的支線
// 事件：細做的（E1–E4）是 ◇，其餘只是一個時間點，用 ○
for (const [id, x] of Object.entries(eventX)) {
  const d = detailed[id], sk = skeleton[id];
  NODES[id] = { id, x, y: Y.ev, short: d?.short || sk.short, q: d?.q || '', kind: d?.kind || '', d, sk, tier: d?.tier, lane: 'E', ev: !d };
}
// 往右＝跟著聲音走
const seq = [
  ['A1', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11', 'A12', 'A13', 'A14', 'A15', 'C0', 'C1', 'C2', 'C3', 'C4', 'C5'],
  ['C2', 'C6', 'C7'],
  ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'C0'],
  ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'A14'],
  ['D12', 'A14'],
  Object.keys(eventX),
];
const nextOf = (id, dir) => {
  for (const line of seq) { const i = line.indexOf(id); if (i >= 0 && line[i + dir]) return line[i + dir]; }
  return null;
};

// ── 外框 ─────────────────────────────────────────
const app = document.getElementById('nx-app');
const frame = h('div', { class: 'nx-frame', tabindex: '0', 'aria-label': '機制地圖：拖曳移動、滾輪縮放；Tab 走到 ◇，Enter 展開' });
const world = h('div', { class: 'nx-world', style: `width:${WORLD.w}px;height:${WORLD.h}px` });
const wires = s('svg', { cls: 'nx-wires', width: WORLD.w, height: WORLD.h, viewBox: `0 0 ${WORLD.w} ${WORLD.h}`, 'aria-hidden': 'true' });
const chipLayer = h('div', { class: 'nx-chips', 'aria-hidden': 'true' });
world.append(wires);
frame.append(world);
app.append(frame);

// ── 地圖內容 ─────────────────────────────────────
const P = (id) => NODES[id];
const wireEls = {};
const path = (d, cls, key, extra = {}) => {
  const p = s('path', { d, cls, fill: 'none', ...extra });
  if (key) { p.dataset.wire = key; (wireEls[key] ||= []).push(p); }
  wires.append(p);
  return p;
};

// A6 支線：主線往上到 A6，橫走一段（出口字寫在下方），再落回主線
const A6_SPUR = (gap) => {
  const a6 = P('A6'), x5 = P('A5').x, x7 = P('A7').x;
  const up = `M${x5 + 150} ${Y.a}C${x5 + 200} ${Y.a} ${a6.x - 50} ${a6.y} ${a6.x - (gap ? 14 : 0)} ${a6.y}`;
  const back = `${gap ? `M${a6.x + 14} ${a6.y}` : ''}H${x7 - 84}C${x7 - 56} ${a6.y} ${x7 - 64} ${Y.a} ${x7 - 30} ${Y.a}`;
  return up + back;
};

function drawStatic() {
  wires.append(s('defs', {}, [
    s('marker', { id: 'nx-ar', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, [
      s('path', { d: 'M1,1 L9,5 L1,9', fill: 'none', stroke: 'context-stroke', 'stroke-width': 1.6, 'stroke-linecap': 'round' })]),
  ]));
  const A = (id) => P(id);
  // 事件軌
  path(`M40 ${Y.ev}H${WORLD.w - 40}`, 'w-ev s-strong');
  // 測量側線（虛線）→ 目標提前量 → A14
  const fx = tags.find((t) => t.feed).x; // 目標提前量在 ③ 進主線
  // 測量線：D1 → … → D11，逐段；D11 之後轉下來到 ③
  const D = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11'];
  path(`M${A('D1').x - 100} ${Y.d}H${A('D1').x}`, 'w-measure s-ink3');
  D.slice(0, -1).forEach((id, i) => path(`M${A(id).x} ${Y.d}H${A(D[i + 1]).x}`, 'w-measure s-ink3', `seg:${id}`));
  path(`M${A('D11').x} ${Y.d}H${fx - 90}C${fx - 20} ${Y.d} ${fx} ${Y.d + 40} ${fx} ${Y.d + 110}V${Y.a - 14}`, 'w-measure s-ink3', 'seg:D11', { 'marker-end': 'url(#nx-ar)' });
  // 算出的值直接送去 D10：走在題目上方的一條通道（D5 提示音值、D8 確認／暫用值）
  const ch = Y.d - 132, x10 = A('D10').x - 34;
  const rise = (x0) => `M${x0 - 40} ${Y.d}C${x0 - 10} ${Y.d} ${x0} ${Y.d - 20} ${x0} ${Y.d - 50}V${ch + 20}C${x0} ${ch + 6} ${x0 + 8} ${ch} ${x0 + 24} ${ch}`;
  const land = `H${x10 - 24}C${x10 - 8} ${ch} ${x10} ${ch + 6} ${x10} ${ch + 20}V${Y.d - 50}C${x10} ${Y.d - 20} ${x10 + 10} ${Y.d} ${x10 + 20} ${Y.d}`;
  path(rise(A('D6').x - 34) + land, 'w-measure s-ink3', 'D5:out', { 'marker-end': 'url(#nx-ar)' });
  path(rise(A('D9').x - 34) + land, 'w-measure s-ink3', 'D8:out');
  // 備援估算：並行的一條，在同一個 ③ 會合
  path(`M${A('D12').x} ${Y.d12}H${fx - 60}C${fx - 20} ${Y.d12} ${fx} ${Y.d12 + 10} ${fx} ${Y.d12 + 40}`, 'w-measure s-ink3', 'seg:D12');
  // 人聲：手機段
  path(`M40 ${Y.a}H${A('A1').x}`, 'w-voice s-voice');
  path(`M${A('A1').x} ${Y.a}H${A('A3').x}`, 'w-voice s-voice', 'seg:A1');
  path(`M${A('A3').x} ${Y.a}H${A('A4').x}`, 'w-voice s-voice', 'seg:A3');
  path(`M${A('A4').x} ${Y.a}H${A('A5').x - 70}`, 'w-voice s-voice', 'seg:A4');
  path(`M${A('A5').x - 70} ${Y.a}H${A('A5').x}`, 'w-voice s-voice', 'seg:in');
  // 細做段：逐段
  const x = (id) => A(id).x;
  path(`M${x('A5')} ${Y.a}H${x('A7')}`, 'w-voice s-voice', 'seg:A5');
  path(`M${x('A7')} ${Y.a}H${x('A9')}`, 'w-voice s-voice', 'seg:A7');
  path(`M${x('A9')} ${Y.a}H${x('A10')}`, 'w-voice s-voice', 'seg:A9');
  path(`M${x('A10')} ${Y.a}H${x('A11')}`, 'w-voice s-voice', 'seg:A10');
  path(`M${x('A11')} ${Y.a}H${x('A12')}`, 'w-voice s-voice', 'seg:A11');
  path(`M${x('A12')} ${Y.a}H${x('A13')}`, 'w-voice s-voice', 'seg:A12');
  // A6 支線：從主線往上、再回來（新接收器的第一包才走）
  const a6 = A('A6');
  path(A6_SPUR(true), 'w-low s-voice', 'A6:spur');
  // A7 → A8 → 主線
  const a8 = A('A8');
  path(`M${a8.x - 70} ${Y.a}C${a8.x - 10} ${Y.a} ${a8.x} ${Y.a + 20} ${a8.x} ${a8.y - 14}`, 'w-low s-voice', 'A7:main');
  path(`M${a8.x + 14} ${a8.y}C${a8.x + 120} ${a8.y} ${x('A9') - 90} ${Y.a} ${x('A9') - 40} ${Y.a}`, 'w-low s-voice', 'A8:up');
  // 人聲：補音 → 讀取 → 輸出 → 會合
  const cv = A('C0').x - 40;
  path(`M${x('A13')} ${Y.a}H${x('A14')}`, 'w-voice s-voice', 'seg:A13');
  path(`M${x('A14')} ${Y.a}H${x('A15')}`, 'w-voice s-voice', 'seg:A14');
  path(`M${x('A15')} ${Y.a}H${x('A15') + 110}C${cv - 80} ${Y.a} ${cv - 100} ${Y.cm} ${cv} ${Y.cm}`, 'w-voice s-voice', 'seg:A15');
  // 伴奏：逐段（B1 → … → B7），B7 之後彎上去會合
  const BB = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7'];
  path(`M40 ${Y.b}H${A('B1').x}`, 'w-voice s-backing');
  BB.slice(0, -1).forEach((id, i) => path(`M${A(id).x} ${Y.b}H${A(BB[i + 1]).x}`, 'w-voice s-backing', `seg:${id}`));
  path(`M${A('B7').x} ${Y.b}H${A('B7').x + 110}C${cv - 80} ${Y.b} ${cv - 100} ${Y.cm} ${cv} ${Y.cm}`, 'w-voice s-backing', 'seg:B7');
  // 會合後：C0 → C1 → C2 → 分成聽眾、錄音
  const sp = A('C2').x + 200;
  path(`M${cv} ${Y.cm}H${A('C0').x}`, 'w-voice s-output');
  path(`M${A('C0').x} ${Y.cm}H${A('C1').x}`, 'w-voice s-output', 'seg:C0');
  path(`M${A('C1').x} ${Y.cm}H${A('C2').x}`, 'w-voice s-output', 'seg:C1');
  path(`M${A('C2').x} ${Y.cm}H${sp}C${sp + 60} ${Y.cm} ${sp + 40} ${Y.cl} ${sp + 100} ${Y.cl}H${A('C3').x}M${sp} ${Y.cm}C${sp + 60} ${Y.cm} ${sp + 40} ${Y.cr} ${sp + 100} ${Y.cr}H${A('C6').x}`, 'w-voice s-output', 'seg:C2');
  path(`M${A('C3').x} ${Y.cl}H${A('C4').x}`, 'w-voice s-output', 'seg:C3');
  path(`M${A('C4').x} ${Y.cl}H${A('C5').x}`, 'w-voice s-output', 'seg:C4');
  path(`M${A('C5').x} ${Y.cl}H${A('C5').x + 160}`, 'w-voice s-output');
  path(`M${A('C6').x} ${Y.cr}H${A('C7').x}`, 'w-voice s-output', 'seg:C6');
  path(`M${A('C7').x} ${Y.cr}H${A('C7').x + 140}`, 'w-voice s-output');
  // C0 混音時鐘同時叫讀兩條時間軸：從 ◇ 左側出發，避開題目和出口欄
  const c0 = A('C0');
  path(`M${c0.x - 14} ${Y.cm - 4}C${c0.x - 60} ${Y.cm - 20} ${c0.x - 80} ${Y.a + 236} ${c0.x - 160} ${Y.a + 236}H${x('A14') + 4}V${Y.a + 214}`, 'w-tick-l s-ink3');
  path(`M${c0.x - 14} ${Y.cm + 4}C${c0.x - 60} ${Y.cm + 30} ${c0.x - 90} ${Y.b - 70} ${c0.x - 180} ${Y.b - 70}H${A('B7').x + 60}C${A('B7').x - 20} ${Y.b - 70} ${A('B7').x - 60} ${Y.b - 6} ${A('B7').x - 16} ${Y.b - 4}`, 'w-tick-l s-ink3');
}

// 線名、段落大字、端點
function drawLabels() {
  world.append(h('span', { class: 'nx-hub', style: `left:${P('C0').x - 40}px;top:${Y.cm}px`, 'aria-hidden': 'true' }));
  for (const L of lanes) {
    world.append(h('p', { class: `nx-lane nx-lane-${L.cls}`, style: `left:${L.x0}px;top:${L.y - (L.id === 'e' ? 158 : 74)}px` }, h('b', {}, L.t), ' ', L.rhythm));
    world.append(h('p', { class: `nx-lanefar nx-lanefar-${L.cls}`, style: `left:${L.x0}px;top:${L.y + 14}px` }, L.t));
  }
  for (const g of segments) {
    world.append(h('button', { class: `nx-seglab${g.on ? ' is-on' : ''}`, type: 'button', style: `left:${g.x0}px;top:${g.y - 120}px;width:${g.x1 - g.x0}px`, onclick: () => zoomTo(g.x0 - 40, g.y - 300, g.x1 + 60, g.y + 420) }, g.t));
  }
  const end = (x, y, t, cls = '') => world.append(h('p', { class: `nx-endl ${cls}`, style: `left:${x}px;top:${y - 10}px` }, t));
  end(P('C5').x + 170, Y.cl, '聽眾耳機');
  end(P('C7').x + 150, Y.cr, '錄音檔');
  world.append(h('p', { class: 'nx-flow', 'data-of': 'A13', style: `left:${tags.find((t) => t.feed).x - 88}px;top:${Y.d + 150}px` }, '目標提前量'));
  world.append(h('p', { class: 'nx-flow', 'data-of': 'A14', style: `left:${P('A14').x + 14}px;top:${Y.a + 240}px` }, '混音時鐘每 20 ms 讀一格'));
  world.append(h('p', { class: 'nx-flow', 'data-of': 'D6', style: `left:${P('D6').x - 24}px;top:${Y.d - 158}px` }, '提示音量到的值，直接送去控制混音'));
  world.append(h('p', { class: 'nx-flow', 'data-of': 'D9', style: `left:${P('D9').x - 24}px;top:${Y.d - 158}px` }, '比對確認或暫用的值'));
  world.append(h('p', { class: 'nx-flow', 'data-of': 'D12', style: `left:${P('D12').x + 240}px;top:${Y.d12 - 28}px` }, '和測量並行，一直在算；沒有可用的測量值時由它控制'));
  // 細做段的節奏與線上處理
  for (const ph of phases) {
    const x0 = P(ph.from).x - 20, x1 = P(ph.to).x + 190;
    const py = ph.lane === 'd' ? Y.d - 190 : ph.lane === 'b' ? Y.b - 210 : ph.lane === 'c' ? Y.cm - 210 : Y.a - 250;
    world.append(h('p', { class: 'nx-phase', style: `left:${x0}px;top:${py}px;width:${x1 - x0}px` }, h('b', {}, ph.t), ' ', ph.rhythm));
  }
  const tg = tags.filter((t) => t.after);
  const TN = 'abcde';   // 帶圈數字只留給七站
  tg.forEach((t, i) => {
    path(`M${t.x} ${Y.a - 8}V${Y.a + 8}`, 's-ink', null, { 'stroke-width': 2 });
    world.append(h('span', { class: 'nx-tickn', style: `left:${t.x - 6}px;top:${Y.a + 10}px`, title: t.d }, TN[i]));
  });
  // 每段節奏底下列這段線上一直在做的處理
  phases.forEach((ph, pi) => {
    const own = tg.map((t, i) => [t, i]).filter(([t]) => t.phase === pi);
    if (!own.length) return;
    world.append(h('p', { class: 'nx-tagrow', style: `left:${P(ph.from).x - 20}px;top:${Y.a - 226}px;max-width:${P(ph.to).x + 190 - P(ph.from).x}px` }, '線上一直在做：', own.map(([t, i]) => h('span', { title: t.d }, `${TN[i]} ${t.t}`))));
  });
}

// ◇
function diamond(n) {
  const tier = n.ev ? 'ev' : n.tier;
  const label = n.ev ? `${n.id} 事件：${n.short}` : `${n.id} ${n.short}：${n.q || ''}`;
  return h('button', { class: `nx-dia t-${tier}${n.d ? ' is-detailed' : ''}`, type: 'button', 'data-node': n.id, 'aria-label': label, 'aria-expanded': 'false', style: `left:${n.x}px;top:${n.y}px`, onclick: (e) => { e.stopPropagation(); toggle(n.id); } },
    h('span', { class: 'nx-dia-s', 'aria-hidden': 'true' }));
}

// 出口：全部讀 data 的同一份定義。線上那一個寫短詞，其餘列在 ◇ 下方
const EXIT = {};
for (const [id, d] of Object.entries(detailed)) for (const e of d.exits) EXIT[`${id}:${e.id}`] = { ...e, node: id };
const ROWS = [['why', '因為'], ['packet', '這包'], ['result', '結果'], ['later', '後面'], ['timeline', '時間軸'], ['mix', '混音']];
const NUM = '12345';   // 帶圈數字只留給七站
const exitItem = (key, e, i) => h('li', { class: `nx-exit k-${e.effect}`, 'data-exit': key },
  h('span', { class: 'nx-g', 'aria-hidden': 'true' }), h('span', { class: 'nx-et' }, h('span', { class: 'nx-n' }, `${NUM[i]}.`), `${e.when} `, h('span', { class: 'nx-then' }, `→ ${e.then}`)));
// 沒畫成線的去處（跳過幾顆、或回到前面）在展開區寫出來
const isBack = (id, to) => to[0] === id[0] && detailedOrder.indexOf(to) < detailedOrder.indexOf(id);
const goesAway = (id, e) => !!e.to && !e.wire && !!NODES[e.to] && (e.jump || isBack(id, e.to));
// 展開區：用同樣的編號對應地圖上的出口，只寫因為／這包／後面／時間軸
const exitDetail = (id) => {
  const all = detailed[id].exits;
  const list = all.filter((e) => !e.line);
  // 線上那個出口有補充時也列出來，放最前面，不編號（地圖上它寫在線上）
  const main = all.find((e) => e.line && ROWS.some(([f]) => e[f]));
  const rows = main ? [[main, '線上'], ...list.map((e, i) => [e, NUM[i]])] : list.map((e, i) => [e, NUM[i]]);
  return h('ol', { class: 'nx-outs' }, rows.map(([e, num]) => h('li', { class: `k-${e.effect}${e.line ? ' is-line' : ''}` },
    h('span', { class: 'nx-n' }, e.line ? '' : num),
    e.line ? h('p', { class: 'nx-oline' }, `${e.when} → ${e.then}`) : null,
    h('dl', {}, ROWS.filter(([f]) => e[f]).map(([f, lab]) => [h('dt', {}, lab), h('dd', {}, e[f])]),
      goesAway(id, e) ? [h('dt', {}, '接到'), h('dd', {}, h('button', { class: 'text-action nx-to', type: 'button', onclick: () => select(e.to, true) }, `${e.to} ${P(e.to).short}${e.to === id ? (id === 'E4' ? '（到期再判一次）' : '（每段再走一次）') : id[0] !== 'E' && isBack(id, e.to) ? '（回到前面）' : ''}`))] : null))));
};

function drawNodes() {
  for (const n of Object.values(NODES)) {
    world.append(diamond(n));
    if (n.ev) {
      world.append(h('p', { class: 'nx-evl', style: `left:${n.x + 10}px;top:${n.y + 10}px` }, n.short));
      continue;
    }
    if (!n.d) {
      world.append(h('p', { class: `nx-sk nx-sk-${n.lane}`, style: `left:${n.x - 80}px;top:${n.y - 56}px` }, h('span', { class: 'nx-id' }, n.id), h('span', {}, n.short)));
      continue;
    }
    const d = n.d;
    const col = h('div', { class: `nx-col t-${d.tier}`, 'data-col': n.id, style: `left:${n.x - 13}px;top:${n.y}px` });
    const qHit = h('button', { class: 'nx-q', type: 'button', tabindex: '-1', onclick: (e) => { e.stopPropagation(); toggle(n.id); } },
      h('span', { class: 'nx-id' }, n.id, ' ', d.tier === 'event' ? `${n.short}・` : '', d.kind, d.tier === 'guard' ? '・保護' : d.tier === 'once' ? '・只判一次' : ''), h('span', { class: 'nx-qt' }, d.q),
      d.once ? h('span', { class: 'nx-once' }, d.once) : null);
    const onLine = d.exits.find((e) => e.line);
    const lineLab = onLine ? h('p', { class: 'nx-main', 'data-exit': `${n.id}:${onLine.id}`, title: `${onLine.when} → ${onLine.then}` }, onLine.when) : null;
    const ex = h('ul', { class: 'nx-exits' }, d.exits.filter((e) => !e.line).map((e, i) => exitItem(`${n.id}:${e.id}`, e, i)));
    if (n.id === 'A8') col.append(h('div', { class: 'nx-low' }, qHit), ex);
    else col.append(qHit, lineLab, ex);
    world.append(col);
  }
  world.append(chipLayer);
}

// 岔路的莖（依實際文字高度）
const off = (el) => { let x = 0, y = 0; while (el && el !== world) { x += el.offsetLeft; y += el.offsetTop; el = el.offsetParent; } return { x, y }; };
let reqLabs = null;
function drawStems() {
  wires.querySelectorAll('.w-stem,.w-tick,.w-side').forEach((p) => p.remove());
  for (const k of Object.keys(wireEls)) wireEls[k] = wireEls[k].filter((p) => p.isConnected);
  for (const id of detailedOrder) {
    const n = P(id);
    const items = [...world.querySelectorAll(`[data-col="${id}"] .nx-exit`)];
    if (!items.length) continue;
    const ys = items.map((li) => off(li).y + 11);
    const sx = n.x, sy = n.y + 14;
    path(`M${sx} ${sy}V${ys.at(-1)}`, 'w-stem s-strong');
    items.forEach((li, i) => path(`M${sx} ${ys[i]}H${off(li).x - 3}`, 'w-tick s-strong', li.dataset.exit));
  }
  // 補送請求：A8 下方往左，送到手機留副本的地方（A4）；補回的包不另畫線，照原序號、原位置從 A4 沿人聲線再進 A5
  const a8 = P('A8');
  const lastOf = (id) => [...world.querySelectorAll(`[data-col="${id}"] .nx-exit`)].at(-1);
  const last = lastOf('A8');
  const yS = off(last).y + last.offsetHeight + 26;
  const a4 = P('A4'), a4b = lastOf('A4');
  const rx = a4.x + 34;
  path(`M${a8.x - 60} ${a8.y + 30}V${yS}H${rx}V${off(a4b).y + a4b.offsetHeight + 12}`, 'w-side s-ink3', 'A8:side', { 'marker-end': 'url(#nx-ar)' });
  // 註記只建立一次，之後重畫只移動位置（展開 ◇ 時下方文字高度會變）
  reqLabs ??= [h('p', { class: 'nx-flow is-req', 'data-of': 'A8' }, '補送請求：向手機要留著的副本'), h('p', { class: 'nx-flow is-req', 'data-of': 'A8' }, '補回的包照原序號、原位置重送，沿人聲線再進 A5')];
  reqLabs.forEach((el, i) => { Object.assign(el.style, { left: `${rx + 12}px`, top: `${yS + (i ? 6 : -4)}px`, transform: i ? '' : 'translateY(-100%)' }); if (!el.isConnected) world.append(el); });
  if (state.case) paint(state.case.steps[state.step].trips.flatMap((t) => t.path));
}

// ── 檢視：平移、縮放 ─────────────────────────────
const view = { x: 0, y: 0, k: 1 };
const KMIN = () => Math.min(frame.clientWidth / WORLD.w, frame.clientHeight / WORLD.h) * 0.6;
function apply(anim) {
  world.classList.toggle('is-anim', !!anim && !reduced);
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
  world.style.setProperty('--k', view.k);
  topBand.style.height = `${toolsH() - 4}px`;
  farCheck();
  placePanel(anim);
}
const farCheck = () => frame.classList.toggle('is-far', view.k < ((state.case || state.stop != null) ? 0.38 : 0.5));
function setView(v, anim) { Object.assign(view, v); view.k = clamp(view.k, KMIN(), 1.6); apply(anim); }
// 全圖只框有內容的範圍（事件軌到伴奏線下方），不是整個世界的高度
const CONTENT = { y0: Y.ev - 150, y1: Y.b + 110 };
function fit(anim = true) {
  const top = toolsH(), bot = 40;
  const ch = CONTENT.y1 - CONTENT.y0;
  const k = clamp(Math.min(frame.clientWidth / WORLD.w, (frame.clientHeight - top - bot) / ch) * 0.97, 0.05, 1);
  Object.assign(view, { k, x: (frame.clientWidth - WORLD.w * k) / 2, y: top + (frame.clientHeight - top - bot - ch * k) / 2 - CONTENT.y0 * k });
  apply(anim);
}
function zoomTo(x0, y0, x1, y1, anim = true) {
  const top = toolsH();
  const k = clamp(Math.min(frame.clientWidth / (x1 - x0), (frame.clientHeight - top) / (y1 - y0)), KMIN(), 1);
  setView({ k, x: (frame.clientWidth - (x1 - x0) * k) / 2 - x0 * k, y: top + (frame.clientHeight - top - (y1 - y0) * k) / 2 - y0 * k }, anim);
}
function zoomAt(f, cx, cy) {
  const k = clamp(view.k * f, KMIN(), 1.6);
  const r = k / view.k;
  setView({ k, x: cx - (cx - view.x) * r, y: cy - (cy - view.y) * r });
}

// 拖曳：在地圖上任何地方按下都能拖（包括 ◇ 和問句上）。移動超過 5 px 才算拖曳，
// 算拖曳後放開不會觸發點擊；地圖上的字不能反白（反白只留給展開面板裡的說明）。
let drag = null, dragged = false;
const pointers = new Map();
const DRAG_PX = 5;
frame.addEventListener('pointerdown', (e) => {
  intro.hidden = true;
  if (e.button > 0 || e.target.closest('a,summary,input,.nx-panel,.nx-tools,.nx-casebar')) return;
  if (e.pointerType === 'mouse') e.preventDefault();
  const sel = getSelection();
  if (sel && !sel.isCollapsed) sel.removeAllRanges();
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  dragged = false;
  drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, on: false };
});
frame.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  const prev = pointers.get(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)[1];
    const d0 = Math.hypot(prev.x - other.x, prev.y - other.y), d1 = Math.hypot(a.x - b.x, a.y - b.y);
    const r = frame.getBoundingClientRect();
    if (d0 > 0) zoomAt(d1 / d0, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
    drag = null; dragged = true;
    return;
  }
  if (!drag) return;
  if (!drag.on) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_PX) return;
    drag.on = true; dragged = true;
    frame.setPointerCapture(e.pointerId);
    frame.classList.add('is-dragging');
  }
  setView({ x: drag.vx + e.clientX - drag.x, y: drag.vy + e.clientY - drag.y });
});
// 拖過之後的那一下點擊不算（不然放開在 ◇ 上會順便展開它）
frame.addEventListener('click', (e) => { if (dragged) { e.stopPropagation(); e.preventDefault(); dragged = false; } }, true);
const up = (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size === 0) { drag = null; frame.classList.remove('is-dragging'); }
  // 雙指縮放後放開一指：剩下那一指接著拖，不用重新按
  else if (pointers.size === 1) { const [p] = [...pointers.values()]; drag = { x: p.x, y: p.y, vx: view.x, vy: view.y, on: true }; }
  if (frame.hasPointerCapture?.(e.pointerId)) frame.releasePointerCapture(e.pointerId);
};
frame.addEventListener('pointerup', up);
frame.addEventListener('pointercancel', up);
let padUntil = 0;
frame.addEventListener('wheel', (e) => {
  if (e.target.closest('.nx-panel,.nx-casebar,.nx-tools')) return;
  e.preventDefault();
  intro.hidden = true;
  const r = frame.getBoundingClientRect();
  // 觸控板：小量、帶小數或有橫向位移的滾動，之後 400 ms 內一律當平移（快速一滑不會突然變縮放）
  const now = performance.now();
  if (e.deltaX || !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 40) padUntil = now + 400;
  const wheelZoom = e.deltaMode !== 0 || (now > padUntil && Math.abs(e.deltaY) >= 40);
  const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  if (e.ctrlKey || wheelZoom) zoomAt(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)), e.clientX - r.left, e.clientY - r.top);
  else setView({ x: view.x - e.deltaX, y: view.y - e.deltaY });
}, { passive: false });

// ── 工具列（浮在左上）────────────────────────────
const tools = h('div', { class: 'nx-tools' });
const introClose = h('button', { class: 'text-action nx-introx', type: 'button', 'aria-label': '收起說明', onclick: () => { intro.hidden = true; startView(); } }, '×');
// 開場：先一句話講整張圖，再給三步故事（每步把視野移到那一段），也可以直接從一個案例開始
const LANE_NAME = { A: '人聲', B: '伴奏', C: '會合與輸出', D: '測量', E: '事件' };
const story = [
  ['人聲從手機進主機、寫進時間軸', () => goStory(0)],
  ['量出晚多少，提前讀回來', () => goStory(1)],
  ['和伴奏會合，送給聽眾和錄音', () => goStory(2)],
];
// 每一步分成一到兩段視野，各段都停在能看到這段結果的地方；底下一行接到下一段
// box：[左邊 ◇, 往左留白, 右邊 ◇, 往右留白, 上緣 y, 下緣 y]；m：手機版停在哪顆 ◇
const stops = [
  { s: 0, t: '收音、送出、收包', box: ['A1', -220, 'A9', 240, Y.a - 260, Y.a + 400], ms: ['A1', 'A4', 'A6', 'A8'] },
  { s: 0, t: '寫進時間軸、補洞', box: ['A9', -120, 'A13', 320, Y.a - 260, Y.a + 400], ms: ['A9', 'A11', 'A13'] },
  { s: 1, t: '先用提示音量晚多少；下方的備援估算一直在算', box: ['D12', -90, 'D5', 300, Y.d - 210, Y.d12 + 250], ms: ['D1', 'D3', 'D5', 'D12'] },
  { s: 1, t: '接著比對歌曲；再決定哪個值能控制混音', box: ['D6', -120, 'D11', 300, Y.d - 210, Y.d + 260], ms: ['D6', 'D8', 'D10'] },
  { s: 1, t: '提前讀回來', box: ['A12', -60, 'A15', 300, Y.d + 60, Y.a + 400], ms: ['A13', 'A14'] },
  { s: 2, t: '和伴奏會合，送給聽眾和錄音', box: ['A14', -120, 'C5', 280, Y.a - 280, Y.b + 120], ms: ['A15', 'C0', 'C2', 'C3', 'C5', 'C6'] },
];
const intro = h('div', { class: 'nx-intro' },
  h('p', { class: 'nx-eyebrow' }, '機制圖譜', introClose),
  h('p', { class: 'nx-title' }, '手機上的歌聲會晚到主機；Relay 量出晚多少，再把它對回伴奏'),
  h('p', { class: 'nx-sub' }, '每個 ◇ 是一個會影響聲音的判斷，從左往右照聲音經過的順序排：'),
  h('ol', { class: 'nx-story' }, story.map(([t, f], i) => h('li', {}, h('button', { class: `text-action${i === 0 ? ' is-first' : ''}`, type: 'button', onclick: f }, `${t} →`)))));
// 題目索引：37 題，依它所在的線分組；點了移到那顆 ◇，展開區先寫這一題
const qIndex = h('details', { class: 'nx-qidx' }, h('summary', {}, h('span', { class: 'nx-qw' }, '常見'), '問題', h('span', { class: 'nx-qw' }, `（${questions.length}）`)),
  h('div', { class: 'nx-qidx-b' }, Object.entries(LANE_NAME).map(([L, name]) => {
    const list = questions.filter((x) => x.node[0] === L);
    return list.length ? [h('p', { class: 'nx-qidx-k' }, name), h('ul', {}, list.map((x) => h('li', {}, h('button', { class: 'text-action', type: 'button', onclick: () => { qIndex.open = false; askQuestion(x.id); } }, x.q))))] : null;
  })));
function askQuestion(qid) {
  const x = questions.find((v) => v.id === qid);
  if (!x) return;
  quiet(() => { if (state.case) openCase(null); });
  state.q = qid;
  if (state.sel === x.node) { renderPanel(x.node); writeHash(true); }
  else select(x.node, true);
}
const caseMenu = h('select', { class: 'nx-casesel', 'aria-label': '看案例：第 43 包', onchange: (e) => openCase(e.target.value || null, true) },
  h('option', { value: '' }, '看案例：第 43 包'), cases.map((c) => h('option', { value: c.id }, c.t)));
const caseSel = h('div', { class: 'nx-casepick' }, h('span', { class: 'nx-ck' }, '看案例：第 43 包'),
  cases.map((c) => h('button', { class: 'text-action', type: 'button', 'data-case': c.id, 'aria-pressed': 'false', onclick: () => openCase(state.case?.id === c.id ? null : c.id, true) }, c.t)), caseMenu);
const zoomBar = h('p', { class: 'nx-zoom' },
  h('button', { class: 'text-action', type: 'button', 'aria-label': '縮小', onclick: () => zoomAt(1 / 1.3, frame.clientWidth / 2, frame.clientHeight / 2) }, '－'),
  h('button', { class: 'text-action', type: 'button', onclick: () => { state.ret = null; select(null, true); endStory(); fit(); } }, '全圖'),
  h('button', { class: 'text-action', type: 'button', 'aria-label': '放大', onclick: () => zoomAt(1.3, frame.clientWidth / 2, frame.clientHeight / 2) }, '＋'));
tools.append(intro, h('div', { class: 'nx-toolrow' }, caseSel, qIndex, zoomBar));
const casebar = h('div', { class: 'nx-casebar', hidden: '' });
const storybar = h('p', { class: 'nx-storybar', hidden: '' });
const legend = h('p', { class: 'nx-legend' },
  h('span', { class: 'lg-hint' }, matchMedia('(max-width: 699px)').matches ? '沿線拖曳；點 ◇ 展開' : '拖曳移動、滾輪縮放；點 ◇ 在原地展開'),
  h('span', { class: 'lg k-drop' }, '這一份不用'), h('span', { class: 'lg k-hold' }, '先留著'), h('span', { class: 'lg k-on' }, '換方式繼續'), h('span', { class: 'lg k-hole' }, '時間軸留洞'),
  h('span', { class: 'lg lg-tier' }, '大 ◇ 主要判斷・小 ◇ 保護或只判一次'));
const panel = h('article', { class: 'nx-panel', hidden: '', 'aria-live': 'polite' });
// 展開的 ◇ 被拖出畫面時，說明會先藏起來；這一行保證還找得到回去和收起
const awayBack = h('button', { class: 'text-action', type: 'button', onclick: () => { const id = state.sel; const r = state.ret; state.sel = null; select(id); state.ret = r; } }, '');
const awayBar = h('p', { class: 'nx-away', hidden: '' }, awayBack, h('button', { class: 'text-action', type: 'button', onclick: () => select(null, true) }, '收起'));
// 工具列、案例列、故事列後面墊一條底色：地圖拖到上方時，別段的字不會穿進來
const topBand = h('div', { class: 'nx-topband', 'aria-hidden': 'true' });
app.append(topBand, tools, casebar, storybar, legend, panel, awayBar);
const toolsH = () => tools.offsetTop + tools.offsetHeight + 12 + (casebar.hidden ? 0 : casebar.offsetHeight + 8) + (storybar.hidden ? 0 : storybar.offsetHeight + 4);

// ── 選取：原地展開 ───────────────────────────────
const state = { sel: null, case: null, step: 0, timer: null, stop: null, ret: null };
function toggle(id) { select(state.sel === id ? null : id, true); }
function anchorOf(id) {
  const n = P(id);
  const col = world.querySelector(`[data-col="${id}"]`);
  if (col) { const ex = col.querySelector('.nx-exits'); const o = off(ex); return { x: n.x, y: o.y + ex.offsetHeight + 18 }; }
  if (n.ev) return { x: n.x, y: n.y + 40 };
  return { x: n.x, y: n.y + 26 };
}
function select(id, user = false) {
  if (id) intro.hidden = true;
  if (state.timer) togglePlay();
  const prev = state.sel;
  // 在案例或故事裡展開 ◇：記下原本的視野，收起時回到那裡（案例停在原步驟）
  if (id && !prev && (state.case || state.stop != null)) state.ret = { ...view };
  if (!id || questions.find((x) => x.id === state.q)?.node !== id) state.q = null;
  state.sel = id;
  for (const b of world.querySelectorAll('.nx-dia')) { const on = b.dataset.node === id; b.classList.toggle('is-sel', on); b.setAttribute('aria-expanded', on ? 'true' : 'false'); }
  for (const c of world.querySelectorAll('.nx-col')) c.classList.toggle('is-sel', c.dataset.col === id);
  app.classList.toggle('has-sel', !!id);
  const near = id ? [nextOf(id, -1), nextOf(id, 1)] : [];
  for (const el of world.querySelectorAll('[data-col],[data-node]')) el.classList.toggle('is-near', near.includes(el.dataset.col || el.dataset.node));
  if (!id) {
    panel.hidden = true;
    awayBar.hidden = true;
    drawStems();
    if (user && state.ret) setView(state.ret, true);
    state.ret = null;
    if (user && prev) world.querySelector(`[data-node="${prev}"]`)?.focus({ preventScroll: true });
    writeHash(user);
    return;
  }
  drawStems();
  renderPanel(id);
  // 地圖移到這顆 ◇：它在畫面左側三分之一，下方留給展開的說明
  const n = P(id);
  const k = Math.max(view.k, frame.clientWidth < 700 ? 0.86 : 1);
  const topLine = toolsH() + (n.d ? (id === 'A8' ? 40 : id === 'A6' ? 160 : 120) : 70);
  const sx = Math.min(frame.clientWidth * 0.3, 380);
  let vy = topLine - (id === 'A8' ? Y.a : n.y) * k;
  // 說明至少要有半個畫面：出口太長時，地圖再往上推，但 ◇ 本身不能推到工具列底下
  const a = anchorOf(id);
  const over = vy + a.y * k - frame.clientHeight * 0.5;
  if (over > 0) vy -= Math.min(over, vy + n.y * k - (toolsH() + 24));
  // 問句寫在 ◇ 上方時，整句都要露在工具列下面
  const q = world.querySelector(`[data-col="${id}"] .nx-q`);
  if (q) vy = Math.max(vy, toolsH() + 14 - off(q).y * k);
  setView({ k, x: sx - n.x * k, y: vy }, true);
  if (user) panel.querySelector('.nx-ph')?.focus({ preventScroll: true });
  writeHash(user);
}
function placePanel(anim) {
  if (!state.sel || panel.hidden) return;
  const a = anchorOf(state.sel);
  const W = frame.clientWidth, H = frame.clientHeight;
  const pw = Math.min(640, W - 24);
  const ax = view.x + a.x * view.k, ay = view.y + a.y * view.k;
  const left = clamp(ax - 46, 12, W - pw - 12);
  const top = clamp(ay, 60, H - 200);
  panel.classList.toggle('is-anim', !!anim && !reduced);
  // 拖到 ◇ 看不見時，說明一起收起來，免得指向不明
  const gone = ax < -20 || ax > W + 20 || ay < 0 || ay > H - 40;
  panel.classList.toggle('is-away', gone);
  awayBar.hidden = !gone;
  if (gone) awayBack.textContent = `← 回到 ${state.sel} ${P(state.sel).short || ''}`;
  panel.style.cssText = `left:${left}px;top:${top}px;width:${pw}px;max-height:${H - top - 12}px;--notch:${clamp(ax - left, 8, pw - 8)}px`;
}
// 這顆在總圖的第幾站；有對應的幕就連過去看動畫
function placeLine(id) {
  const at = placeOf(id);
  if (!at.scene) return '';
  return h('p', { class: 'nx-at' }, at.station ? h('span', {}, `總圖 ${at.station}`) : null,
    h('a', { href: withFrom(`story.html#${at.scene}`), 'aria-label': `在一次錄音看動畫：${at.title}` }, '看動畫 →'));
}
function renderPanel(id) {
  const n = P(id);
  const d = n.d;
  const kicker = n.ev ? `${n.id}　事件` : `${n.id}　${n.short}${n.kind ? '・' + n.kind : ''}`;
  const prevId = nextOf(id, -1), nextId = nextOf(id, 1);
  const navBtn = (to, dir) => to ? h('button', { class: 'text-action', type: 'button', onclick: () => select(to, true) }, dir < 0 ? `← ${P(to).short || to}` : `${P(to).short || to} →`) : h('span');
  const qs = questionsOf(id);
  const asked = qs.find((x) => x.id === state.q);
  const askBlock = asked ? h('div', { class: 'nx-ask', id: `q-${asked.id}` }, h('p', { class: 'nx-askk' }, '你選的問題'), h('p', { class: 'nx-askq' }, asked.q), h('p', { class: 'nx-aska' }, asked.a)) : null;
  const others = qs.filter((x) => x !== asked);
  const qList = others.length ? h('div', { class: 'nx-qs' }, h('p', { class: 'nx-qsk' }, asked ? '相關問題' : '常見問題'),
    others.map((x) => h('details', { class: 'nx-qd' }, h('summary', {}, x.q), h('p', {}, x.a)))) : null;
  const body = d ? [
    askBlock,
    // 從題目進來時，答案已經講了重點；這顆的導讀收起來，要看再點開
    asked ? h('details', { class: 'nx-leadd' }, h('summary', {}, '這裡在判斷什麼'), h('p', { class: 'nx-lead' }, d.lead)) : h('p', { class: 'nx-lead' }, d.lead),
    exitDetail(id),
    hasFigure(id) ? h('figure', { class: 'nx-fig' }, figure(id)) : null,
    d.close ? h('p', { class: 'nx-close' }, d.close) : null,
    qList,
    h('details', { class: 'nx-rules' }, h('summary', {}, '細節與判斷順序'), h('ol', {}, d.rules.map((r) => h('li', {}, r)))),
    h('details', { class: 'nx-src' }, h('summary', {}, `原始碼（清冊 ${d.clause}）`), h('ul', {}, d.src.map((x) => h('li', {}, h('a', { href: x.href, target: '_blank', rel: 'noopener' }, `${x.file}:${x.a}${x.b ? '-' + x.b : ''}`))))),
  ] : [
    askBlock,
    n.q ? h('p', { class: 'nx-pq' }, n.q) : null,
    h('ul', { class: 'nx-sklist' }, (n.sk.out || '').split(/；/.test(n.sk.out || '') ? '；' : '。').map((t) => t.trim()).filter(Boolean).map((t) => h('li', {}, t.replace(/。$/, '')))),
    qList,
    h('p', { class: 'nx-todo' }, `這裡還沒有詳細說明，內容取自判斷清單（清冊 ${n.sk.clause}）。`),
  ];
  panel.replaceChildren(
    h('div', { class: 'nx-phead' }, h('p', { class: 'nx-dk nx-ph', tabindex: '-1' }, kicker), h('button', { class: 'text-action', type: 'button', onclick: () => select(null, true) }, '收起')),
    placeLine(id),
    ...body.filter(Boolean),
    h('p', { class: 'nx-dnav' }, navBtn(prevId, -1), navBtn(nextId, 1)),
  );
  panel.hidden = false;
  panel.scrollTop = 0;
}

// ── 案例 ─────────────────────────────────────────
const exitWires = (key) => {
  const e = EXIT[key];
  const out = [key];
  if (e?.wire) out.push(e.wire);
  if (key === 'A5:main') out.push('seg:in');
  return out;
};
const cb = { name: h('p', { class: 'nx-cname' }), ticks: h('ol', { class: 'nx-ticks', 'aria-label': '時間' }), say: h('p', { class: 'nx-say', 'aria-live': 'polite' }), result: h('p', { class: 'nx-result' }) };
const cbPrev = h('button', { class: 'text-action', type: 'button', onclick: () => go(state.step - 1) }, '← 上一步');
const cbPlay = h('button', { class: 'text-action', type: 'button', onclick: () => togglePlay() }, '播放');
const cbNext = h('button', { class: 'text-action', type: 'button', onclick: () => go(state.step + 1) }, '下一步 →');
const cbPair = h('button', { class: 'text-action nx-pair', type: 'button', hidden: '' }, '');
casebar.append(cb.name, cb.ticks, cb.say, cb.result, h('p', { class: 'nx-cnav' }, cbPrev, cbPlay, cbNext, cbPair, h('button', { class: 'text-action', type: 'button', onclick: () => openCase(null, true) }, '關閉案例')));

function openCase(id, user = false) {
  if (state.timer) togglePlay();
  const c = cases.find((x) => x.id === id) || null;
  for (const b of caseSel.querySelectorAll('[data-case]')) b.setAttribute('aria-pressed', b.dataset.case === id ? 'true' : 'false');
  caseMenu.value = c ? c.id : '';
  if (!c) { closeCaseQuiet(); writeHash(user); return; }
  quiet(() => { if (state.sel) select(null); });
  endStory();
  state.case = c;
  state.step = 0;
  casebar.hidden = false;
  app.classList.add('has-case');
  casebar.style.top = `${tools.offsetTop + tools.offsetHeight + 2}px`;
  cb.ticks.replaceChildren(...c.steps.map((st, i) => h('li', {}, h('button', { type: 'button', class: 'nx-tick', onclick: () => go(i) },
    h('span', { class: 'nx-ms' }, `${st.ms} ms`), h('span', { class: 'nx-seq' }, st.seq == null ? '檢查' : `收到 ${st.seq}`)))));
  cb.name.textContent = c.t;
  const pair = c.pair || cases.find((x) => x.pair === c.id)?.id;
  cbPair.hidden = !pair;
  if (pair) { cbPair.textContent = `對照：${cases.find((x) => x.id === pair).t}`; cbPair.onclick = () => openCase(pair, true); }
  chips.clear(); chipLayer.replaceChildren();
  renderStep(true);
  if (frame.clientWidth >= 700) focusCase();
  writeHash(user);
}
function closeCaseQuiet() {
  state.case = null;
  casebar.hidden = true;
  app.classList.remove('has-case');
  paint([]);
  chips.clear(); chipLayer.replaceChildren();
  for (const b of caseSel.querySelectorAll('[data-case]')) b.setAttribute('aria-pressed', 'false');
  caseMenu.value = '';
}
function go(i) {
  if (!state.case) return;
  const n = clamp(i, 0, state.case.steps.length - 1);
  const jump = n < state.step || n > state.step + 1;
  state.step = n;
  if (jump) { chips.clear(); chipLayer.replaceChildren(); }
  renderStep(true, jump);
  writeHash(false);
}
function togglePlay() {
  if (state.timer) { clearInterval(state.timer); state.timer = null; cbPlay.textContent = '播放'; return; }
  if (!state.case) return;
  if (state.step >= state.case.steps.length - 1) go(0);
  cbPlay.textContent = '暫停';
  state.timer = setInterval(() => {
    if (!state.case || state.step >= state.case.steps.length - 1) { togglePlay(); return; }
    go(state.step + 1);
  }, 2600);
}
function renderStep(animate, rebuild = false) {
  const c = state.case;
  const st = c.steps[state.step];
  const last = state.step === c.steps.length - 1;
  [...cb.ticks.querySelectorAll('.nx-tick')].forEach((b, i) => { b.classList.toggle('is-on', i === state.step); b.classList.toggle('is-past', i < state.step); b.setAttribute('aria-current', i === state.step ? 'step' : 'false'); });
  cb.say.textContent = st.say;
  cb.result.textContent = last ? c.result : '';
  cb.result.hidden = !last;
  cbPrev.disabled = state.step === 0;
  cbNext.disabled = last;
  if (!state.timer) cbPlay.textContent = last ? '從頭播放' : '播放';
  paint(st.trips.flatMap((t) => t.path));
  // 籌碼：之前的步驟直接放好，這一步的沿線移動
  if (rebuild || (chips.size === 0 && state.step > 0)) for (let i = 0; i < state.step; i++) moveTrips(c.steps[i].trips, false);
  moveTrips(st.trips, animate);
  if (frame.clientWidth < 700) followStep(st);
}
function paint(keys) {
  world.querySelectorAll('.is-taken,.is-visit').forEach((e) => e.classList.remove('is-taken', 'is-visit'));
  const nodes = new Set(keys.map((k) => k.split(':')[0]));
  for (const id of nodes) world.querySelector(`[data-node="${id}"]`)?.classList.add('is-visit');
  for (const key of keys) {
    for (const w of exitWires(key)) (wireEls[w] || []).forEach((p) => p.isConnected && p.classList.add('is-taken'));
    world.querySelectorAll(`[data-exit="${key}"]`).forEach((e) => e.classList.add('is-taken'));
  }
}
function followStep(st) {
  const has = (a) => st.trips.some((t) => t.at === a || t.path.some((p) => p.startsWith(a === 'wait' ? 'A8:e0' : '\0')));
  const asks = st.trips.some((t) => t.path.includes('A8:side'));
  const at = has('lost') || has('A8') || has('wait') ? 'A8' : has('late') ? 'A7' : has('invalid') ? 'A9' : 'A11';
  const k = 0.72;
  // 請手機補送：看請求送到的地方（A4 右側的兩行說明）
  const cx = asks ? P('A4').x + 200 : P(at).x;
  setView({ k, x: frame.clientWidth / 2 - cx * k, y: toolsH() + 110 - Y.a * k }, true);
}

// 籌碼位置與沿線路徑（世界座標）
const chips = new Map();
const slotX = (seq) => P('A12').x + 110 + (seq - 41) * 30;
function restPoint(seq, at) {
  const a8 = P('A8');
  if (at === 'out') return [slotX(seq), Y.a];
  if (at === 'A8') { const held = [...chips.entries()].filter(([q, c]) => c.at === 'A8' && q < seq).length; return [a8.x + 36 + held * 30, a8.y - 24]; }
  const exitPos = (key) => { const li = world.querySelector(`[data-exit="${key}"]`); const o = off(li); return [o.x - 32, o.y + 11]; };
  if (at === 'lost') return exitPos('A8:e1');
  if (at === 'late') return exitPos('A7:e0');
  if (at === 'invalid') return exitPos('A9:e0');
  return null;
}
function routeOf(trip, end) {
  const x = (id) => P(id).x;
  const a8 = P('A8');
  const fromA8 = trip.path[0].startsWith('A8');
  let d = fromA8 ? `M${a8.x} ${a8.y}` : `M${x('A5') - 70} ${Y.a}`;
  for (const key of trip.path) {
    // 籌碼沿著出口定義的那段線走
    const w = EXIT[key]?.wire;
    if (w === 'A6:spur') d += A6_SPUR(false).replace(/^M/, 'L');
    else if (w === 'A7:main') d += `L${a8.x - 70} ${Y.a}C${a8.x - 10} ${Y.a} ${a8.x} ${Y.a + 20} ${a8.x} ${a8.y}`;
    else if (w === 'A8:up') d += `C${a8.x + 120} ${a8.y} ${x('A9') - 90} ${Y.a} ${x('A9') - 40} ${Y.a}`;
    else if (w?.startsWith('seg:') && P(EXIT[key].node).x <= end[0] + 1) d += `L${x(EXIT[key].node)} ${Y.a}`;
  }
  d += `L${end[0]} ${end[1]}`;
  return d;
}
function moveTrips(trips, animate) {
  for (const t of trips) {
    if (t.at == null) continue;
    let chip = chips.get(t.seq)?.el;
    if (!chip) { chip = h('span', { class: `nx-chip${t.seq === 43 ? ' is-43' : ''}` }, String(t.seq)); chipLayer.append(chip); }
    chips.set(t.seq, { el: chip, at: t.at });
    const end = restPoint(t.seq, t.at);
    const bad = ['lost', 'late', 'invalid'].includes(t.at);
    chip.classList.toggle('is-bad', bad);
    chip.classList.toggle('is-loss', bad && state.case?.loss === t.seq);
    chip.getAnimations().forEach((a) => a.cancel());
    chip.style.offsetPath = 'none';
    chip.style.transform = `translate(${end[0]}px, ${end[1]}px) translate(-50%, -50%)`;
    if (!animate || reduced || !CSS.supports('offset-path', 'path("M0 0")') || t.at === 'lost') continue;
    const d = routeOf(t, end);
    chip.style.transform = 'translate(-50%, -50%)';
    chip.style.offsetPath = `path("${d}")`;
    chip.style.offsetRotate = '0deg';
    chip.style.offsetDistance = '100%';
    chip.animate([{ offsetDistance: '0%', opacity: 0.3 }, { offsetDistance: '100%', opacity: 1 }], { duration: 1500, easing: 'cubic-bezier(.4,0,.2,1)' });
  }
  // 時間軸上已寫的槽：缺的那一號畫成空槽
  chipLayer.querySelectorAll('.nx-slot').forEach((e) => e.remove());
  const written = [...chips.entries()].filter(([, c]) => c.at === 'out').map(([q]) => q);
  if (written.length) {
    const max = Math.max(...written);
    for (let q = 41; q < max; q++) if (!written.includes(q)) {
      // 洞後那包寫入時 A13 已經補上：聽得到補的聲音，紀錄上仍是缺口
      const filled = state.case?.steps.slice(0, state.step + 1).some((st) => st.trips.some((t) => t.path.includes('A13:e0')));
      chipLayer.append(h('span', { class: `nx-slot${filled ? ' is-filled' : ''}`, title: filled ? '已補音：聽得到，紀錄上仍是缺口' : '缺口', style: `transform:translate(${slotX(q)}px, ${Y.a}px) translate(-50%, -50%)` }, filled ? '補' : '洞'));
    }
  }
}
// 手機一次只看得清兩三顆：每段拆成幾個停點，倍率維持 0.85
const isNarrow = () => frame.clientWidth < 700;
const stopList = () => stopListFor(isNarrow());
const stopListFor = (narrow) => narrow
  ? stops.flatMap((st) => st.ms.map((m, j) => ({ ...st, m, part: [j + 1, st.ms.length] })))
  : stops.map((st) => ({ ...st, part: null }));
function goStory(n) { goStop(stopList().findIndex((x) => x.s === n)); }
function goStop(i) {
  const list = stopList();
  const st = list[i];
  const keep = intro.contains(document.activeElement) || storybar.contains(document.activeElement);
  const back = state.stop != null && i < state.stop;
  intro.hidden = true;
  quiet(() => { if (state.case) openCase(null); select(null); });
  writeHash(true);
  state.stop = i;
  state.stopNarrow = isNarrow();
  renderStorybar();
  // 換段會重建按鈕：鍵盤焦點留在同一個方向的按鈕上
  if (keep) ((back && storybar.querySelector('.nx-sb-prev')) || storybar.querySelector('.nx-sb-next') || storybar.querySelector('.nx-sb-x')).focus({ preventScroll: true });
  // 這一段以外的 ◇ 和說明淡下去，讀者知道這一段看哪裡
  const [a, da, b, db, y0, y1] = st.box;
  const x0 = P(a).x + da, x1 = P(b).x + db;
  app.classList.add('in-story');
  for (const el of world.querySelectorAll('[data-col],.nx-dia,.nx-flow[data-of]')) {
    const n = P(el.dataset.col || el.dataset.node || el.dataset.of);
    el.classList.toggle('is-out', !(n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1));
  }
  if (isNarrow()) {
    const k = 0.85, n = P(st.m);
    setView({ k, x: 16 - (n.x - 130) * k, y: toolsH() + 120 - n.y * k }, true);
  } else {
    zoomTo(x0, y0, x1, y1);
  }
}
function renderStorybar() {
  const i = state.stop;
  if (i == null) { storybar.hidden = true; return; }
  const list = stopList();
  const st = list[i], next = list[i + 1];
  const mine = stops.filter((x) => x.s === st.s);
  const seg = mine.findIndex((x) => x.t === st.t);
  const part = !st.part && mine.length > 1 ? `（${seg + 1}／${mine.length}）` : '';
  const sub = st.part && st.part[1] > 1 ? ` ${st.part[0]}/${st.part[1]}` : '';
  storybar.style.top = `${tools.offsetTop + tools.offsetHeight + 2}px`;
  const nextLabel = !next ? '' : next.t === st.t ? '下一處' : `下一段：${next.t}`;
  storybar.replaceChildren(...[
    h('span', { class: 'nx-sb-now' }, `${st.t}${part}${sub}`),
    i > 0 ? h('button', { class: 'text-action nx-sb-prev', type: 'button', 'aria-label': '上一段', onclick: () => goStop(i - 1) }, '←') : null,
    next ? h('button', { class: 'text-action nx-sb-next', type: 'button', onclick: () => goStop(i + 1) }, `${nextLabel} →`)
      : h('span', { class: 'nx-sb-end' }, '到終點了。點任一個 ◇ 看說明，或從工具列看案例'),
    h('button', { class: 'text-action nx-sb-x', type: 'button', 'aria-label': '關閉導覽', onclick: () => endStory() }, '×')].filter(Boolean));
  storybar.hidden = false;
}
function endStory() { state.stop = null; storybar.hidden = true; app.classList.remove('in-story'); farCheck(); }
// 剛進來：桌機看全圖；手機的全圖太小讀不到，直接停在 A1，沿線拖曳
function startView(anim = true) {
  if (frame.clientWidth < 700) {
    const k = 0.85;
    setView({ k, x: 16 - (P('A1').x - 130) * k, y: toolsH() + 150 - Y.a * k }, anim);
  } else fit(anim);
}
// 案例：把等待、判失、留洞、補音放在同一個畫面（A5 到時間軸上的洞）
function focusCase() {
  // 上方是案例列，扣掉它的高度；範圍到 A13 的出口清單
  const top = casebar.offsetTop + casebar.offsetHeight + 8;
  const asks = state.case?.steps.some((st) => st.trips.some((t) => t.path.includes('A8:side')));
  const x0 = asks ? P('A4').x - 60 : P('A5').x - 110, x1 = P('A13').x + 230, y0 = Y.a - 180, y1 = Y.a + (asks ? 400 : 320);
  const k = clamp(Math.min(frame.clientWidth / (x1 - x0), (frame.clientHeight - top - 36) / (y1 - y0)), KMIN(), 1);
  setView({ k, x: (frame.clientWidth - (x1 - x0) * k) / 2 - x0 * k, y: top - y0 * k }, true);
}

// ── 網址 ─────────────────────────────────────────
// 內部切換（開案例前先收起 ◇ 之類）不寫網址，免得蓋掉上一筆；做完再寫一次，返回才回得到原本的畫面
let quietly = 0;
function quiet(fn) { quietly++; try { fn(); } finally { quietly--; } }
function writeHash(push) {
  if (quietly) return;
  const parts = [];
  if (state.sel) parts.push(state.q && questions.find((x) => x.id === state.q)?.node === state.sel ? state.q : state.sel);
  if (state.case) parts.push(`case=${state.case.id}`, `step=${state.step}`);
  const hash = parts.length ? '#' + parts.join('&') : '';
  if (hash === location.hash || (!hash && !location.hash)) return;
  history[push ? 'pushState' : 'replaceState'](null, '', location.pathname + location.search + hash);
}
function readHash() {
  const raw = decodeURIComponent(location.hash.slice(1));
  const parts = raw.split('&').filter(Boolean);
  const kv = Object.fromEntries(parts.filter((p) => p.includes('=')).map((p) => p.split('=')));
  let sel = parts.find((p) => !p.includes('=') && NODES[p]);
  // 舊網址：題號（#cap-gap）或機制編號（#E06）→ 它解釋的那顆 ◇，展開區先寫這一題
  const legacy = !sel && parts.map(legacyTarget).find(Boolean);
  if (legacy) sel = legacy.node;
  if (kv.case && cases.some((c) => c.id === kv.case)) {
    if (state.case?.id !== kv.case) openCase(kv.case);
    const n = Number.parseInt(kv.step, 10);
    if (Number.isFinite(n) && n !== state.step) { state.step = clamp(n, 0, state.case.steps.length - 1); chips.clear(); chipLayer.replaceChildren(); renderStep(false, true); }
    writeHash(false);
  } else if (state.case) closeCaseQuiet();
  const q = legacy?.q || null;   // 網址沒寫題號，就是單純看這顆 ◇
  if (!sel) { if (state.sel) select(null); }
  else if (state.sel !== sel) { state.q = q; select(sel); }
  else if (state.q !== q) { state.q = q; renderPanel(sel); }
  if (legacy) writeHash(false); // 機制編號統一寫成題號
}
addEventListener('popstate', readHash);

// ── 鍵盤 ─────────────────────────────────────────
addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest?.('input,textarea,select')) return;
  if (e.key === 'Escape') { if (state.sel) select(null, true); else if (state.case) openCase(null, true); return; }
  if (state.sel && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { const t = nextOf(state.sel, e.key === 'ArrowRight' ? 1 : -1); if (t) { e.preventDefault(); select(t, true); } return; }
  if (state.case && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); go(state.step + (e.key === 'ArrowRight' ? 1 : -1)); return; }
  if (e.target === frame || e.target === document.body) {
    if (e.key === '+' || e.key === '=') zoomAt(1.25, frame.clientWidth / 2, frame.clientHeight / 2);
    if (e.key === '-') zoomAt(0.8, frame.clientWidth / 2, frame.clientHeight / 2);
    if (e.key === '0') fit();
  }
});

// ── 開始 ─────────────────────────────────────────
drawStatic();
drawLabels();
drawNodes();
drawStems();
startView(false);
readHash();
document.fonts?.ready.then(() => { drawStems(); placePanel(); });
new ResizeObserver(() => {
  // 跨過手機／桌機寬度時，故事停點的編法不同：換成同一段的第一處
  if (state.stop != null && state.stopNarrow !== isNarrow()) {
    const t = stops.find((x) => x.t === stopListFor(state.stopNarrow)[state.stop]?.t)?.t;
    goStop(Math.max(0, stopList().findIndex((x) => x.t === t)));
    return;
  }
  if (!state.sel && !state.case && state.stop == null) startView(false); else placePanel();
}).observe(frame);
