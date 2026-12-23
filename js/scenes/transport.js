// 2 傳送：封包從手機到主機。同一個模擬時間 τ 貫穿五幕：
// t1 出發（序號＋位置）→ t2 晚到、插隊、先等 600 ms → t3 掉包、請重送、補到 → t4 來不及、接著唱 → t5 拆包、回到位置
import { el, g, set, poly, bracket, capsule, wavePath } from '../lib/svg.js';
import { lerp, step, clamp, seg, keys } from '../lib/motion.js';
import { label, setLabel, phoneGlyph, hostGlyph, Strip, n0 } from './common.js';

// ── 模擬（教學設定，數字取自 Relay 常數）──
const PKT = 0.02;                // 20 ms 一包
const FLIGHT = 0.08;             // 一般飛行時間（教學）
const SEQ0 = 135;                // 畫面上的序號從 #135 開始；#145 是「這一拍」的第一包
const PREBUFFER = 0.6;           // LIVE_PREBUFFER_MS
const READ0 = PREBUFFER + FLIGHT;   // 第一包到了、再等 600 ms 才開始讀
const HEADROOM = 0.06;           // 離播出不到 60 ms 就不等補送
const LATE = 40;                 // t2：這一包晚到 100 ms，被後面四包超車
const LOST1 = 64;                // t3：掉了、補到
const LOST2 = [84, 85];          // t4：連掉兩包（40 ms），補送太晚
const REQ_TRIP = 0.04;           // 請求從主機回到手機
const jitter = (k) => (k === LATE ? 0.1 : 0.004 * ((k * 37) % 4));
const sendAt = (k) => k * PKT;
const arriveAt = (k) => sendAt(k) + FLIGHT + jitter(k);
const lostAt = (k) => sendAt(k) + FLIGHT * 0.5;        // 在路上消失的時刻（半路）
const isLost = (k) => k === LOST1 || LOST2.includes(k);
// 補送：偵測（下一包到）→ 請求回到手機 → 重送
const detectAt = (k) => arriveAt(k === LOST1 ? LOST1 + 1 : LOST2[1] + 1);
const resendAt = (k) => detectAt(k) + REQ_TRIP + (k === LOST2[1] ? PKT : 0);
const resendFlight = (k) => (k === LOST1 ? FLIGHT : 0.62);
const resendArrive = (k) => resendAt(k) + resendFlight(k);
const readSlot = (tau) => (tau - READ0) / PKT;          // 讀頭在第幾格
const concealAt = (k) => READ0 + k * PKT - HEADROOM;    // 這一格離播出剩 60 ms 的時刻
const TAU = { t1: [0, 0.25], t2: [0.25, 1.2], t3: [1.2, 1.62] };
const t4tau = (q) => keys(q, [[0, 1.62], [0.32, 1.92], [0.46, 2.26], [0.7, 2.52], [1, 2.52]]);

export function create(svg, { L, replay, defs, fs }) {
  const { W, portrait } = L;
  const f = portrait ? 1.45 : 1;
  const X = portrait ? 34 : 70; const WW = W - 2 * X;
  const laneY = portrait ? 120 : 120;
  const phoneX = X + 22 * f; const hostX = X + WW - 26 * f;
  const laneA = phoneX + 34 * f + (portrait ? 14 : 0); const laneB = hostX - 40 * f - (portrait ? 16 : 0);
  const PW = portrait ? 64 : 60; const PH = portrait ? 30 : 26;
  const VIS = 48; const HEAD = 14;                  // 畫面上 48 格；讀頭在第 14 格
  const sw = WW / VIS; const rowY = portrait ? 290 : 262; const rowH = portrait ? 46 : 40;
  const xr = X + HEAD * sw;
  const panelY = portrait ? 430 : 410; const panelH = portrait ? 126 : 150;

  const root = g({}); svg.append(root);
  const lane = el('line', { class: 's-line', 'stroke-width': 1.5, x1: laneA - 20, x2: laneB + 20, y1: laneY, y2: laneY }); root.append(lane);
  const phone = phoneGlyph(root, phoneX, laneY, f * 0.9);
  const host = hostGlyph(root, hostX, laneY, f * 0.9);
  label(root, phoneX, laneY + 46 * f, '手機', { size: fs(13), cls: 'lbl-muted', anchor: 'middle' });
  label(root, hostX, laneY + 46 * f, '主機', { size: fs(13), cls: 'lbl-muted', anchor: 'middle' });

  // 時間軸格子
  const row = g({}); root.append(row);
  const rowLblY = rowY - Math.max(44, 28 + fs(12));   // 留出「此例預留」那一行的高度
  const rowLbl = label(root, X, rowLblY, '主機按位置排列，每格 20 ms', { size: fs(13), cls: 'lbl' });
  const slots = []; for (let k = 0; k < VIS + 2; k++) { const r = el('rect', { rx: 2 }); row.append(r); slots.push(r); }
  const slotMark = []; for (let k = 0; k < 4; k++) { const r = el('rect', { rx: 2, fill: 'none', 'stroke-width': 1.6 }); row.append(r); slotMark.push(r); }
  const zone60 = el('rect', { class: 'f-layer2' }); root.insertBefore(zone60, row);
  const readHead = el('line', { class: 's-ink', 'stroke-width': 2 }); root.append(readHead);
  const readLbl = label(root, xr, rowY + rowH + 22, '混音從這裡讀', { size: fs(12), cls: 'lbl-strong', anchor: 'middle' });
  const preBr = el('path', { class: 's-ink3', fill: 'none', 'stroke-width': 1.2 }); root.append(preBr);
  const preLbl = label(root, 0, 0, '', { size: fs(12), cls: 'lbl-muted', anchor: 'middle' });
  const z60Lbl = label(root, 0, 0, '', { size: fs(12), cls: 'lbl', anchor: 'start', halo: true });
  const slotNote = label(root, 0, 0, '', { size: fs(12), cls: 'lbl', anchor: 'middle', halo: true });
  const slotLead = el('path', { class: 's-ink3', fill: 'none', 'stroke-width': 1 }); root.append(slotLead);

  // 飛行中的封包
  const pool = []; for (let k = 0; k < 16; k++) {
    const gp = g({}); const body = el('path', {}); const txt = label(gp, 0, 0, '', { size: fs(11), cls: 'lbl-strong', anchor: 'middle', mono: true });
    txt.style.fill = 'var(--bg)'; // 字壓在來源色上：兩種主題都用底色字
    gp.prepend(body); root.append(gp); pool.push({ gp, body, txt });
  }
  // t1 的說明框
  const call = g({}); root.append(call);
  const callLead = el('path', { class: 's-ink3', fill: 'none', 'stroke-width': 1 }); call.append(callLead);
  const callA = label(call, 0, 0, '', { size: fs(13), cls: 'lbl-strong' });
  const callB = label(call, 0, 0, '', { size: fs(13), cls: 'lbl' });
  const callC = label(call, 0, 0, '', { size: fs(12), cls: 'lbl-muted' });
  const posLbls = []; for (let k = 0; k < 8; k++) posLbls.push(label(root, 0, 0, '', { size: fs(11), cls: 'lbl-muted', anchor: 'middle', mono: true }));

  // t1：一個封包裡有什麼
  const anat = g({}); root.append(anat);
  const anatR = [0, 1, 2].map((k) => { const r = el('rect', { rx: 3, 'stroke-width': 1.4 }); anat.append(r); return r; });
  const anatA = [0, 1, 2].map(() => label(anat, 0, 0, '', { size: fs(13), cls: 'lbl-strong', anchor: 'middle' }));
  const anatB = [0, 1, 2].map(() => label(anat, 0, 0, '', { size: fs(12), cls: 'lbl-muted', anchor: 'middle' }));
  const anatT = label(anat, 0, 0, '', { size: fs(13), cls: 'lbl' });
  // 重送請求（指令：箭頭）
  const req = el('path', { class: 's-ink2', fill: 'none', 'stroke-width': 1.5, 'marker-end': defs.arrow }); root.append(req);
  const reqLbl = label(root, 0, 0, '', { size: fs(12), cls: 'lbl', anchor: 'middle', halo: true });
  const lostMark = el('path', { class: 's-loss', fill: 'none', 'stroke-width': 1.6, 'stroke-dasharray': '3 3' }); root.append(lostMark);
  const lostLbl = label(root, 0, 0, '', { size: fs(12), cls: 'lbl', anchor: 'middle', halo: true });
  const hostNote = label(root, 0, 0, '', { size: fs(12), cls: 'lbl', anchor: 'end', halo: true });

  // 補送額度
  const tokG = g({}); root.append(tokG);
  const toks = []; for (let k = 0; k < 25; k++) { const c = el('circle', { r: portrait ? 6 : 5, 'stroke-width': 1.4 }); tokG.append(c); toks.push(c); }
  const tokA = label(tokG, 0, 0, '補送額度：每秒補充 25 次', { size: fs(13), cls: 'lbl' });
  const tokB = label(tokG, 0, 0, '空心的 5 個留給新缺口，重試不能用', { size: fs(12), cls: 'lbl-muted' });
  const tokC = label(tokG, 0, 0, '用掉的變成小點 · 同一個洞最多請 2 次', { size: fs(12), cls: 'lbl-muted' });

  // 下方面板：t4 的補值放大、t5 的展開
  const panel = g({}); root.append(panel);
  const pFrame = el('rect', { class: 's-line', fill: 'none', 'stroke-width': 1, rx: 4 }); panel.append(pFrame);
  const proj = el('path', { class: 's-ink3', fill: 'none', 'stroke-width': 1, 'stroke-dasharray': '3 4' }); root.append(proj);
  const cv = replay.conceal; const cw = cv.windowMs;
  const cOrig = el('path', { class: 's-ink', fill: 'none', 'stroke-width': 1.2, 'stroke-dasharray': '3 3' });
  const cConc = el('path', { class: 'f-voice' });
  const cGap = el('rect', { fill: defs.hatchVoice });
  const cGapEdge = el('path', { class: 's-ink3', fill: 'none', 'stroke-width': 1 });
  panel.append(cConc, cGap, cOrig, cGapEdge);
  const pA = label(panel, 0, 0, '', { size: fs(13), cls: 'lbl-strong' });
  const pB = label(panel, 0, 0, '', { size: fs(12), cls: 'lbl-muted' });
  const pC = label(panel, 0, 0, '', { size: fs(12), cls: 'lbl', anchor: 'middle', halo: true });
  const strip = new Strip(panel, replay.visual.voice, { cls: 'f-voice' });
  const unTicks = el('path', { class: 's-line', fill: 'none', 'stroke-width': 1 }); panel.append(unTicks);
  const unGap = el('rect', { fill: defs.hatchVoice }); panel.append(unGap);
  const unGapEdge = el('rect', { class: 's-voice', fill: 'none', 'stroke-width': 1.2 }); panel.append(unGapEdge);

  const hide = (...a) => a.forEach((e) => { e.style.opacity = 0; });
  const show = (e, o = 1) => { e.style.opacity = o; };

  function slotX(k, tau) { return xr + (k - Math.max(0, readSlot(tau))) * sw; }
  // 封包 k 在 τ 的狀態
  function slotState(k, tau) {
    if (LOST2.includes(k) && tau >= concealAt(k)) return 'concealed';
    if (isLost(k)) {
      if (k === LOST1 && tau >= resendArrive(k) + 0.04) return 'resent';
      return 'missing';
    }
    return tau >= arriveAt(k) + 0.04 ? 'arrived' : 'missing';
  }

  function drawPackets(tau, rowOn, { labels = false, hero = -1 } = {}) {
    let n = 0;
    const put = (x, y, w, h, k, cls, o = 1, txt = true) => {
      const p = pool[n++]; if (!p) return;
      set(p.body, { d: capsule(x - w / 2, y - h / 2, w, h), class: cls });
      setLabel(p.txt, x, y + 4, txt && w > 40 ? `#${SEQ0 + k}` : '');
      p.gp.style.opacity = o;
    };
    const kMax = Math.floor(tau / PKT);
    for (let k = Math.max(0, kMax - 40); k <= kMax; k++) {
      const s = sendAt(k); let a = arriveAt(k);
      const lost = isLost(k);
      if (tau < s) continue;
      if (lost && tau >= lostAt(k)) continue;          // 消失（標記另外畫）
      if (tau < a) {
        const x = lerp(laneA, laneB, (tau - s) / (a - s));
        put(x, laneY, PW, PH, k, k === hero ? 'f-voice s-ink' : 'f-voice', 1);
        if (labels && n - 1 < posLbls.length) { const lb = posLbls[n - 1]; setLabel(lb, x, laneY + PH / 2 + 18, n0((SEQ0 + k) * 960)); show(lb, portrait ? 0 : 0.9); }
        continue;
      }
      // 抵達後：落進格子（或 t1 時收進主機）
      const m = seg(tau, a, a + 0.04);
      if (m >= 1) continue;
      if (rowOn > 0) {
        const sx = slotX(k, tau) + sw / 2;
        put(lerp(laneB, sx, m), lerp(laneY, rowY + rowH / 2, m), lerp(PW, sw - 2, m), lerp(PH, rowH, m), k, 'f-voice', 1, m < 0.5);
      } else put(lerp(laneB, hostX, m), laneY, lerp(PW, 4, m), lerp(PH, 4, m), k, 'f-voice', 1 - m * 0.5, m < 0.3);
    }
    // 補送中的封包（外框標示）
    for (const k of [LOST1, ...LOST2]) {
      const s = resendAt(k); const a = resendArrive(k);
      if (tau < s || tau >= a + 0.04) continue;
      if (tau < a) { put(lerp(laneA, laneB, (tau - s) / (a - s)), laneY, PW, PH, k, 'f-voice s-ink', 1); continue; }
      const m = seg(tau, a, a + 0.04);
      if (k === LOST1) put(lerp(laneB, slotX(k, tau) + sw / 2, m), lerp(laneY, rowY + rowH / 2, m), lerp(PW, sw - 2, m), lerp(PH, rowH, m), k, 'f-voice s-ink', 1, m < 0.5);
      else put(laneB - m * 16, laneY - m * 44, PW, PH, k, 'f-ink4', 1 - m * 0.8);   // 太晚：被丟掉，往上彈開
    }
    for (; n < pool.length; n++) pool[n].gp.style.opacity = 0;
  }

  function drawRow(tau, reveal) {
    show(row, reveal > 0 ? 1 : 0);
    const r = Math.max(0, readSlot(tau));
    const k0 = Math.floor(r) - HEAD - 1;
    const kMaxArrived = Math.max(...Array.from({ length: 60 }, (_, j) => Math.floor(tau / PKT) - j).filter((k) => k >= 0 && tau >= arriveAt(k)), -1);
    slots.forEach((rect, j) => {
      const k = k0 + j;
      const x = slotX(k, tau);
      if (k < 0 || k > kMaxArrived || x < X - 1 || x > X + WW) { rect.style.opacity = 0; return; }
      const st = slotState(k, tau);
      const played = k < r - 0.0001 ? 0.38 : 1;
      const xx = lerp(hostX, x, reveal);
      const attrs = { x: xx + 1, y: rowY, width: Math.max(0, sw - 2) * reveal, height: rowH };
      if (st === 'arrived') Object.assign(attrs, { class: 'f-voice', fill: null, stroke: null, 'stroke-dasharray': null });
      else if (st === 'resent') Object.assign(attrs, { class: 'f-voice s-ink', 'stroke-width': 1.4, 'stroke-dasharray': null });
      else if (st === 'concealed') Object.assign(attrs, { class: 's-voice', fill: defs.hatchVoice, 'stroke-width': 1.2, 'stroke-dasharray': null });
      else Object.assign(attrs, { class: 's-ink3 dash-expected', fill: 'none', 'stroke-width': 1.2 });
      set(rect, attrs);
      rect.style.opacity = played * (st === 'arrived' ? 0.85 : 1);
    });
  }

  function update(i, p) {
    const t = i + p;
    hide(anat, row, rowLbl, readHead, readLbl, preBr, preLbl, zone60, z60Lbl, slotNote, slotLead, call, req, reqLbl, lostMark, lostLbl, hostNote, tokG, panel, proj, ...posLbls, ...slotMark);
    // t4 和 t5 共用面板。兩個方向都從相同的子圖層狀態開始。
    hide(strip.path, unTicks, unGap, unGapEdge);

    let tau; let reveal = 1;
    if (t < 1) tau = lerp(...TAU.t1, step(p, 0.05, 0.95));
    else if (t < 2) tau = lerp(...TAU.t2, step(p, 0.12, 0.95));
    else if (t < 3) tau = lerp(...TAU.t3, step(p, 0.05, 0.95));
    else if (t < 4) tau = t4tau(p);
    else tau = 2.52;
    if (t < 1) reveal = 0; else if (t < 2) reveal = step(p, 0, 0.15);

    drawPackets(tau, reveal, { labels: t < 1, hero: 10 });
    drawRow(tau, reveal);

    if (reveal > 0) {
      show(rowLbl, reveal);
      const started = tau >= READ0;
      set(readHead, { x1: xr, x2: xr, y1: rowY - 10, y2: rowY + rowH + 8 }); show(readHead, reveal * (started ? 1 : 0.35));
      setLabel(readLbl, xr, rowY + rowH + 26, started ? '混音從這裡讀' : '還沒開始讀'); show(readLbl, reveal);
      set(preBr, { d: bracket(xr, xr + 30 * sw, rowY - 14, 1, 6) }); show(preBr, reveal * (t < 4 ? 1 : 0.4));
      setLabel(preLbl, xr + 15 * sw, rowY - 20, '此例預留 600 ms'); show(preLbl, reveal * (t < 3 ? 1 : 0.5));
    }

    if (t < 1) {
      // t1：#145 的說明框
      const k = 10; const s = sendAt(k); const a = arriveAt(k);
      const on = tau >= s && tau < a ? step(p, 0.55, 0.8) : 0;
      if (on > 0) {
        const x = lerp(laneA, laneB, (tau - s) / (a - s));
        const cx = portrait ? X : clamp(x - 140, X, X + WW - 380); const cy = laneY + (portrait ? 110 : 100);
        set(callLead, { d: `M${x},${laneY + PH / 2 + (portrait ? 4 : 24)}V${cy - 26}` });
        setLabel(callA, cx, cy, `#${SEQ0 + k}　序號：第 ${SEQ0 + k} 個封包`);
        setLabel(callB, cx, cy + fs(24), `${n0((SEQ0 + k) * 960)}　位置：它的第一個點是收音後的第 ${n0((SEQ0 + k) * 960)} 個點`);
        setLabel(callC, cx, cy + fs(46), '');
        if (portrait) { callB.textContent = `位置：收音後第 ${n0((SEQ0 + k) * 960)} 個點`; }
        show(call, on);
      }
      // 拆開一個封包：序號、位置、聲音
      const ao = step(p, 0.62, 0.85); show(anat, ao);
      const ay = portrait ? 360 : 350; const ah = portrait ? 56 : 52;
      const w0 = portrait ? 120 : 150; const w1 = portrait ? 150 : 190; const w2 = WW - w0 - w1;
      const segs = [[X, w0, `#${SEQ0 + k}`, '序號：找出缺哪一包', 's-ink2'], [X + w0, w1, n0((SEQ0 + k) * 960), '位置：放回時間軸哪裡', 's-ink2'], [X + w0 + w1, w2, portrait ? '960 點聲音' : '960 個點的聲音（20 ms）', portrait ? '1,920 bytes' : '1,920 bytes', 'f-voice s-voice']];
      segs.forEach(([x0, w, a, b, cls], j) => {
        set(anatR[j], { x: x0 + 1, y: ay, width: w - 2, height: ah, class: cls, fill: j < 2 ? 'none' : null, 'fill-opacity': j === 2 ? 0.35 : null });
        setLabel(anatA[j], x0 + w / 2, ay + ah / 2 + 5, a);
        setLabel(anatB[j], x0 + w / 2, ay + ah + fs(22), portrait && j < 2 ? b.split('：')[0] : b);
      });
      setLabel(anatT, X, ay - 14, `拆開 #${SEQ0 + k} 這一包`);
      return;
    }

    if (t < 2) {
      // t2：#175 晚到、被超車，空格等它
      const k = LATE; const a = arriveAt(k);
      const on = tau > sendAt(k) + 0.03 && tau < a + 0.25 ? 1 : 0;
      if (on) {
        const x = slotX(k, tau) + sw / 2;
        set(slotLead, { d: `M${x},${rowY + rowH + 4}V${rowY + rowH + 44}` }); show(slotLead);
        const nearR = x > X + WW - fs(110);
        setLabel(slotNote, nearR ? X + WW : x, rowY + rowH + 60, tau < a ? `#${SEQ0 + k} 晚到：格子先空著` : `#${SEQ0 + k} 到了，照位置排回去`, { 'text-anchor': nearR ? 'end' : 'middle' }); show(slotNote);
        set(slotMark[0], { x: slotX(k, tau) - 1, y: rowY - 3, width: sw + 2, height: rowH + 6, class: 's-ink' }); show(slotMark[0]);
      }
      return;
    }

    // 掉包標記：在半路，紅色虛線外框（真正的遺失：每畫面一個）
    const drawLost = (ks, note) => {
      const k = ks[0];
      if (tau < lostAt(k)) return;
      const x = lerp(laneA, laneB, (lostAt(k) - sendAt(k)) / (arriveAt(k) - sendAt(k)));
      const w = PW + (ks.length - 1) * (PW * 0.5);
      const ly = laneY - PH * 1.5 - 8;   // 掉出車道：留在上方，不擋後面的封包
      set(lostMark, { d: capsule(x - w / 2, ly - PH / 2, w, PH) + `M${x},${ly + PH / 2}V${laneY - PH / 2 - 2}` }); show(lostMark);
      setLabel(lostLbl, x + w / 2 + 8, ly + 5, note, { 'text-anchor': 'start' }); show(lostLbl);
    };
    const drawReq = (k, text) => {
      const s = detectAt(k); const e = s + REQ_TRIP;
      if (tau < s || tau > e + 0.12) return;
      const m = seg(tau, s, e);
      const y = laneY + PH / 2 + 22;
      const x2 = lerp(laneB, laneA, m);
      set(req, { d: `M${Math.min(laneB, x2 + 90)},${y}L${x2},${y}` }); show(req);
      setLabel(reqLbl, x2 + 45, y + 22, text); show(reqLbl);
    };
    const markSlot = (ks, note, o = 1) => {
      const x0 = slotX(ks[0], tau); const x1 = slotX(ks[ks.length - 1], tau) + sw;
      if (x1 < X) return;
      set(slotMark[0], { x: x0 - 1, y: rowY - 3, width: x1 - x0 + 2, height: rowH + 6, class: 's-ink' }); show(slotMark[0], o);
      set(slotLead, { d: `M${(x0 + x1) / 2},${rowY + rowH + 4}V${rowY + rowH + 44}` }); show(slotLead, o);
      const nx = (x0 + x1) / 2; const nearL = nx < X + fs(90);
      setLabel(slotNote, nearL ? X : nx, rowY + rowH + 60, note, { 'text-anchor': nearL ? 'start' : 'middle' }); show(slotNote, o);
    };

    if (t < 3) {
      // t3：掉包 → 請重送（花一個額度）→ 補到
      drawLost([LOST1], '掉了');
      drawReq(LOST1, `請重送 #${SEQ0 + LOST1}`);
      if (tau > lostAt(LOST1)) markSlot([LOST1], tau >= resendArrive(LOST1) + 0.04 ? '補到了（外框＝補送來的）' : '這一格還空著');
      // 額度
      show(tokG, step(p, 0.05, 0.2));
      const ty = panelY + 30; const gap = portrait ? 19 : 22;
      const used = tau >= detectAt(LOST1) ? 1 : 0;
      setLabel(tokA, X, ty, tokA.textContent); setLabel(tokB, X, ty + 26 + fs(30), tokB.textContent); setLabel(tokC, X, ty + 26 + fs(50), tokC.textContent);
      toks.forEach((c, k) => {
        const reserve = k >= 20;
        set(c, { cx: X + 8 + k * gap, cy: ty + 26, r: k < used ? 2 : (portrait ? 6 : 5), class: reserve ? 's-ink3' : (k < used ? 'f-ink4' : 'f-ink3'), fill: reserve ? 'none' : null });
      });
      if (used) { setLabel(hostNote, X + WW, laneY + 46 * f + fs(22), '下一包到了，中間缺一號'); show(hostNote, tau < resendAt(LOST1) + 0.02 ? 1 : 0); }
      return;
    }

    if (t < 4) {
      // t4：連掉兩包 → 請重送 → 補送太慢 → 剩 60 ms 就不等，接著唱
      drawLost(LOST2, '掉了兩包');
      drawReq(LOST2[0], `請重送 #${SEQ0 + LOST2[0]}、#${SEQ0 + LOST2[1]}`);
      set(zone60, { x: xr, y: rowY - 6, width: 3 * sw, height: rowH + 12 }); show(zone60, step(p, 0.36, 0.5));
      setLabel(z60Lbl, xr + 3 * sw + 6, rowY + rowH + 26 + fs(portrait ? 58 : 22), portrait ? '60 ms 內沒到就不等' : '這 60 ms 內還沒到的，不再等'); show(z60Lbl, step(p, 0.36, 0.5) * (1 - step(p, 0.72, 0.8)));
      const conc = tau >= concealAt(LOST2[0]);
      if (tau > lostAt(LOST2[0])) markSlot(LOST2, conc ? 'Relay 補上，記為「缺過」' : '空著，等補送');
      if (tau >= resendArrive(LOST2[0]) - 0.01) { setLabel(hostNote, X + WW, portrait ? rowLblY : laneY + 46 * f + fs(22), '補送太晚，丟棄'); show(hostNote); }
      // 放大：真正跑過 concealGap 的結果（40 ms 缺口）
      const open = step(p, 0.74, 0.92);
      if (open > 0) {
        const x0 = slotX(LOST2[0], tau); const x1 = slotX(LOST2[1], tau) + sw;
        const py = panelY; const ph = panelH;
        set(proj, { d: `M${x0},${rowY + rowH}L${lerp(x0, X, open)},${lerp(rowY + rowH, py, open)}M${x1},${rowY + rowH}L${lerp(x1, X + WW, open)},${lerp(rowY + rowH, py, open)}` }); show(proj, 0.8);
        show(panel, open);
        for (const part of [pFrame, pA, pB, pC, cConc, cOrig, cGapEdge]) show(part);
        set(pFrame, { x: X, y: py, width: WW, height: ph });
        const n = cv.concealed.length; const ix = (ms) => ((ms - cw[0]) / (cw[1] - cw[0])) * WW;
        set(cConc, { d: wavePath(cv.concealed, X, py + 16, WW, ph - 32, 0, n, 2.2) });
        const orig = cv.original; const pts = []; const pts2 = [];
        const g0 = Math.floor(((cv.gapStartMs - cw[0]) / (cw[1] - cw[0])) * n); const g1 = Math.ceil(((cv.gapStartMs + cv.gapMs - cw[0]) / (cw[1] - cw[0])) * n);
        for (let k2 = g0; k2 <= g1; k2++) { const px = X + (k2 / (n - 1)) * WW; pts.push([px, py + ph / 2 - orig[k2][1] * 2.2 * (ph - 32) / 2]); pts2.push([px, py + ph / 2 - orig[k2][0] * 2.2 * (ph - 32) / 2]); }
        set(cOrig, { d: poly(pts) + poly(pts2) });
        const gx = X + ix(cv.gapStartMs); const gw = ix(cv.gapStartMs + cv.gapMs) - ix(cv.gapStartMs);
        set(cGap, { x: gx, y: py + 6, width: gw, height: ph - 12 }); set(cGapEdge, { d: `M${gx},${py + 4}V${py + ph - 4}M${gx + gw},${py + 4}V${py + ph - 4}` });
        cGap.style.opacity = 0.55;
        setLabel(pA, X, py + ph + 24, '放大 100 ms：斜紋是補音，虛線是原聲');
        setLabel(pB, X, py + ph + 24 + fs(20), `參考前 60 ms 的聲音，取 ${cv.historyPeriods} 個週期接續，再淡掉。`);
        setLabel(pC, gx + gw / 2, py - 8, `${cv.gapMs} ms 缺口`, { 'text-anchor': 'middle' });
        if (portrait) pB.textContent = '用缺口前約 60 ms 的音高接下去，再淡掉';
      }
      return;
    }

    // t5：拆包。格子往下展開成一條連續的人聲；缺過的地方留著斜紋
    const open = step(p, 0.1, 0.6);
    const r = Math.max(0, readSlot(tau)); const k0 = r - HEAD;
    const songT = (k) => (SEQ0 + k) * PKT - 0.4;    // 位置 → 歌裡的時間（收音比歌早 0.4 s）
    const py = panelY; const ph = panelH;
    show(panel, 1); set(pFrame, { x: X, y: py, width: WW, height: ph }); hide(cConc, cGap, cOrig, cGapEdge); pFrame.style.opacity = open;
    strip.draw(songT(k0), songT(k0 + VIS), X, py + 16, WW * open, ph - 32, 1); strip.opacity = 1;
    // 這裡 x 對應 slot（整條拉伸）：strip 寬度隨 open 從左長出
    let d = ''; for (let j = 0; j <= VIS; j += 1) { const x = X + j * sw; if (x <= X + WW * open) d += `M${x},${py + ph - 10}V${py + ph}`; }
    set(unTicks, { d }); show(unTicks, 0.8);
    set(proj, { d: `M${X},${rowY + rowH}L${X},${py}M${X + WW},${rowY + rowH}L${lerp(X, X + WW, open)},${py}` }); show(proj, 0.5 * open);
    const gx = slotX(LOST2[0], tau); const gw = 2 * sw;
    const gOn = step(p, 0.5, 0.7);
    set(unGap, { x: gx, y: py + 4, width: gw, height: ph - 8 }); show(unGap, gOn);
    set(unGapEdge, { x: gx, y: py + 4, width: gw, height: ph - 8 }); show(unGapEdge, gOn);
    setLabel(pC, Math.max(X, gx - 10), py - 8, '缺過：照樣有位置，標記為補的'); pC.setAttribute('text-anchor', 'start');
    setLabel(pA, X, py + ph + 24, '按收音位置排回去，晚到也能放對位置。');
    setLabel(pB, X, py + ph + 24 + fs(20), portrait ? '晚到的 #175 也回到原位' : `晚到的 #${SEQ0 + LATE}、補送的 #${SEQ0 + LOST1}，都回到自己的位置。`);
    show(pA, step(p, 0.4, 0.6)); show(pB, step(p, 0.5, 0.7)); show(pC, gOn);
  }
  return { update };
}
