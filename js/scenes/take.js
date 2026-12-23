// 7 錄音：k1 在輸出上接一條線 → k2 三個檔 → k3 缺過的地方記帳 → k4 同一拍在五把尺上的讀數
import { g, capsule, bracket } from '../lib/svg.js';
import { lerp, step, clamp } from '../lib/motion.js';
import { Strip, Scene, HERO_T, BEAT, ENV_RATE, n0 } from './common.js';

const SR = 48000;

export function create(svg, { L, replay, defs, fs }) {
  const { W, portrait } = L;
  const v = replay.visual;
  const X = portrait ? 34 : 70; const WW = W - 2 * X;
  const waves = g({}); svg.append(waves);
  const sc = new Scene(svg);
  const T = (k, x, y, s, o = 1, opt = {}) => sc.text(k, x, y, s, { ...opt, size: fs(opt.size ?? 13) }, o);
  const out = v.song.map(([lo, hi], k) => [lo + v.voice[k][0] * 0.8, hi + v.voice[k][1] * 0.8]);
  const mk = (env, cls) => new Strip(waves, env, { cls });
  const S = { out: mk(out, 'f-output'), out2: mk(out, 'f-output'), fMix: mk(out, 'f-output'), fBk: mk(v.song, 'f-backing'), raw: mk(v.voice, 'f-voice'), rd1: mk(v.voice, 'f-voice'), rd2: mk(v.voice, 'f-voice'), fv1: mk(v.voice, 'f-voice'), fv2: mk(v.voice, 'f-voice'), kRaw: mk(v.voice, 'f-voice'), kPlay: mk(v.voice, 'f-voice') };

  S.out.path.signal.source='room-mix';
  // 檔案外形：右上角折起的紙
  const fileShape = (x, y, w, h) => `M${x},${y}H${x + w - 14}L${x + w},${y + 14}V${y + h}H${x}Z M${x + w - 14},${y}V${y + 14}H${x + w}`;

  function update(i, p) {
    const t = i + p;
    sc.begin(i); for (const s of Object.values(S)) s.opacity = 0;
    const t0 = HERO_T - 0.8; const t1 = HERO_T + 1.6;

    if (t < 1) {
      // k1：同一批點，分一條線出去
      const y1 = portrait ? 80 : 70; const h = portrait ? 80 : 90;
      const yF = portrait ? 290 : 290; const hF = portrait ? 100 : 110;
      S.out.draw(t0, t1, X, y1, WW, h); S.out.opacity = 1;
      T('l1', X, y1 - 12, '主機送出的混音', 1, { cls: 'lbl-strong' });
      sc.path('toL', `M${X + WW - 4},${y1 + h / 2}h${portrait ? 0 : 30}`, 's-output', portrait ? 0 : 1, { 'stroke-width': 2, 'marker-end': defs.arrow });
      // 分接：同樣的點往下複製
      const tap = step(p, 0.1, 0.5);
      const xt = X + WW * 0.18;
      sc.path('tap', `M${xt},${y1 + h + 4}V${lerp(y1 + h + 4, yF - 8, tap)}`, 's-output', 1, { 'stroke-width': 1.8, 'marker-end': tap > 0.95 ? defs.arrow : null });
      sc.circle('tapDot', xt, y1 + h + 4, 4, 'f-output', 1);
      T('tapL', xt + 10, (y1 + h + yF) / 2, '錄下同一份主機混音', tap, { cls: 'lbl' });
      const fo = step(p, 0.4, 0.65);
      sc.path('file', fileShape(X, yF, WW, hF), 's-ink2', fo, { fill: 'none', 'stroke-width': 1.4 });
      S.out2.draw(t0, lerp(t0, t1, fo), X + 12, yF + 18, (WW - 24) * fo, hF - 36); S.out2.opacity = fo;
      T('fileL', X, yF + hF + fs(22), '錄音檔', fo, { cls: 'lbl-strong' });
      // 錄音期間照常
      const items = ['讀取頭不會因為按錄音而跳', '對齊不停', '暫停新提示音'];
      const cy = yF + hF + fs(52);
      items.forEach((s, k) => {
        const o = step(p, 0.6 + k * 0.08, 0.72 + k * 0.08); const x = portrait ? X : X + k * (WW / 3);
        const y = portrait ? cy + k * fs(22) : cy;
        sc.circle(`ok${k}`, x + 6, y - 5, 5, 'f-ink2', o);
        T(`okl${k}`, x + 18, y, s, o, { cls: 'lbl', size: 12 });
      });
      T('probeWait', portrait ? X : X, portrait ? cy + 3 * fs(22) : cy + fs(26), '只有會出聲的提示音，等錄完再播', step(p, 0.85, 0.95), { cls: 'lbl-muted', size: 12 });
      return;
    }

    if (t < 2) {
      // k2：分軌取自「讀出來的人聲」。讀取時跳過的字，分軌和混音裡都沒有；收到的原始人聲不另存。
      const W0 = HERO_T - 0.9; const W1 = HERO_T + 1.1; const sp = W1 - W0;
      const wA = HERO_T + 0.05; const wB = wA + 0.3;
      const xOf = (tt) => X + ((tt - W0) / sp) * WW;
      const yR = portrait ? 64 : 56; const hR = portrait ? 66 : 74;
      const yO = portrait ? 220 : 206; const hO = hR;
      const a1 = step(p, 0.02, 0.15); const b1 = step(p, 0.18, 0.42); const c1 = step(p, 0.45, 0.68); const d1 = step(p, 0.7, 0.88);
      S.raw.draw(W0, W1, X, yR, WW, hR); S.raw.opacity = a1;
      T('rawL', X, yR - 12, '收到的人聲', a1, { cls: 'lbl-muted' });
      sc.rect('word', xOf(wA), yR - 6, xOf(wB) - xOf(wA), hR + 12, 's-ink', a1, { fill: 'none', rx: 4, 'stroke-width': 1.8 });
      T('wordL', xOf(wA) + 4, yR - 12, '這個字', a1, { cls: 'lbl-strong' });
      const xs = xOf(wA);
      S.rd1.draw(W0, wA, X, yO, xs - X, hO); S.rd1.opacity = b1;
      S.rd2.draw(wB, wB + (W1 - wA), xs, yO, X + WW - xs, hO); S.rd2.opacity = b1;
      T('rdL', X, yO - 12, portrait ? '讀出來的人聲' : '讀出來的人聲：已選好位置、調過音量', b1, { cls: 'lbl-muted' });
      sc.line('pjA', xOf(wA), yR + hR + 8, xs, yO - 8, 's-ink3', b1, { 'stroke-dasharray': '3 3' });
      sc.line('pjB', xOf(wB), yR + hR + 8, xs, yO - 8, 's-ink3', b1, { 'stroke-dasharray': '3 3' });
      sc.line('seam', xs, yO - 8, xs, yO + hO + 8, 's-ink', b1, { 'stroke-width': 1.8 });
      T('seamL', xs - 8, yO + hO + fs(22), '讀取頭在這裡跳過去', b1, { anchor: 'end', cls: 'lbl-strong', size: 12 });
      // 四個檔：人聲分軌、伴奏分軌、混好的、（沒有）原始收音
      const yF = portrait ? 404 : 384; const hF = portrait ? 104 : 116; const gap = portrait ? 10 : 18; const fw = (WW - gap * 3) / 4;
      const fx = (k) => X + k * (fw + gap);
      const fo = [c1, c1, c1, d1];
      [[portrait ? '人聲' : '人聲分軌', 's-ink'], [portrait ? '伴奏' : '伴奏分軌', 's-ink2'], ['混好的', 's-ink2'], [portrait ? '原始' : '原始收音', 's-ink4 dash-expected']].forEach(([name, cls], k) => {
        sc.path(`f${k}`, fileShape(fx(k), yF, fw, hF), cls, fo[k], { fill: 'none', 'stroke-width': k ? 1.3 : 1.6 });
        T(`fn${k}`, fx(k), yF - 12, name, fo[k], { cls: k === 3 ? 'lbl-muted' : 'lbl-strong' });
      });
      // 人聲分軌：同樣跳過那個字
      const ix = fx(0) + 10; const iw = fw - 20; const fs0 = ix + iw * ((wA - W0) / sp);
      S.fv1.draw(W0, wA, ix, yF + 22, fs0 - ix, hF - 44); S.fv1.opacity = c1;
      S.fv2.draw(wB, wB + (W1 - wA), fs0, yF + 22, ix + iw - fs0, hF - 44); S.fv2.opacity = c1;
      sc.line('fseam', fs0, yF + 16, fs0, yF + hF - 16, 's-ink', c1, { 'stroke-width': 1.4 });
      S.fBk.draw(W0, W1, fx(1) + 10, yF + 22, fw - 20, hF - 44); S.fBk.opacity = c1;
      S.fMix.draw(W0, W1, fx(2) + 10, yF + 22, fw - 20, hF - 44); S.fMix.opacity = c1;
      T('none', fx(3) + fw / 2, yF + hF / 2 + 5, portrait ? '不另存' : '沒有這個檔', d1, { anchor: 'middle', cls: 'lbl-muted' });
      // 從哪裡取出
      [0, 2].forEach((k) => sc.path(`ar${k}`, `M${fx(k) + fw / 2},${yO + hO + (k ? 40 : 12)}V${yF - (portrait ? 42 : 30)}`, 's-ink2', c1, { 'stroke-width': 1.4, 'marker-end': defs.arrow }));
      T('note', X, yF + hF + fs(36), portrait ? '分軌取自讀出來的聲音：跳過的字找不回來。' : '分軌取自讀出來的聲音：當時跳過的字，靠分軌也找不回來。', d1, { cls: 'lbl' });
      return;
    }

    if (t < 3) {
      // k3：三列對同一條示意軸：收到的、播出的、記下來的。兩個例子分開記，不加總。
      const span = 6; const xOf = (s) => X + (s / span) * WW;
      const G = [1.4, 0.04]; const R = [3.0, 1.1];
      const yA = portrait ? 64 : 56; const h = portrait ? 62 : 66; const yB = yA + h + (portrait ? Math.max(70, fs(20) + fs(12) * 0.9 + 22) : 62);   // 例一（列下）和例二（列上）不能疊在一起
      const yC = yB + h + (portrait ? 74 : 66);
      const a1 = step(p, 0.05, 0.25); const b1 = step(p, 0.25, 0.5); const c1 = step(p, 0.5, 0.72); const d1 = step(p, 0.75, 0.92);
      S.kRaw.draw(1.0, 1.0 + span, X, yA, WW, h); S.kRaw.opacity = 1;
      T('lA', X, yA - 12, portrait ? '收到的人聲' : '收到的人聲（兩個例子放在同一條示意軸上）', 1, { cls: 'lbl-muted' });
      const gx = xOf(G[0]); const gw = Math.max(6, xOf(G[0] + G[1]) - gx);
      sc.rect('gapA', gx, yA - 4, gw, h + 8, 's-voice', a1, { fill: defs.hatchVoice, 'stroke-width': 1.2 });
      T('gapAL', gx + gw + 8, yA + h + fs(20), portrait ? '例一：缺 40 ms' : '例一（傳輸 t4）：缺了 40 ms', a1, { cls: 'lbl', size: 12 });
      S.kPlay.draw(1.0, 1.0 + span, X, yB, WW, h); S.kPlay.opacity = b1;
      T('lB', X, yB - 12, '實際播出的', b1, { cls: 'lbl-muted' });
      sc.rect('gapB', gx, yB - 4, gw, h + 8, 's-ink', b1, { fill: 'none', 'stroke-width': 1.4 });
      T('gapBL', gx + gw + 8, yB + h + fs(20), portrait ? '補上了，聽起來連續' : '補上了：聽起來連續', b1, { cls: 'lbl', size: 12 });
      const rx = xOf(R[0]); const rw = xOf(R[0] + R[1]) - rx;
      sc.rect('lim', rx, yB - 4, rw, h + 8, 's-ink3', b1, { fill: defs.hatch, 'stroke-width': 1.2 });
      T('limL', rx, portrait ? yB - 12 : yB + h + fs(20), portrait ? '例二：受限 1.1 秒' : '例二（對齊 r5）：讀取位置受限 1.1 秒', b1, { cls: 'lbl', size: 12 });
      // 記下來的：兩本帳
      T('lC', X, yC - Math.max(12, 8 + fs(13) * 0.5), '品質紀錄', c1, { cls: 'lbl-muted' });
      const bx = X + fs(portrait ? 120 : 150); const unit = (WW - (bx - X) - fs(80)) / 1.2;
      [['原始資料缺失', G[1], 's-voice', defs.hatchVoice, '40 ms'], ['讀取位置受限', R[1], 's-ink3', defs.hatch, '1.1 s']].forEach(([name, v, cls, fill, lbl], k) => {
        const y = yC + k * fs(30);
        T(`cn${k}`, X, y + 13, name, c1, { cls: 'lbl' });
        sc.rect(`cb${k}`, bx, y, Math.max(4, v * unit) * c1, 18, cls, c1, { fill, 'stroke-width': 1.2 });
        T(`cv${k}`, bx + Math.max(4, v * unit) + 8, y + 14, lbl, c1, { cls: 'lbl-strong', mono: true, size: 12 });
      });
      const ny = yC + 2 * fs(30) + fs(14);
      T('sum', X, ny, '加總 1.14 s', d1, { cls: 'lbl-muted', mono: true, size: 12 });
      sc.line('sumX', X - 2, ny - 4, X + fs(80), ny - 4, 's-ink2', d1, { 'stroke-width': 1.4 });
      T('sumN', X + fs(96), ny, portrait ? '兩種不能相加' : '兩種情況意思不同，不能相加成一個分數', d1, { cls: 'lbl', size: 12 });
      return;
    }

    // k4：五把尺。同一拍往下穿過每一把尺，各讀出一個數字
    const rows = [
      [portrait ? '收音：第幾個點' : '收音：第幾個點', (139200).toLocaleString('en-US'), 960 * 2, 'f-voice'],
      ['傳輸：第幾個封包', '#145', 960, 'f-voice'],
      [portrait ? '房間時間軸' : '房間時間軸上的位置', (595200).toLocaleString('en-US'), 960 * 2, 'f-ink2'],
      [portrait ? '輸出' : '輸出：房間 − 9,120 點（190 ms）', (586080).toLocaleString('en-US'), 960 * 2, 'f-output'],
      ['錄音檔：第幾秒', '2.000 s', 0, 'f-output'],
    ];
    const y0 = portrait ? 80 : 74; const gap = portrait ? 100 : 100; const xb = X + WW * (portrait ? 0.56 : 0.58);
    const down = lerp(0, rows.length - 0.2, step(p, 0.08, 0.85));
    rows.forEach(([name, val, , cls], k) => {
      const y = y0 + k * gap;
      // 每把尺的刻度間距不同：同一拍在不同單位下的讀數
      const tick = [26, 56, 34, 34, 70][k]; const off = [0, 18, 9, 22, 14][k];
      sc.line(`ax${k}`, X, y, X + WW, y, 's-strong', 1, { 'stroke-width': 1.2 });
      for (let j = 0; j < 40; j++) { const x = X + off + j * tick; if (x > X + WW) break; sc.line(`t${k}-${j}`, x, y - 5, x, y + 5, 'tick', 1); }
      T(`n${k}`, X, y - 14, name, 1, { cls: 'lbl-muted', size: 12 });
      const o = clamp(down - k + 0.6);
      T(`v${k}`, xb + 12, y - 12, val, o, { cls: 'lbl-strong', mono: true, size: 15 });
      sc.circle(`d${k}`, xb, y, 6, cls, o);
    });
    // 往下走的拍
    const yHead = y0 + Math.min(down, rows.length - 1) * gap;
    const yBeamL = y0 - 12 - fs(15) * 0.95 - 6;   // 放在第一個讀數上方，字放大時一起往上
    sc.line('beam', xb, yBeamL + 6, xb, yHead, 's-ink', 1, { 'stroke-width': 1.6 });
    T('beamL', xb, yBeamL, '這一拍', 1, { anchor: 'middle', cls: 'lbl-strong' });
    T('note', X, y0 + rows.length * gap - 20, '同一拍的五種座標（示意數字）', step(p, 0.85, 0.98), { cls: 'lbl' });
  }
  return { update };
}
