// 4 採用：同一張時間圖。上：房間現在放哪首歌；中：量到的結果何時到；下：混音採用的值（ms）隨時間怎麼變。
// a1 新結果先當候選、核對身分 → a2 條件都過才換上，舊的留作退路 → a3 換歌，歌曲結果撤回、退回提示音
// → a4 推近確認那一刻：目標一步換好，讀取頭每秒 2 ms 走過去（採用 ≠ 聽到）。
import { lerp, step, clamp } from '../lib/motion.js';
import { Scene } from './common.js';

// 教學數值：提示音量到 195 ms；歌曲比對量到 190 ms（和測量站一致）
const PROBE = 195; const CONTENT = 190;
const PROBE_T = 4; const CONTENT_T = 14; const CONFIRM_T = 18; const SONG_T = 26;
const WALK = 2;                    // 每秒 2 ms（RUNTIME_CALIBRATION_SLEW_FRACTION 0.002）
const ARRIVE_T = CONFIRM_T + (PROBE - CONTENT) / WALK;

export function create(svg, { L, fs }) {
  const { W, portrait } = L;
  const X = portrait ? 34 : 70; const WW = W - 2 * X;
  const sc = new Scene(svg);
  const T = (k, x, y, s, o = 1, opt = {}) => sc.text(k, x, y, s, { ...opt, size: fs(opt.size ?? 13) }, o);
  const yCtx = portrait ? 34 : 30; const hCtx = portrait ? 34 : 30;          // 房間現在
  const yEv = portrait ? 140 : 132;                                           // 量到的
  const yV0 = portrait ? 268 : 226; const hV = portrait ? 180 : 210;          // 採用的值
  const vy = (v) => yV0 + ((197 - v) / 9) * hV;
  const yAx = yV0 + hV + 12;
  const yNote = yAx + (portrait ? 74 : 70);
  // 「採用」「聽到」兩個標籤放在標題下一行；手機字放大後要多留空間
  const yDec = portrait ? yV0 + Math.max(6, fs(12) * 0.85) : yV0 + 6;

  // f：各部分的透明度／開關。now：播放頭。win：[t0, t1] 時間窗
  function draw(win, now, f) {
    const [t0, t1] = win;
    const xOf = (t) => X + ((t - t0) / (t1 - t0)) * WW;
    const cx = (t) => clamp(xOf(t), X, X + WW);
    const seg = (k, a, b, y, cls, o, extra = {}) => { const xa = cx(a); const xb = cx(b); if (xb > xa) sc.line(k, xa, y, xb, y, cls, o, extra); };

    // ── 房間現在 ──
    T('ctxL', X, yCtx - 10, portrait ? '房間現在' : '房間現在：麥克風 1 · 收音 #3', 1, { cls: 'lbl-muted' });
    const songB = f.songB ? SONG_T : Infinity;
    const aEnd = Math.min(now, songB);
    if (cx(aEnd) > cx(0)) {
      sc.rect('ctxA', cx(0), yCtx, cx(aEnd) - cx(0), hCtx, 's-ink3', 1, { fill: 'none', rx: 3 });
      T('ctxAL', cx(0) + 10, yCtx + hCtx / 2 + 5, '歌 A', 1, { cls: 'lbl' });
    }
    if (now > songB) {
      sc.rect('ctxB', cx(songB), yCtx, cx(now) - cx(songB), hCtx, 's-ink', 1, { fill: 'none', rx: 3, 'stroke-width': 1.6 });
      T('ctxBL', cx(songB) + 10, yCtx + hCtx / 2 + 5, '歌 B', 1, { cls: 'lbl-strong' });
    }

    // ── 刻度與格線 ──
    const tick = t1 - t0 > 20 ? 5 : 1;
    for (let s = Math.ceil(t0 / tick) * tick; s <= t1 + 1e-6; s += tick) {
      const x = xOf(s);
      sc.line(`tk${s}`, x, yAx + 2, x, yAx + 8, 'tick', 1);
      T(`tkl${s}`, x, yAx + fs(22), `${s}${s === Math.ceil(t0 / tick) * tick ? ' s' : ''}`, 1, { anchor: 'middle', mono: true, cls: 'lbl-muted', size: 11 });
    }
    sc.line('ax', X, yAx, X + WW, yAx, 'axis', 1);
    [PROBE, CONTENT].forEach((v) => {
      sc.line(`gl${v}`, X, vy(v), X + WW, vy(v), 's-line', 0.7, { 'stroke-dasharray': '2 5' });
      T(`gll${v}`, X, vy(v) - 8, `${v} ms`, 1, { mono: true, cls: 'lbl-muted', size: 12 });
    });
    T('vL', X, yV0 - 16, portrait ? '混音採用的：人聲往前讀幾 ms' : '混音採用的：人聲往前讀幾 ms（粗線）', 1, { cls: 'lbl-muted' });

    // ── 量到的（事件）──
    T('evL', X, yEv - fs(30), '量到的結果', 1, { cls: 'lbl-muted' });
    if (now >= PROBE_T && xOf(PROBE_T) >= X - 1) {   // 時間窗捲過去就整組不畫，不留半截標籤
      const x = xOf(PROBE_T);
      sc.path('evP', `M${x},${yEv - 8}L${x + 8},${yEv}L${x},${yEv + 8}L${x - 8},${yEv}Z`, 's-ink f-ink2', 1, { 'stroke-width': 1.2 });
      T('evPL', x + 14, yEv + 5, `提示音 ${PROBE}`, 1, { cls: 'lbl' });
      sc.line('evPd', x, yEv + 10, x, vy(PROBE) - 4, 's-ink4', 1, { 'stroke-dasharray': '2 3' });
    }
    const cIn = f.content ?? 0;
    if (cIn > 0 && xOf(CONTENT_T) >= X) {
      const x = xOf(CONTENT_T); const done = now >= CONFIRM_T;
      sc.circle('evC', x, yEv, 7, done ? 'f-ink' : 's-ink', cIn, { fill: done ? null : 'none', 'stroke-width': 1.6 });
      T('evCL', x + 14, yEv + 5, `歌曲比對 ${CONTENT}${done ? '' : '：候選'}`, cIn, { cls: done ? 'lbl' : 'lbl-strong' });
      sc.line('evCd', x, yEv + 10, x, vy(CONTENT) - 4, 's-ink4', cIn, { 'stroke-dasharray': '2 3' });
      // 候選：等確認（虛線）
      seg('cand', CONTENT_T, Math.min(now, CONFIRM_T), vy(CONTENT), 's-ink2', cIn, { 'stroke-width': 2, 'stroke-dasharray': '5 4' });
    }
    // 身分核對（a1）
    if (f.ident && xOf(CONTENT_T) >= X) {
      const x = xOf(CONTENT_T);
      T('id1', x + 14, yEv + fs(26), portrait ? '歌 A · 麥克風 1 · 收音 #3' : '屬於：歌 A · 麥克風 1 · 收音 #3', f.ident, { cls: 'lbl-muted', size: 12 });
      T('id2', x + 14, yEv + fs(46), '＝ 房間現在的：可以考慮', f.ident2 ?? 0, { cls: 'lbl-strong', size: 12 });
    }

    // ── 採用的值：粗線 ──
    const pts = [[PROBE_T, PROBE]];
    if (now >= CONFIRM_T) pts.push([CONFIRM_T, PROBE], [CONFIRM_T, CONTENT]);
    if (f.songB && now >= SONG_T) pts.push([SONG_T, CONTENT], [SONG_T, PROBE]);
    pts.push([now, pts[pts.length - 1][1]]);
    const d = pts.map(([t, v], k) => `${k ? 'L' : 'M'}${cx(t).toFixed(1)},${vy(v).toFixed(1)}`).join('');
    if (now > PROBE_T) sc.path('applied', d, 's-ink', 1, { 'stroke-width': 3, 'stroke-linejoin': 'round' });
    // 舊的：留著當退路
    if (now > CONFIRM_T) {
      const until = f.songB && now > SONG_T ? SONG_T : now;
      seg('echo', CONFIRM_T, until, vy(PROBE), 's-ink3', 0.8, { 'stroke-dasharray': '4 4', 'stroke-width': 1.4 });
      T('echoL', cx(CONFIRM_T) + 10, vy(PROBE) - 10, '舊的 195：留著當退路', (f.echoL ?? 1) * clamp((now - CONFIRM_T) / 1.5), { cls: 'lbl-muted', size: 12 });
    }
    // 換歌：撤回、退回
    if (f.songB && now > SONG_T) {
      const x = xOf(SONG_T); const r = 7;
      const o1 = clamp((now - SONG_T) / 1.2);
      sc.path('xx', `M${x - r},${vy(CONTENT) - r}L${x + r},${vy(CONTENT) + r}M${x - r},${vy(CONTENT) + r}L${x + r},${vy(CONTENT) - r}`, 's-ink', o1, { 'stroke-width': 2 });
      T('xxL', x - 12, vy(CONTENT) + fs(26), portrait ? '撤回：歌 A 的結果' : '撤回：這是歌 A 的結果', o1, { anchor: 'end', cls: 'lbl-strong', size: 12 });
      const o2 = clamp((now - SONG_T - 1) / 1.2);
      T('backL', x + 12, vy(PROBE) - 10, portrait ? '退回提示音的 195' : '提示音量的不看歌：退回 195', o2, { cls: 'lbl', size: 12 });
      const o3 = clamp((now - SONG_T - 2) / 1.5);
      const xw = cx(SONG_T + 1); const xe = cx(now);
      if (xe > xw) {
        sc.rect('wait', xw, yEv - 14, xe - xw, 28, 's-ink4 dash-expected', o3, { fill: 'none', rx: 4, 'stroke-width': 1.2 });
        T('waitL', xw + 10, yEv + 5, '等歌 B 重新比對', o3, { cls: 'lbl-muted', size: 12 });
      }
    }
    // 讀取頭實際讀到（a4）
    if (f.actual) {
      const until = lerp(CONFIRM_T, Math.min(now, ARRIVE_T + 1.5), f.actual);
      const ap = [[Math.max(t0, PROBE_T), PROBE], [CONFIRM_T, PROBE]];
      if (until > CONFIRM_T) ap.push([Math.min(until, ARRIVE_T), PROBE - Math.min(until - CONFIRM_T, ARRIVE_T - CONFIRM_T) * WALK]);
      if (until > ARRIVE_T) ap.push([until, CONTENT]);
      sc.path('actual', ap.map(([t, v], k) => `${k ? 'L' : 'M'}${cx(t).toFixed(1)},${vy(v).toFixed(1)}`).join(''), 's-voice', 1, { 'stroke-width': 2, 'stroke-dasharray': '6 4', fill: 'none' });
    }

    // ── 播放頭 ──
    if (f.head !== 0 && xOf(now) <= X + WW + 0.5) {
      sc.line('now', xOf(now), yCtx - 4, xOf(now), yCtx + hCtx + 4, 's-ink', 1, { 'stroke-width': 1.6 });
      sc.line('now2', xOf(now), yV0 - 6, xOf(now), yAx - 2, 's-ink3', 0.9, { 'stroke-width': 1 });
    }
    return xOf;
  }

  function update(i, p) {
    const t = i + p;
    sc.begin(i);
    const full = [0, 40];

    if (t < 1) {
      // a1：新結果先當候選，核對身分
      const now = lerp(8, 15, step(p, 0.05, 0.9));
      draw(full, now, { content: clamp((now - CONTENT_T) / 0.6), ident: clamp((now - CONTENT_T - 0.3) / 0.6), ident2: clamp((now - CONTENT_T - 0.7) / 0.5) });
      T('note', X, yNote, portrait ? '新結果先當候選，核對身分。' : '新量到的不直接用：先當候選，核對它屬於哪首歌、哪次收音。', step(p, 0.75, 0.9), { cls: 'lbl' });
      return;
    }

    if (t < 2) {
      // a2：三個條件依序亮起；都過了才換上，舊的留作退路
      const now = lerp(15, 22, step(p, 0.05, 0.95));
      draw(full, now, { content: 1 });
      const checks = portrait ? ['五段同意', '差 ≥ 0.05', '和現在相同'] : ['五段都同意', '最像比第二像高 0.05 以上', '歌、麥克風、收音和現在相同'];
      let xk = X;
      checks.forEach((s, k) => {
        const o = clamp((now - 15.8 - k * 0.7) / 0.4);
        sc.circle(`ck${k}`, xk + 6, yNote - 5, 6, o >= 1 ? 'f-ink2' : 's-ink3', 1, { fill: o >= 1 ? null : 'none', 'stroke-width': 1.3 });
        T(`ckl${k}`, xk + 18, yNote, s, 0.45 + 0.55 * o, { cls: o >= 1 ? 'lbl' : 'lbl-muted', size: 12 });
        xk = portrait ? X + (k + 1) * (WW / 3) : xk + fs(12) * s.length * 0.95 + 40;
      });
      T('swapL', X, yNote + fs(28), '都通過才換上，檢查期間繼續用舊的。', clamp((now - CONFIRM_T) / 1), { cls: 'lbl' });
      return;
    }

    if (t < 3) {
      // a3：換歌 → 歌曲結果撤回，退回提示音，等新歌重新比對
      const now = lerp(22, 34, step(p, 0.05, 0.9));
      draw(full, now, { content: 1, songB: true, echoL: 0 });
      T('note', X, yNote, '麥克風和播放路徑沒變：提示音的結果仍適用。', clamp((now - SONG_T - 2) / 1.5), { cls: 'lbl' });
      return;
    }

    // a4：回到確認那一刻，推近：目標一步換好，讀取頭每秒 2 ms 走過去
    const z = step(p, 0.05, 0.35);
    const win = [lerp(0, 15, z), lerp(40, 23, z)];
    const xOf = draw(win, 22.5, { content: 1, echoL: 1 - z, actual: step(p, 0.35, 0.75), head: 0 });
    const lo = step(p, 0.3, 0.45);
    T('back', X, yEv + fs(30), '回到確認那一刻（不換歌）', 1 - step(p, 0.3, 0.4), { cls: 'lbl-muted', size: 12 });
    // 參考線避開粗線的垂直段（疊在一起時重繪的反鋸齒會不同）
    sc.line('decV', xOf(CONFIRM_T), yV0 - 4, xOf(CONFIRM_T), vy(PROBE) - 8, 's-ink2', lo, { 'stroke-width': 1.2 });
    sc.line('decV2', xOf(CONFIRM_T), vy(CONTENT) + 8, xOf(CONFIRM_T), yAx - 2, 's-ink2', lo, { 'stroke-width': 1.2 });
    T('decL', xOf(CONFIRM_T) + (portrait ? 8 : -8), yDec, '採用：決定好了', lo, { anchor: portrait ? 'start' : 'end', cls: 'lbl-strong', size: 12 });
    const ho = step(p, 0.7, 0.85);
    sc.line('hearV', xOf(ARRIVE_T), yV0 - 4, xOf(ARRIVE_T), yAx - 2, 's-voice', ho, { 'stroke-width': 1.2, 'stroke-dasharray': '3 3' });
    T('hearL', xOf(ARRIVE_T) + 8, yDec, portrait ? `聽到：${(ARRIVE_T - CONFIRM_T).toFixed(1)} 秒後` : `聽到：${(ARRIVE_T - CONFIRM_T).toFixed(1)} 秒後讀取頭才到`, ho, { cls: 'lbl-strong', size: 12 });
    T('legT', X, yNote, '粗線：目標，一步換好', lo, { cls: 'lbl', size: 12 });
    T('legA', X + (portrait ? 0 : fs(170)), portrait ? yNote + fs(22) : yNote, `虛線：讀取頭實際讀到，每秒走 ${WALK} ms（下一站細看）`, step(p, 0.4, 0.55), { cls: 'lbl', size: 12 });
  }
  return { update };
}
