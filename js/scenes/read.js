// 5 對齊：讀取頭。r1 人聲讀得更前面 → r2 不能超過最前端 −200 ms → r3 小差慢慢走 → r4 大差等安靜時跳 → r5 卡住時不追、不跳
import { g, poly, bracket } from '../lib/svg.js';
import { lerp, step, clamp, keys } from '../lib/motion.js';
import { Strip, Scene, HERO_T, BEAT, ENV_RATE } from './common.js';

const LEAD = 0.19;        // 人聲往前讀 190 ms
const SAFETY = 200;       // ADVANCE_SAFETY_MS
const WALK = 2;           // ms/s（0.2%）
const WALK_LIMIT = 20;    // ms
const QUIET_DB = -40; const WAIT_MAX = 3; const QUIETEST_AFTER = 1; const XFADE = 5;

export function create(svg, { L, replay, defs, fs, big }) {
  const { W, portrait } = L;
  const v = replay.visual;
  const X = portrait ? 34 : 70; const WW = W - 2 * X;
  const waves = g({}); svg.append(waves);
  const sc = new Scene(svg);
  const T = (k, x, y, s, o = 1, opt = {}) => sc.text(k, x, y, s, { ...opt, size: fs(opt.size ?? 13) }, o);
  const song = new Strip(waves, v.song, { cls: 'f-backing' });
  const voice = new Strip(waves, v.voice, { cls: 'f-voice' });
  const voice2 = new Strip(waves, v.voice, { cls: 'f-voice' });

  // r4：人聲的音量（dB），找一個「決定要跳」之後約 0.6 秒出現的安靜處
  const dB = v.voice.map(([lo, hi]) => 20 * Math.log10(Math.max(1e-4, Math.abs(lo), Math.abs(hi))));
  let quietT = 3.0;
  for (let k = Math.round(2.2 * ENV_RATE); k < dB.length; k++) if (dB[k] < QUIET_DB && dB[k - 1] >= QUIET_DB) { quietT = k / ENV_RATE; break; }
  const decideT = quietT - 0.62;

  function update(i, p) {
    const t = i + p;
    sc.begin(i); song.opacity = 0; voice.opacity = 0; voice2.opacity = 0;

    if (t < 1) {
      // r1：「此刻」固定；伴奏讀 s，人聲讀 s＋190 ms
      const lead = LEAD * step(p, 0.25, 0.7);
      const now = lerp(HERO_T - 0.25, HERO_T + 0.12, step(p, 0.05, 0.95));
      const span = 2.4; const xNow = X + WW * 0.42;
      const yB = portrait ? 110 : 100; const yV = portrait ? 290 : 280; const h = portrait ? 96 : 100;
      const t0 = now - (xNow - X) / WW * span;
      song.draw(t0, t0 + span, X, yB, WW, h); song.opacity = 1;
      // 人聲到主機時晚了 190 ms：在房間時間 τ，收到的是歌裡 τ − 0.19 的聲音。讀 s＋lead 等於把這條往左推 lead
      const vt0 = t0 - LEAD + lead;
      voice.draw(vt0, vt0 + span, X, yV, WW, h); voice.opacity = 1;
      T('lB', X, yB - 12, '伴奏的時間軸', 1, { cls: 'lbl-muted' });
      T('lV', X, yV - 12, '人聲的時間軸（到主機時晚了 190 ms）', 1, { cls: 'lbl-muted' });
      sc.line('now', xNow, yB - 34, xNow, yV + h + 14, 's-ink', 1, { 'stroke-width': 2 });
      T('nowL', xNow + 8, yB - 34, '此刻：兩條都在這裡被讀出來', 1, { cls: 'lbl-strong' });
      // 這一拍
      const bw = (BEAT / span) * WW;
      const xb = X + ((HERO_T - t0) / span) * WW;
      sc.rect('hB', xb, yB - 4, bw, h + 8, 's-ink3', 1, { fill: 'none', rx: 4, 'stroke-width': 1.3 });
      sc.rect('hV', X + ((HERO_T - vt0) / span) * WW, yV - 4, bw, h + 8, 's-ink3', 1, { fill: 'none', rx: 4, 'stroke-width': 1.3 });
      const ro = step(p, 0.2, 0.4);
      T('rB', xNow - 8, yB + h + 22, '伴奏基準 0 ms', ro, { anchor: 'end', cls: 'lbl' });
      T('rV', xNow - 8, yV + h + 22, `示意位置 +${Math.round(lead * 1000)} ms`, ro, { anchor: 'end', cls: 'lbl-strong' });
      T('note', X, (portrait ? yV + h + 70 : yV + h + 64), '人聲讀到 +190 ms，兩條軌的同一拍就對上了。', step(p, 0.72, 0.9), { cls: 'lbl' });
      big(`+${Math.round(lead * 1000)} ms`, step(p, 0.25, 0.4), '人聲往前讀這麼多，同一拍就在同一刻讀出來。');
      return;
    }

    // r2–r5 共用：人聲時間軸上的毫秒刻度（0 ＝ 伴奏此刻讀的 s）
    if (t < 2) {
      // r2：最前端、安全距離、目標 vs 實際
      const yV = portrait ? 130 : 110; const h = portrait ? 96 : 100; const msMin = -300; const msMax = 900;
      const xOf = (ms) => X + ((ms - msMin) / (msMax - msMin)) * WW;
      const front = keys(p, [[0, 640], [0.35, 640], [0.6, 300], [0.85, 300], [1, 300]]);
      const target = 190; const actual = Math.min(target, front - SAFETY);
      const sAt = HERO_T;                         // s 對應歌裡的時間（示意）
      const segEnd = (front / 1000);
      voice.draw(sAt + msMin / 1000, sAt + segEnd, X, yV, xOf(front) - X, h, 1.3); voice.opacity = 1;
      sc.rect('future', xOf(front), yV, X + WW - xOf(front), h, 's-ink4 dash-expected', 1, { fill: 'none', rx: 3 });
      T('futL', (xOf(front) + X + WW) / 2, yV + h / 2 + 5, '未收到', 1, { cls: 'lbl-muted', anchor: 'middle' });
      sc.rect('safe', xOf(front - SAFETY), yV - 8, xOf(front) - xOf(front - SAFETY), h + 16, 'f-layer2', 1);
      sc.path('safeBr', bracket(xOf(front - SAFETY), xOf(front), yV - 16, 1, 6), 's-ink3', 1, { 'stroke-width': 1.2 });
      T('safeL', (xOf(front - SAFETY) + xOf(front)) / 2, yV - 24, `安全距離 ${SAFETY} ms`, 1, { anchor: 'middle', cls: 'lbl-muted' });
      sc.line('front', xOf(front), yV - 48, xOf(front), yV + h + 10, 's-ink2', 1, { 'stroke-width': 1.6 });
      T('frontL', xOf(front), yV - 58, `最新收到 +${Math.round(front)} ms`, 1, { cls: 'lbl', anchor: 'middle' });
      const yT = yV + h + 74;
      sc.line('ax', X, yT, X + WW, yT, 'axis', 1);
      [-200, 0, 200, 400, 600, 800].forEach((ms) => { sc.line(`t${ms}`, xOf(ms), yT, xOf(ms), yT + 6, 'tick', 1); T(`tl${ms}`, xOf(ms), yT + Math.max(24, 6 + fs(12)), `${ms > 0 ? '+' : ''}${ms}`, 1, { anchor: 'middle', mono: true, cls: 'lbl-muted', size: 12 }); });
      T('axL', X, yT + Math.max(48, 12 + fs(12) * 2.05), '人聲時間軸上的位置（ms，0 ＝ 伴奏此刻讀的那一點）', 1, { cls: 'lbl-muted', size: 12 });
      sc.line('tgt', xOf(target), yV - 6, xOf(target), yV + h + 6, 's-ink', 1, { 'stroke-width': 1.5, 'stroke-dasharray': '4 3' });
      const yTgt = yV + h + Math.max(24, 4 + fs(12));   // 目標和讀取頭的標籤分上下兩行
      T('tgtL', xOf(target) + 6, yTgt, '目標 +190', 1, { cls: 'lbl-muted', size: 12 });
      const clampd = actual < target - 1;
      sc.line('rh', xOf(actual), yV - 10, xOf(actual), yV + h + 10, 's-ink', 1, { 'stroke-width': 2.5 });
      sc.circle('rhD', xOf(actual), yV - 10, 4, 'f-ink', 1);
      T('rhL', xOf(actual), Math.max(yV + h + 46, yTgt + fs(12) * 1.2 + 2), clampd ? `可讀上限 +${Math.round(actual)}` : '讀取頭', 1, { anchor: 'middle', cls: 'lbl-strong', size: 12, halo: true });
      T('note', X, yT + Math.max(86, 20 + fs(12) * 2.05 + fs(13) * 1.5), clampd ? '能讀到的位置受限，目標仍是 +190 ms。' : '最前端夠遠：讀取頭就在目標上。', 1, { cls: 'lbl' });
      big(clampd ? '+100 ms' : '200 ms', 1, clampd ? '可讀上限：最新收到 +300 − 安全距離 200。目標 +190 還差 90。' : '讀取頭和最前端至少保持這麼遠。');
      return;
    }

    if (t < 3) {
      // r3：差 10 ms，每秒走 2 ms，5 秒走完
      const yC = portrait ? 250 : 220; const hC = portrait ? 240 : 230; const tMax = 8; const eMax = 24;
      const xOf = (s) => X + (s / tMax) * WW; const yOf = (e) => yC + hC - (e / eMax) * hC;
      const tt = lerp(0, 6.5, step(p, 0.1, 0.85));
      const err = (s) => Math.max(0, 10 - WALK * s);
      sc.line('ax', X, yOf(0), X + WW, yOf(0), 'axis', 1);
      sc.line('ay', X, yC, X, yOf(0), 'axis', 1);
      for (let s = 0; s <= tMax; s++) { sc.line(`tx${s}`, xOf(s), yOf(0), xOf(s), yOf(0) + 6, 'tick', 1); T(`txl${s}`, xOf(s), yOf(0) + Math.max(24, 6 + fs(12)), `${s} s`, portrait && s % 2 ? 0 : 1, { anchor: 'middle', mono: true, cls: 'lbl-muted', size: 12 }); }
      [0, 10, 20].forEach((e) => T(`ty${e}`, X - 8, yOf(e) + 4, `${e}`, 1, { anchor: 'end', mono: true, cls: 'lbl-muted', size: 12 }));
      T('ayL', X, yC - 14, '讀取頭離目標還差多少（ms）', 1, { cls: 'lbl-muted' });
      sc.line('lim', X, yOf(WALK_LIMIT), X + WW, yOf(WALK_LIMIT), 's-ink3', 1, { 'stroke-dasharray': '4 4' });
      T('limL', X + WW, yOf(WALK_LIMIT) - 8, '20 ms：超過就不慢慢走（下一幕）', 1, { anchor: 'end', cls: 'lbl-muted', size: 12 });
      const pts = []; for (let s = 0; s <= tt; s += 0.05) pts.push([xOf(s), yOf(err(s))]);
      if (pts.length > 1) sc.path('traj', poly(pts), 's-ink', 1, { 'stroke-width': 2 });
      sc.circle('dot', xOf(tt), yOf(err(tt)), 5, 'f-ink', 1);
      T('dotL', xOf(tt) + 10, yOf(err(tt)) - 10, `${err(tt).toFixed(1)} ms`, 1, { mono: true, cls: 'lbl-strong' });
      const so = step(p, 0.4, 0.6);
      T('slope', xOf(2.5) + 12, yOf(err(2.5)) - 20, '每秒 2 ms（0.2%）', so, { cls: 'lbl' });
      T('pitch', X + WW, yOf(0) + Math.max(52, 14 + fs(12) * 2.1), '音高跟著變 0.2%，約 3.5 音分：聽不出來', step(p, 0.6, 0.8), { anchor: 'end', cls: 'lbl-muted' });
      // 上方：放大的尺。虛線＝目標；實線＝讀取頭，一步一步靠過去
      const rY = portrait ? 70 : 56; const rL = -4; const rR = 14; const rx = (ms) => X + ((ms - rL) / (rR - rL)) * WW;
      sc.line('rAx', X, rY + 60, X + WW, rY + 60, 'axis', 1);
      for (let ms = rL; ms <= rR; ms += 2) { sc.line(`rt${ms}`, rx(ms), rY + 62, rx(ms), rY + 68, 'tick', 1); T(`rtl${ms}`, rx(ms), rY + 84, `${ms}`, portrait && ms % 4 ? 0 : 1, { anchor: 'middle', mono: true, cls: 'lbl-muted', size: 11 }); }
      T('rU', X + WW, rY + 104, 'ms', 1, { anchor: 'end', mono: true, cls: 'lbl-muted', size: 11 });
      sc.line('rTgt', rx(0), rY, rx(0), rY + 58, 's-ink2', 1, { 'stroke-dasharray': '4 3', 'stroke-width': 1.4 });
      T('rTgtL', rx(0) - 6, rY - 8, '目標', 1, { anchor: 'end', cls: 'lbl-muted', size: 12 });
      const e = err(tt);
      sc.line('rHead', rx(e), rY, rx(e), rY + 58, 's-ink', 1, { 'stroke-width': 2.4 });
      T('rHeadL', rx(e) + 6, rY - 8, '讀取頭', 1, { anchor: 'start', cls: 'lbl-strong', size: 12 });
      sc.path('rGap', `M${rx(e) - 4},${rY + 30}H${rx(0) + 4}`, 's-ink3', e > 0.6 ? 1 : 0, { 'stroke-width': 1.2, 'marker-end': defs.arrow });
      T('rGapL', (rx(0) + rx(e)) / 2, rY + 24, `${e.toFixed(1)} ms`, e > 2 ? 1 : 0, { anchor: 'middle', mono: true, cls: 'lbl', size: 12, halo: true });
      big(tt >= 5 ? '5 秒' : `${tt.toFixed(1)} 秒`, step(p, 0.05, 0.2), '差 10 ms，走完要這麼久。');
      return;
    }

    if (t < 4) {
      // r4：差 60 ms → 等安靜（< −40 dB）時一次跳過去，前後交叉淡化 5 ms
      const yE = portrait ? 120 : 100; const hE = portrait ? 200 : 220; const t0 = decideT - 0.4; const span = 3.8;
      const xOf = (s) => X + ((s - t0) / span) * WW; const yOf = (d) => yE + ((0 - d) / 60) * hE;
      const prog = lerp(decideT, quietT + 0.5, step(p, 0.1, 0.8));
      // 音量曲線（dB），畫到 prog
      const pts = []; for (let k = Math.ceil(t0 * ENV_RATE); k / ENV_RATE <= Math.min(prog, t0 + span); k++) pts.push([xOf(k / ENV_RATE), yOf(Math.max(-60, dB[k]))]);
      if (pts.length > 1) sc.path('lvl', poly(pts), 's-voice', 1, { 'stroke-width': 1.6 });
      sc.line('thr', X, yOf(QUIET_DB), X + WW, yOf(QUIET_DB), 's-ink3', 1, { 'stroke-dasharray': '4 4' });
      T('thrL', X + WW, yOf(QUIET_DB) - 8, `${QUIET_DB} dB：夠安靜`, 1, { anchor: 'end', cls: 'lbl-muted', size: 12 });
      T('lvlL', X, yE - 40, '人聲的音量（dB）', 1, { cls: 'lbl-muted' });
      [0, -20, -40, -60].forEach((d) => T(`dl${d}`, X - (portrait ? 1 : 8), yOf(d) + 4, `${d}`, 1, { anchor: 'end', mono: true, cls: 'lbl-muted', size: 11 }));
      // 等待窗：0–1 s 找第一個安靜處；1–3 s 挑最安靜的
      const wy = yOf(-60) + 18;
      sc.rect('w1', xOf(decideT), wy, xOf(decideT + QUIETEST_AFTER) - xOf(decideT), 8, 'f-ink3', 1);
      sc.rect('w3', xOf(decideT + QUIETEST_AFTER), wy, xOf(decideT + WAIT_MAX) - xOf(decideT + QUIETEST_AFTER), 8, 's-ink3', 1, { fill: 'none' });
      T('w1L', xOf(decideT), wy + 28, '前 1 秒：一安靜就跳', 1, { cls: 'lbl', size: 12 });
      T('w3L', xOf(decideT + QUIETEST_AFTER) + 6, portrait ? wy + 28 + fs(20) : wy + 28, portrait ? '之後：接近低點也可跳' : '1 秒後：接近低點也可跳，最多等 3 秒', 1, { cls: 'lbl-muted', size: 12 });
      sc.line('dec', xOf(decideT), yE - 6, xOf(decideT), wy + 8, 's-ink2', 1, { 'stroke-width': 1.4 });
      T('decL', xOf(decideT) + 6, yE - 12, '決定要跳：差 60 ms', 1, { anchor: 'start', cls: 'lbl-strong', size: 12, halo: true });
      // 跳的那一刻
      const jumped = prog >= quietT;
      const jo = jumped ? 1 : 0;
      const xj = xOf(quietT);
      sc.line('jump', xj, yE - 6, xj, wy + 8, 's-ink', jo, { 'stroke-width': 2 });
      sc.path('xf', `M${xj - 10},${yOf(-48)}L${xj + 10},${yOf(-58)}M${xj - 10},${yOf(-58)}L${xj + 10},${yOf(-48)}`, 's-ink', jo, { 'stroke-width': 1.4 });
      T('jumpL', xj + 8, portrait ? yE + hE * 0.62 : yE + 14, `跳：交叉淡化 ${XFADE} ms`, jo, { cls: 'lbl-strong', size: 12, halo: true });
      // 下方：離目標的差，一步歸零
      // 手機上「之後…」那行在第二行，差值圖往下讓
      const yS = wy + (portrait ? Math.max(92, 38 + fs(20) + fs(12) * 1.6) : 70); const hS = 70;
      const sy = (e) => yS + hS - (e / 60) * hS;
      const sp = [[xOf(t0), sy(0)], [xOf(decideT - 0.05), sy(0)], [xOf(decideT), sy(60)], [xOf(Math.min(prog, quietT)), sy(60)]];
      if (jumped) sp.push([xj, sy(0)], [xOf(prog), sy(0)]);
      sc.path('err', poly(sp), 's-ink2', 1, { 'stroke-width': 1.6 });
      T('errL', X, yS - 8, '離目標還差（ms）：60 → 0', 1, { cls: 'lbl-muted', size: 12 });
      big(jumped ? `等了 ${(quietT - decideT).toFixed(2)} 秒` : '等安靜', 1, '這次等到換氣，再一次跳過去。');
      return;
    }

    // r5：手機卡住。縱軸＝「跟沒卡住時比，早／晚多少 ms」，這樣 200 ms 的安全距離才看得見。
    // 最前端（虛線）停住就一路往下掉；讀取頭碰到「最前端 −200」就被擋住（聲音是補的，斜紋）；
    // 資料恢復：最前端跳回，讀取頭不跟著跳，從原處照常往前。受限時間 2.4 → 3.5 s ＝ 1.1 s。
    const yC = portrait ? 70 : 50; const hC = portrait ? 360 : 380; const tA = 1; const tMax = 5.2; const vMin = -1450; const vMax = 750;
    const x0 = X + (portrait ? 34 : 40); const xOf = (s) => x0 + ((s - tA) / (tMax - tA)) * (X + WW - x0); const yOf = (ms) => yC + ((vMax - ms) / (vMax - vMin)) * hC;
    const stall0 = 2; const stall1 = 3.5; const LEAD0 = 600; const capT = stall0 + (LEAD0 - SAFETY) / 1000;   // 2.4 s
    const front = (s) => (s < stall0 || s >= stall1 ? LEAD0 : LEAD0 - (s - stall0) * 1000);
    const readAt = (s) => (s < capT ? 0 : s < stall1 ? -(s - capT) * 1000 : -(stall1 - capT) * 1000);
    const LIM = (stall1 - capT);
    const tt = lerp(1.5, tMax, step(p, 0.05, 0.9));
    const yBot = yC + hC;
    // 卡住的時段（背景）
    const band = sc.rect('stallBand', xOf(stall0), yC, xOf(Math.min(tt, stall1)) - xOf(stall0), hC, 'f-layer1', tt > stall0 ? 1 : 0);
    if (sc.shapes.firstChild !== band) sc.shapes.prepend(band);
    sc.line('ax', x0, yBot, xOf(tMax), yBot, 'axis', 1);
    sc.line('ay', x0, yC, x0, yBot, 'axis', 1);
    sc.line('zero', x0, yOf(0), xOf(tMax), yOf(0), 's-line', 1, { 'stroke-width': 1 });
    [600, 0, -600, -1200].forEach((v) => T(`ty${v}`, x0 - 6, yOf(v) + 4, `${v > 0 ? '+' : ''}${v}`, 1, { anchor: 'end', mono: true, cls: 'lbl-muted', size: 11 }));
    for (let s = 1; s <= 5; s++) T(`tx${s}`, xOf(s), yBot + Math.max(22, 6 + fs(12)), `${s} s`, 1, { anchor: 'middle', mono: true, cls: 'lbl-muted', size: 12 });
    T('axX', xOf(tMax), yBot + Math.max(46, 10 + fs(12) * 2.1), '房間時間', 1, { anchor: 'end', cls: 'lbl-muted', size: 12 });
    T('axY', X, yC - 14, '跟沒卡住時比，早（＋）或晚（−）多少 ms', 1, { cls: 'lbl-muted' });
    const fp = []; const rp = [];
    for (let s = tA; s <= tt + 1e-6; s += 0.02) {
      const sj = s >= stall1 && s - 0.02 < stall1;                 // 恢復那一刻：最前端垂直跳回
      if (sj) fp.push([xOf(stall1), yOf(LEAD0 - (stall1 - stall0) * 1000)]);
      fp.push([xOf(s), yOf(front(s))]); rp.push([xOf(s), yOf(readAt(s))]);
    }
    // 受限期間：讀取頭被擋住，播的是補出來的聲音（斜紋）
    const cA = capT; const cB = Math.min(tt, stall1);
    sc.path('conc', cB > cA ? `M${xOf(cA)},${yOf(readAt(cA)) - 7}L${xOf(cB)},${yOf(readAt(cB)) - 7}L${xOf(cB)},${yOf(readAt(cB)) + 7}L${xOf(cA)},${yOf(readAt(cA)) + 7}Z` : '', 's-voice', cB > cA ? 1 : 0, { fill: defs.hatchVoice, 'stroke-width': 1 });
    sc.path('front', poly(fp), 's-ink2', 1, { 'stroke-width': 1.6, 'stroke-dasharray': '6 3' });
    sc.path('read', poly(rp), 's-ink', 1, { 'stroke-width': 2.2 });
    T('frontL', xOf(1.08), yOf(LEAD0) + 20, portrait ? '最前端' : '最前端（最新收到的）', 1, { cls: 'lbl', size: 12 });
    T('readL', xOf(1.08), yOf(0) - 10, '讀取頭', 1, { cls: 'lbl-strong', size: 12 });
    // 安全距離：最前端和讀取頭之間 200 ms
    const so = tt > capT + 0.3 ? 1 : 0; const bx = xOf(capT + 0.3);
    sc.line('safeA', bx - 10, yOf(front(capT + 0.3)) + 2, bx - 10, yOf(readAt(capT + 0.3)) - 2, 's-ink3', so, { 'stroke-width': 1.2 });
    T('safeL', bx - 22, (yOf(front(capT + 0.3)) + yOf(readAt(capT + 0.3))) / 2 + 4, portrait ? '200' : '安全距離 200', so, { anchor: 'end', cls: 'lbl-muted', size: 12, halo: true });
    const st = tt > stall0 ? 1 : 0;
    T('stallL', xOf((stall0 + stall1) / 2), yC + 18, '手機卡住', st, { anchor: 'middle', cls: 'lbl-strong', size: 12 });
    T('concL', xOf(3.05) - 14, yOf(readAt(3.05)) + 4, portrait ? '聲音是補的' : '被擋住：這段聲音是補出來的', tt > 3.1 ? 1 : 0, { anchor: 'end', cls: 'lbl', size: 12, halo: true });
    const rec = tt > stall1 ? 1 : 0;
    T('recL', xOf(stall1) + 8, yOf(LEAD0) - 10, '資料恢復，最前端跳回', rec, { cls: 'lbl', size: 12 });
    T('noJump', xOf(stall1) + 8, yOf(readAt(stall1)) - 12, portrait ? '不跟著跳' : '讀取頭不跟著跳，照常往前', rec, { cls: 'lbl-strong', size: 12, halo: true });
    // 受限多久：2.4 → 3.5
    const lo = tt > stall1 + 0.2 ? 1 : 0; const ly = yBot - 10;
    sc.path('limBr', bracket(xOf(capT), xOf(stall1), ly, -1, 5), 's-ink2', lo, { 'stroke-width': 1.2 });
    T('limL', (xOf(capT) + xOf(stall1)) / 2, ly - 12, `受限 ${LIM.toFixed(1)} s`, lo, { anchor: 'middle', cls: 'lbl-strong', size: 12 });
    big(rec ? `受限 ${LIM.toFixed(1)} s` : '停住', 1, rec ? '資料恢復後不追、不跳，從原本的位置繼續讀。' : '手機停送：最前端停在原地，讀取頭碰到安全距離也停。');
  }
  return { update };
}
