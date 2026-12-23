// 1 收音：同一拍推近成點 → 128 一格 → 20 ms 一包 → 分岔：輸入中斷、缺口邊緣淡出
import { el, g, set, poly, bracket, capsule } from '../lib/svg.js';
import { lerp, step, clamp, seg } from '../lib/motion.js';
import { Strip, HeroBox, label, setLabel, HERO_T, BEAT, n0 } from './common.js';

const SR = 48000;
const CAPTURE_LEAD = 0.4;           // 教學設定：收音比歌早 0.4 s 開始，用來算「第幾個點」

export function create(svg, { L, replay, defs, fs, big: head }) {
  const { W, H, portrait } = L;
  const v = replay.visual;
  const S = v.samples20ms;                         // 這一拍裡的 960 個真實（合成）樣本
  const sAt = v.samples20msAtMs / 1000;            // 它們在歌裡的時間
  const X = portrait ? 34 : 70; const WW = W - 2 * X;
  const CY = portrait ? 250 : 240; const AMP = portrait ? 130 : 140;
  const CTX_Y = CY + AMP + 46; const CTX_H = 44;     // c1：整拍脈絡條的位置

  const root = g({}); svg.append(root);
  const bands = g({}); root.append(bands);
  const axis = el('line', { class: 'axis', 'stroke-width': 1 }); root.append(axis);
  const strip = new Strip(root, v.voice, { cls: 'f-voice' });
  const line = el('path', { class: 's-voice', fill: 'none', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }); root.append(line);
  const stems = el('path', { class: 's-voice', fill: 'none', 'stroke-width': 1 }); root.append(stems);
  const dots = g({}); root.append(dots);
  const DOTS = 384; const dotEls = [];
  for (let k = 0; k < DOTS; k++) { const c = el('circle', { class: 'f-voice', r: 0 }); dots.append(c); dotEls.push(c); }
  const frame = el('rect', { class: 's-line', fill: 'none', 'stroke-width': 1, rx: 4 }); root.insertBefore(frame, root.firstChild);
  const proj = el('path', { class: 's-ink3', fill: 'none', 'stroke-width': 1, 'stroke-dasharray': '3 4' }); root.append(proj);
  const lens = el('rect', { class: 's-ink', fill: 'none', 'stroke-width': 1.6, rx: 2 }); root.append(lens);
  const hero = new HeroBox(root);
  const quantTicks = g({}); root.append(quantTicks);
  const frameBr = el('path', { class: 's-ink', fill: 'none', 'stroke-width': 1.4 }); root.append(frameBr);
  const packet = el('path', { class: 'f-voice' }); const packetOut = el('path', { class: 's-voice', fill: 'none', 'stroke-width': 1.5 });
  root.append(packet, packetOut);
  const gapRect = el('rect', { fill: defs.hatch, class: '' }); root.append(gapRect);
  const ruler = g({}); root.append(ruler);
  const fadeSolid = el('path', { class: 's-voice', fill: 'none', 'stroke-width': 2.2 }); const fadeDash = el('path', { class: 's-ink2 dash-expected', fill: 'none', 'stroke-width': 1.5 });
  root.append(fadeSolid, fadeDash);
  const l1 = label(root, 0, 0, '', { size: fs(13), cls: 'lbl', halo: true });
  const l2 = label(root, 0, 0, '', { size: fs(13), cls: 'lbl', halo: true });
  const l3 = label(root, 0, 0, '', { size: fs(13), cls: 'lbl-muted', halo: true });
  const pktLbl = label(root, 0, 0, '', { size: fs(13), cls: 'lbl-strong', anchor: 'middle' });
  const pktSub = label(root, 0, 0, '', { size: fs(12), cls: 'lbl-muted', anchor: 'middle' });

  // c3：八批 128 點，湊成 960
  const batchG = g({}); root.append(batchG);
  const batchRects = []; for (let k = 0; k < 9; k++) { const r = el('rect', { rx: 2, 'stroke-width': 1.2 }); batchG.append(r); batchRects.push(r); }
  const batchNums = []; for (let k = 0; k < 8; k++) batchNums.push(label(batchG, 0, 0, '', { size: fs(12), cls: 'lbl-strong', anchor: 'middle', mono: true }));
  const batchCount = label(batchG, 0, 0, '', { size: fs(13), cls: 'lbl-strong' });
  const batchNext = label(batchG, 0, 0, '', { size: fs(12), cls: 'lbl-muted', anchor: 'middle' });
  // c4：如果不補
  const wrongG = g({}); root.append(wrongG);
  const wrongAxis = el('line', { class: 'axis', 'stroke-width': 1 }); wrongG.append(wrongAxis);
  const wrongBr = el('path', { class: 's-loss', fill: 'none', 'stroke-width': 1.4 }); wrongG.append(wrongBr);
  const wrongMark = el('line', { class: 's-ink3', 'stroke-width': 1.2, 'stroke-dasharray': '3 3' }); wrongG.append(wrongMark);
  const wrongA = label(wrongG, 0, 0, '', { size: fs(13), cls: 'lbl-muted' });
  const wrongB = label(wrongG, 0, 0, '', { size: fs(12), cls: 'lbl', halo: true });
  const rowA = label(root, 0, 0, '', { size: fs(13), cls: 'lbl-muted' });
  const bandRects = []; for (let k = 0; k < 12; k++) { const r = el('rect', { class: k % 2 ? 'f-layer1' : 'f-layer2' }); bands.append(r); bandRects.push(r); }
  const tickEls = []; for (let k = 0; k < 14; k++) { const t = el('line', { class: 's-ink3', 'stroke-width': 1 }); quantTicks.append(t); tickEls.push(t); }
  const rulerTicks = []; const rulerLbls = [];
  for (let k = 0; k < 8; k++) { const t = el('line', { class: 'tick', 'stroke-width': 1 }); ruler.append(t); rulerTicks.push(t); const lb = label(ruler, 0, 0, '', { size: fs(11), cls: 'lbl-muted', anchor: 'middle', mono: true }); rulerLbls.push(lb); }

  const hide = (...els) => els.forEach((e) => { e.style.opacity = 0; });
  const show = (e, o = 1) => { e.style.opacity = o; };
  // 把樣本 a..b 畫成折線（x 從 x0 到 x1）
  const samplePath = (a, b, x0, x1, gain = 1, src = S) => {
    const n = b - a; const step = Math.max(1, Math.floor(n / 900));
    const pts = [];
    for (let k = a; k < b; k += step) pts.push([x0 + ((k - a) / (n - 1)) * (x1 - x0), CY - (src[k] ?? 0) * AMP * gain * 2.6]);
    return poly(pts);
  };

  function update(i, p) {
    const t = i + p;
    hide(batchG, wrongG, rowA, strip3.path, strip4.path, frame, proj, lens, strip.path, strip2.path, line, stems, dots, gapRect, ruler, fadeSolid, fadeDash, frameBr, packet, packetOut, pktLbl, pktSub, quantTicks, bands, l1, l2, l3, hero.rect, hero.tag);
    set(axis, { x1: X, x2: X + WW, y1: CY, y2: CY }); show(axis);
    const captureIndex = (songT) => Math.round((songT + CAPTURE_LEAD) * SR);

    if (t < 1) {
      // c1：投影推近。整拍的人聲條沉到下方當脈絡，取其中 5 ms 投影到上方大框，折線再變成點
      const span = 3.2; const t0 = HERO_T + BEAT / 2 - span / 2;
      const sink = step(t, 0.08, 0.3);
      const sy = lerp(CY - AMP * 0.55, CTX_Y, sink); const sh = lerp(AMP * 1.1, CTX_H, sink);
      strip.draw(t0, t0 + span, X, sy, WW, sh, 1); show(strip.path, lerp(1, 0.75, sink));
      const hx = X + ((HERO_T - t0) / span) * WW; const hw = (BEAT / span) * WW;
      hero.place(hx, sy - 6, hw, sh + 12, { size: fs(12), show: 1 });
      // 鏡框：5 ms（240 點）在整拍裡只有幾個像素寬
      const lx = X + ((sAt - t0) / span) * WW; const lw = Math.max(4, (240 / SR / span) * WW);
      const lensOn = step(t, 0.28, 0.4);
      set(lens, { x: lx - 1, y: sy - 4, width: lw + 2, height: sh + 8 }); show(lens, lensOn);
      // 投影線：鏡框兩角 → 上方大框底角
      const pr = step(t, 0.32, 0.5);
      const fy = CY + AMP;
      set(proj, { d: `M${lx},${sy - 4}L${lerp(lx, X, pr)},${lerp(sy - 4, fy, pr)}M${lx + lw},${sy - 4}L${lerp(lx + lw, X + WW, pr)},${lerp(sy - 4, fy, pr)}` });
      show(proj, lensOn * 0.8);
      set(frame, { x: X, y: CY - AMP, width: WW, height: 2 * AMP }); show(frame, step(t, 0.42, 0.55));
      set(line, { d: samplePath(0, 240, X, X + WW), 'stroke-width': lerp(1.8, 0.6, step(t, 0.65, 0.95)) });
      show(line, step(t, 0.45, 0.6) * lerp(1, 0.35, step(t, 0.65, 0.95)));
      show(axis, step(t, 0.45, 0.6));
      setLabel(l2, lx, sy + sh + 24, '放大這 5 ms', { 'text-anchor': 'middle' }); show(l2, step(t, 0.3, 0.45) * (1 - step(t, 0.85, 1)));
      // 點：最後一段才長出來
      const grow = step(t, 0.62, 0.95);
      if (grow > 0) {
        show(dots); show(stems, 0.5 * grow);
        let d = '';
        for (let k = 0; k < DOTS; k++) {
          if (k >= 240) { set(dotEls[k], { r: 0 }); continue; }
          const x = X + (k / 239) * WW; const y = CY - S[k] * AMP * 2.6;
          set(dotEls[k], { cx: x, cy: y, r: 2.6 * grow * (portrait ? 1.4 : 1) });
          d += `M${x.toFixed(1)},${CY}V${y.toFixed(1)}`;
        }
        set(stems, { d });
      }
      head('48,000', step(t, 0.7, 0.95), '每秒取樣點數。每一點記錄當下的訊號。', step(t, 0.75, 1));
      setLabel(l3, X + WW, CY - AMP - 10, `這裡是 240 個點 = 5 ms`, { 'text-anchor': 'end' }); show(l3, grow);
      return;
    }

    if (t < 2) {
      // c2：128 一格
      const q = t - 1;
      const n = Math.round(lerp(240, 384, step(q, 0, 0.35)));
      show(dots); show(stems, 0.5); show(bands, step(q, 0.25, 0.55));
      let d = '';
      for (let k = 0; k < DOTS; k++) {
        if (k >= n) { set(dotEls[k], { r: 0 }); continue; }
        const x = X + (k / (n - 1)) * WW; const y = CY - S[k] * AMP * 2.6;
        set(dotEls[k], { cx: x, cy: y, r: (portrait ? 3 : 2.2) });
        d += `M${x.toFixed(1)},${CY}V${y.toFixed(1)}`;
      }
      set(stems, { d });
      const qw = (128 / (n - 1)) * WW;
      bandRects.forEach((r, k) => set(r, { x: X + k * qw, y: CY - AMP - 20, width: k < 3 ? qw : 0, height: 2 * AMP + 40 }));
      show(frameBr, step(q, 0.45, 0.7));
      set(frameBr, { d: bracket(X, X + qw, CY - AMP - 34, 1, 8) });
      setLabel(l1, X + qw / 2, CY - AMP - 44, '128 個點 ≈ 2.67 ms', { 'text-anchor': 'middle' }); show(l1, step(q, 0.5, 0.75));
      ['第 1 格', '第 2 格', '第 3 格'].forEach((s0, k) => { const lb = [l2, l3, pktSub][k]; setLabel(lb, X + qw * (k + 0.5), CY + AMP + 44, s0, { 'text-anchor': 'middle' }); show(lb, step(q, 0.35 + k * 0.12, 0.6 + k * 0.12)); });
      head('128', step(q, 0.55, 0.85), '個點一格。瀏覽器每次交給收音程式一格。', step(q, 0.6, 0.9));
      return;
    }

    if (t < 3) {
      // c3：拉遠到 1,280 個點；20 ms＝960 點＝7.5 格；收成一個封包
      const q = t - 2;
      const n = Math.round(lerp(384, 1280, step(q, 0, 0.3)));
      const pack = step(q, 0.6, 0.95);
      const x960 = X + (960 / (n - 1)) * WW;
      // 1,280 點超出樣本（只有 960）：960 之後用下一包（教學：重複前段）
      const ext = S.concat(S.slice(0, 320));
      const right = lerp(X + WW, x960, pack);
      set(line, { d: samplePath(0, n, X, X + WW, 1, ext), 'stroke-width': 1.2 });
      show(line, 1 - pack * 0.95);
      show(quantTicks);
      tickEls.forEach((tk, k) => { const x = X + (k * 128 / (n - 1)) * WW; const on = k * 128 <= n; set(tk, { x1: x, x2: x, y1: CY + AMP * 0.9, y2: CY + AMP * 0.9 + 10 }); tk.style.opacity = on ? 1 : 0; });
      show(frameBr, step(q, 0.25, 0.45) * (1 - pack));
      set(frameBr, { d: bracket(X, x960, CY - AMP - 20, 1, 8) });
      setLabel(l1, (X + x960) / 2, CY - AMP - 30, '20 ms ＝ 960 個點 ＝ 7.5 格', { 'text-anchor': 'middle' }); show(l1, step(q, 0.3, 0.5) * (1 - pack));
      setLabel(l2, X, CY + AMP * 0.9 + 30, '每格 128 點的邊界', { 'text-anchor': 'start' }); show(l2, step(q, 0.2, 0.4) * (1 - pack));
      setLabel(l3, Math.min(x960 + 8, X + WW - fs(85)), CY + AMP * 0.9 + 30, '零頭接到下一包', { 'text-anchor': 'start' }); show(l3, step(q, 0.35, 0.55) * (1 - pack));
      // 封包：960 點那一段收成一顆膠囊
      const pw = lerp(x960 - X, portrait ? 150 : 150, pack); const ph = lerp(2 * AMP, portrait ? 52 : 44, pack);
      const px = lerp(X, portrait ? (W - pw) / 2 : W - 260, pack); const py = lerp(CY - AMP, CY - ph / 2, pack);
      set(packet, { d: capsule(px, py, pw, ph) }); show(packet, pack * 0.22);
      set(packetOut, { d: capsule(px, py, pw, ph) }); show(packetOut, step(q, 0.5, 0.7));
      setLabel(pktLbl, px + pw / 2, py + ph / 2 + 5, '一個封包'); show(pktLbl, pack);
      setLabel(pktSub, px + pw / 2, py + ph + 20, '960 點 · 1,920 bytes'); show(pktSub, pack);
      // 八批 128 點依序進來；第八批只取 64 點，另 64 點接到下一包
      const by = CY + AMP * 0.9 + (portrait ? 26 : 22); const bh = portrait ? 34 : 30;
      const xs = (pt) => X + (pt / (n - 1)) * WW;
      const shown = Math.min(8, Math.floor(seg(q, 0.3, 0.6) * 8.999));
      show(batchG, 1 - pack);
      for (let k = 0; k < 9; k++) {
        const r = batchRects[k];
        // 0–6：整批；7：第八批的前 64 點；8：第八批的後 64 點（下一包）
        const a = k < 8 ? k * 128 : 960; const b = k < 7 ? (k + 1) * 128 : k === 7 ? 960 : 1024;
        const on = (k < 8 ? k : 7) < shown;
        set(r, { x: xs(a) + 1, y: by, width: Math.max(0, xs(b) - xs(a) - 2), height: bh, class: k === 8 ? 's-ink3 dash-expected' : 'f-voice s-voice', fill: k === 8 ? 'none' : null });
        r.style.opacity = on ? (k === 8 ? 1 : 0.4) : 0;
        if (k < 8) { setLabel(batchNums[k], (xs(k * 128) + xs(Math.min(1024, (k + 1) * 128))) / 2, by + bh / 2 + 4, portrait && k ? '' : `${k + 1}`); batchNums[k].style.opacity = on ? 1 : 0; }
      }
      const got = Math.min(960, shown * 128);
      setLabel(batchCount, X, by + bh + fs(26), shown ? (shown < 8 ? `${shown} 批 × 128 = ${n0(got)} 點` : '7 批 × 128 + 64 = 960 點') : '');
      batchCount.style.opacity = shown ? 1 : 0;
      setLabel(batchNext, (xs(960) + xs(1024)) / 2, by - 8, '下一包');
      batchNext.style.opacity = shown >= 8 ? 1 : 0;
      show(quantTicks, 1 - step(q, 0.28, 0.35));
      show(l2, 0); show(l3, 0);
      head('20 ms', step(q, 0.3, 0.6), '第八批取 64 點，剩下 64 點留給下一包。', step(q, 0.35, 0.65));
      return;
    }

    if (t < 4) {
      // c4：分岔：輸入中斷。拉遠到 1.2 秒，時間往前走；聲音不見，位置照數
      const q = t - 3;
      const now = HERO_T + 0.55 + q * 1.05;            // 時間推進：最後缺口停在畫面中間
      const span = 1.4; const t0 = now - span;
      const gapA = HERO_T + 0.75; const gapB = HERO_T + 1.05;   // 300 ms 沒有輸入
      // 上列：Relay 照位置補上；下列：如果不補，後面的聲音往前擠
      const h = portrait ? 104 : 108; const yA = portrait ? 96 : 84; const yB = yA + h + (portrait ? 74 : 66);
      const xt = (tt) => X + ((tt - t0) / span) * WW;
      set(axis, { x1: X, x2: X + WW, y1: yA + h / 2, y2: yA + h / 2 });
      strip.draw(t0, Math.min(now, gapA), X, yA, xt(Math.min(now, gapA)) - X, h); show(strip.path);
      if (now > gapB) { strip2.draw(gapB, now, xt(gapB), yA, xt(now) - xt(gapB), h); strip2.opacity = 1; } else strip2.opacity = 0;
      const ga = xt(gapA); const gb = xt(Math.min(now, gapB));
      if (now > gapA) { set(gapRect, { x: ga, y: yA + h * 0.05, width: Math.max(0, gb - ga), height: h * 0.9 }); show(gapRect, 0.9); }
      setLabel(rowA, X, yA - 12, portrait ? 'Relay：照位置補上' : 'Relay：沒有聲音的地方照位置補上'); show(rowA);
      setLabel(l1, X + WW, yA - 12, portrait ? '補的（有標記）' : '斜紋＝補的，有標記', { 'text-anchor': 'end' }); show(l1, now > gapA ? step(q, 0.3, 0.45) : 0);
      // 下列
      show(wrongG, step(q, 0.05, 0.2));
      set(wrongAxis, { x1: X, x2: X + WW, y1: yB + h / 2, y2: yB + h / 2 });
      setLabel(wrongA, X, yB - 12, portrait ? '如果不補：後面往前擠' : '如果不補：後面的聲音往前擠');
      strip3.draw(t0, Math.min(now, gapA), X, yB, xt(Math.min(now, gapA)) - X, h); strip3.opacity = 0.55;
      const gl = gapB - gapA;
      if (now > gapB) { strip4.draw(gapB, now, ga, yB, xt(now) - xt(gapB), h); strip4.opacity = 0.55; } else strip4.opacity = 0;
      const wo = now > gapB + 0.12 ? 1 : 0;
      const xEnd = xt(now - gl);
      set(wrongBr, { d: bracket(xEnd, xt(now), yB + h + 8, -1, 6) }); wrongBr.style.opacity = wo;
      setLabel(wrongB, (xEnd + xt(now)) / 2, yB + h + 28, '少了 300 ms', { 'text-anchor': 'middle' }); wrongB.style.opacity = wo;
      set(wrongMark, { x1: xt(gapB), y1: yA + h + 4, x2: ga, y2: yB - 4 }); wrongMark.style.opacity = wo;
      setLabel(l2, (xt(gapB) + ga) / 2 + 8, (yA + h + yB) / 2 + 4, portrait ? '提早了' : '同一個字，提早 300 ms 出現', { 'text-anchor': 'start' }); show(l2, wo);
      // 收音位置的尺：一直往前數
      show(ruler);
      const ry = yB + h + (portrait ? 44 : 40);
      const stepT = 0.25;
      const first = Math.ceil(t0 / stepT);
      rulerTicks.forEach((tk, k) => {
        const tt = (first + k) * stepT; const x = xt(tt);
        const vis = tt <= now && x >= X;
        set(tk, { x1: x, x2: x, y1: ry, y2: ry + 8 }); tk.style.opacity = vis ? 1 : 0;
        setLabel(rulerLbls[k], x, ry + Math.max(26, 10 + fs(11)), portrait && k % 2 ? '' : n0(captureIndex(tt))); rulerLbls[k].style.opacity = vis ? 1 : 0;
      });
      setLabel(l3, X, ry + Math.max(50, 16 + fs(11) + fs(13)), portrait ? '收音的第幾個點：一直往前數' : '收音的第幾個點：不管有沒有聲音，一直往前數', { 'text-anchor': 'start' }); show(l3);
      set(fadeDash, { d: `M${X + WW},${yA - 4}V${ry + 8}` }); show(fadeDash, 0.6);
      head('照樣計數', step(q, 0.55, 0.8), '沒有聲音的時候，位置也繼續往前算。', step(q, 0.55, 0.8));
      return;
    }

    // c5：缺口邊緣。放大到缺口前後 6 ms：直接掉到零 vs 2 ms 淡出
    const q = t - 4;
    let cut = 400; for (let k = 400; k < 700; k++) if (Math.abs(S[k]) > Math.abs(S[cut])) cut = k;   // 挑振幅最大的地方切
    const before = 190; const after = 160;
    const a = cut - before; const b = cut + after;
    const xOf = (k) => X + ((k - a) / (b - a)) * WW;
    set(line, { d: samplePath(a, cut + 1, X, xOf(cut)), 'stroke-width': 2 }); show(line);
    const last = S[cut];
    const fadeN = 96;                                          // 2 ms @ 48 kHz（INPUT_GAP_DECLICK_MS）
    const grow = step(q, 0.15, 0.6);
    const fp = []; for (let k = 0; k <= fadeN * grow; k += 2) fp.push([xOf(cut + k), CY - last * (1 - k / fadeN) * AMP * 2.6]);
    if (fp.length > 1) {
      set(fadeSolid, { d: poly(fp) + `L${xOf(b)},${CY}` });
      show(fadeSolid);
    }
    set(fadeDash, { d: `M${xOf(cut)},${CY - last * AMP * 2.6}V${CY}H${xOf(b)}` }); show(fadeDash, step(q, 0.05, 0.3));
    set(gapRect, { x: xOf(cut), y: CY - AMP * 0.9, width: xOf(b) - xOf(cut), height: AMP * 1.8 }); show(gapRect, 0.25);
    set(frameBr, { d: bracket(xOf(cut), xOf(cut + fadeN), CY + AMP * 0.6, -1, 8) }); show(frameBr, step(q, 0.5, 0.7));
    setLabel(l1, (xOf(cut) + xOf(cut + fadeN)) / 2, CY + AMP * 0.6 + 26, '2 ms 收到零', { 'text-anchor': 'middle' }); show(l1, step(q, 0.5, 0.75));
    setLabel(l2, X + WW, last < 0 ? CY - 12 : CY + 24, '虛線：直接掉到零，會喀一聲', { 'text-anchor': 'end' }); show(l2, step(q, 0.1, 0.35));
    setLabel(l3, xOf(cut) + 8, CY - AMP * 0.9 - 10, '缺口（補的）', { 'text-anchor': 'start' }); show(l3, 0.8);
    // 毫秒尺：0＝缺口開始
    show(ruler);
    const ry = CY + AMP + 14;
    rulerTicks.forEach((tk, k) => {
      const m = k - 3; const x = xOf(cut + m * 48); const vis = k < 7 && x >= X && x <= X + WW;
      set(tk, { x1: x, x2: x, y1: ry, y2: ry + 7 }); tk.style.opacity = vis ? 1 : 0;
      setLabel(rulerLbls[k], x, ry + Math.max(24, 9 + fs(11)), m === 0 ? '0' : `${m > 0 ? '+' : ''}${m}`); rulerLbls[k].style.opacity = vis ? 1 : 0;
    });
    setLabel(l3, xOf(cut) + 8, CY - AMP * 0.9 - 10, '缺口（補的）', { 'text-anchor': 'start' });
    setLabel(pktSub, X + WW, ry + Math.max(46, 15 + fs(11) + fs(12)), '毫秒（0 ＝ 缺口開始）', { 'text-anchor': 'end' }); show(pktSub);
    head('2 ms', step(q, 0.45, 0.75), '缺口從最後一個值慢慢收到零。', step(q, 0.5, 0.8));
  }
  const strip2 = new Strip(root, v.voice, { cls: 'f-voice' });
  const strip3 = new Strip(wrongG, v.voice, { cls: 'f-voice' }); const strip4 = new Strip(wrongG, v.voice, { cls: 'f-voice' });
  return { update };
}
