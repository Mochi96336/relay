// 3 測量：差多少？三種量法。m2–m4、m6–m7 的曲線與數字都是 Relay 函式實際算出（replay.json）。
import { g, wavePath, poly, bracket, capsule } from '../lib/svg.js';
import { lerp, step, clamp, seg } from '../lib/motion.js';
import { Strip, Scene, HERO_T, n0 } from './common.js';

const OFF = 0.19;                 // 人聲比伴奏晚 190 ms（和內容校準實測一致）
const PATH_V = 245; const PATH_B = 130; const DELTA = 80;   // 教學：提示音量到 245 − 130 + 80 = 195；之後比歌曲修成 190（採用站）

export function create(svg, { L, replay, defs, fs, big }) {
  const { W, portrait } = L;
  const v = replay.visual; const ch = replay.chime; const ps = replay.probeSearch; const ct = replay.content;
  const X = portrait ? 34 : 70; const WW = W - 2 * X;
  const waves = g({}); svg.append(waves);
  const sc = new Scene(svg);
  const S = {
    song: new Strip(waves, v.song, { cls: 'f-backing' }),
    voice: new Strip(waves, v.voice, { cls: 'f-voice' }),
    mic: new Strip(waves, ps.micEnvelope, { cls: 'f-voice', rate: 200 }),
    cB: new Strip(waves, ct.varied.backingEnvelope, { cls: 'f-backing', rate: 60 }),
    cM: new Strip(waves, ct.varied.micEnvelope, { cls: 'f-voice', rate: 60 }),
    rB: new Strip(waves, ct.repetitive.backingEnvelope, { cls: 'f-backing', rate: 60 }),
    rM: new Strip(waves, ct.repetitive.micEnvelope, { cls: 'f-voice', rate: 60 }),
  };
  const T = (k, x, y, s, o = 1, opt = {}) => sc.text(k, x, y, s, { ...opt, size: fs(opt.size ?? 13) }, o);

  // 提示音的輪廓（真實 envelope）畫在 (x, y, w, h)，只畫到 upto（0–1）
  const chimePath = (x, y, w, h, upto = 1, gain = 1) => wavePath(ch.envelope, x, y, w * upto, h, 0, Math.max(2, Math.round(ch.envelope.length * upto)), gain);

  function update(i, p) {
    const t = i + p;
    sc.begin(i); for (const s of Object.values(S)) s.opacity = 0;

    if (t < 1) {
      // m1：同一拍沒有對齊
      const q = p; const t0 = HERO_T - 1.1; const t1 = HERO_T + 1.5; const span = t1 - t0;
      const yB = portrait ? 70 : 64; const yV = portrait ? 230 : 228; const h = portrait ? 90 : 92;
      const xOf = (tt) => X + ((tt - t0) / span) * WW;
      const slide = step(q, 0.08, 0.45);
      S.song.draw(t0, t1, X, yB, WW, h); S.song.opacity = 1;
      S.voice.draw(t0 - OFF * slide, t1 - OFF * slide, X, yV, WW, h); S.voice.opacity = 1;
      T('lB', X, yB - 12, '伴奏：Robot 錄到的', 1, { cls: 'lbl-muted' });
      T('lV', X, yV - 12, '人聲：手機錄到的，到主機時', 1, { cls: 'lbl-muted' });
      const xb = xOf(HERO_T); const xv = xOf(HERO_T + OFF * slide); const bw = xOf(HERO_T + 0.625) - xb;
      sc.rect('hB', xb, yB - 4, bw, h + 8, 's-ink', 1, { fill: 'none', 'stroke-width': 1.6, rx: 4 });
      sc.rect('hVe', xb, yV - 4, bw, h + 8, 's-ink3 dash-expected', step(q, 0.1, 0.3), { fill: 'none', 'stroke-width': 1.3, rx: 4 });
      sc.rect('hV', xv, yV - 4, bw, h + 8, 's-ink', 1, { fill: 'none', 'stroke-width': 1.6, rx: 4 });
      T('tB', xb + 2, yB - 12, '這一拍', 1, { cls: 'lbl-strong', size: 12, anchor: 'start' });
      const gap = step(q, 0.4, 0.6);
      const by = yV + h + 26;
      sc.path('br', bracket(xb, xv, by, -1, 8), 's-ink', gap, { 'stroke-width': 1.4 });
      T('brl', (xb + xv) / 2, by + 22, '差多少？', gap, { anchor: 'middle', cls: 'lbl-strong' });
      T('exp', xb + bw + 8, yV + h / 2 + 4, portrait ? '' : '虛線：該在的位置', step(q, 0.2, 0.4) * (1 - gap), { cls: 'lbl-muted', size: 12 });
      // 三種量法
      const my = portrait ? 480 : 474; const cw = (WW - 2 * 16) / 3;
      ['一　提示音', '二　歌曲本身', '三　播放器位置'].forEach((s, k) => {
        const o = step(q, 0.6 + k * 0.08, 0.75 + k * 0.08);
        const x = X + k * (cw + 16);
        sc.path(`m${k}`, capsule(x, my, cw, portrait ? 50 : 40), k === 2 ? 's-ink3 dash-expected' : 's-ink2', o, { 'stroke-width': 1.4 });
        T(`mt${k}`, x + cw / 2, my + (portrait ? 31 : 26), s, o, { anchor: 'middle', cls: k === 2 ? 'lbl-muted' : 'lbl' });
      });
      big('差多少？', step(q, 0.45, 0.6), '同一拍，人聲到主機比伴奏晚。有三種方法量。', step(q, 0.6, 0.8));
      T('mnote', X + 2 * (cw + 16) + cw / 2, my + (portrait ? 76 : 62), '只當備援', step(q, 0.8, 0.95), { anchor: 'middle', cls: 'lbl-muted', size: 12 });
      return;
    }

    if (t < 2) {
      // m2：提示音。三個音逐一出現，間隔不等
      const q = p;
      const y = portrait ? 90 : 76; const h = portrait ? 250 : 270; const len = ch.lengthMs;
      const xOf = (ms) => X + (ms / len) * WW;
      const upto = step(q, 0.05, 0.6);
      sc.path('env', chimePath(X, y, WW, h, upto, 1.6), 'f-ink2', 1);
      sc.line('ax', X, y + h / 2, X + WW, y + h / 2, 'axis', 1);
      const names = [['Do', 'C6'], ['Mi', 'E6'], ['Sol', 'G6']];
      ch.notes.forEach((n, k) => {
        const o = upto * len >= n.offsetMs + 8 ? step(q, 0.05 + (n.offsetMs / len) * 0.55, 0.15 + (n.offsetMs / len) * 0.55) : 0;
        const x = xOf(n.offsetMs);
        sc.line(`nl${k}`, x, y - 26, x, y + h + 10, 's-ink', o, { 'stroke-width': 1.5 });
        T(`nt${k}`, x + 6, y - 14, portrait ? names[k][0] : `${names[k][0]}　${n0(n.frequencyHz)} Hz`, o, { cls: 'lbl-strong' });
        if (portrait) T(`nf${k}`, x + 6, y - 12 + fs(12) * 1.05, `${n0(n.frequencyHz)}`, o, { cls: 'lbl-muted', size: 12, mono: true });
      });
      // 間隔
      const gy = y + h + 46; const go = step(q, 0.62, 0.8);
      const n = ch.notes;
      [[0, 1], [1, 2]].forEach(([a, b], k) => {
        sc.path(`g${k}`, bracket(xOf(n[a].offsetMs), xOf(n[b].offsetMs), gy, -1, 8), 's-ink2', go, { 'stroke-width': 1.3 });
        T(`gt${k}`, (xOf(n[a].offsetMs) + xOf(n[b].offsetMs)) / 2, gy + 22, `${n[b].offsetMs - n[a].offsetMs} ms`, go, { anchor: 'middle', mono: true });
      });
      T('gn', X, gy + 70, '三音間距不同，錯開後最多對上一個。', step(q, 0.75, 0.92), { cls: 'lbl' });
      big(`${len} ms`, step(q, 0.55, 0.8), '整段提示音的長度。', step(q, 0.6, 0.85));
      return;
    }

    if (t < 4) {
      // m3：在錄音裡滑動比對 → m4：三個音都要在那裡開頭
      const m4 = t >= 3; const q = m4 ? 1 : p; const q4 = m4 ? p : 0;
      const len = ps.windowMs; const xOf = (ms) => X + (ms / len) * WW;
      const up = step(q4, 0.05, 0.35);                        // m4：圖往上推，騰出下方
      const yM = portrait ? 90 : 70; const hM = portrait ? 110 : 110;
      const yC = lerp(portrait ? 280 : 260, portrait ? 90 : 76, up); const hC = portrait ? 180 : 200;
      S.mic.draw(0, len / 1000, X, yM, WW, hM, 1.6); S.mic.opacity = 1 - up;
      T('lm', X, yM - 12, `手機錄到的 ${len / 1000} 秒：歌聲、伴奏和提示音`, 1 - up, { cls: 'lbl-muted' });
      // 範本滑過去
      const s = lerp(0, ps.found.ms, step(q, 0.08, 0.78));
      const tw = (ch.lengthMs / len) * WW;
      sc.path('tpl', chimePath(xOf(s), yM, tw, hM, 1, 1.4), 's-ink', 1 - up, { 'stroke-width': 1.2, fill: 'none' });
      sc.rect('tplBox', xOf(s), yM - 6, tw, hM + 12, 's-ink3', (1 - up) * 0.9, { fill: 'none', rx: 3, 'stroke-dasharray': '2 3' });
      T('tplL', xOf(s) + tw / 2, yM + hM + 22, '提示音的樣子', (1 - up) * (1 - step(q, 0.8, 0.9)), { anchor: 'middle', cls: 'lbl', size: 12 });
      // 相關曲線（實際算出）：畫到 s
      const cy = (c) => yC + hC - ((c + 0.2) / 1.2) * hC;
      const pts = ps.curve.filter(([ms]) => ms <= Math.max(s, m4 ? 99999 : s)).map(([ms, c]) => [xOf(ms), cy(c)]);
      if (pts.length > 1) sc.path('curve', poly(pts), 's-ink', 1, { 'stroke-width': 1.6 });
      const cEnd = X + ps.curve[ps.curve.length - 1][0] / len * WW;
      sc.line('c0', X, cy(0), cEnd, cy(0), 'axis', 1);
      sc.line('c0b', cEnd, cy(0), X + WW, cy(0), 's-ink4', 1, { 'stroke-dasharray': '2 4' });
      T('c0bL', X + WW, cy(0) + 34, '再往後，剩下的錄音放不下整段提示音', portrait ? 0 : step(q, 0.85, 1), { anchor: 'end', cls: 'lbl-muted', size: 11 });
      T('cl', X, yC - 10, '每 5 ms 算一次：有多像（0 到 1）', 1, { cls: 'lbl-muted' });
      sc.line('cur', xOf(s), yM - 6, xOf(s), cy(0) + 6, 's-ink3', (1 - up) * (1 - step(q, 0.85, 1)), { 'stroke-dasharray': '2 3' });
      // 找到了
      const fo = step(q, 0.8, 0.95);
      const xp = xOf(ps.found.ms);
      sc.circle('pk', xp, cy(ps.found.correlation), 5, 'f-ink', fo);
      T('pkl', xp + 10, cy(ps.found.correlation) + 4, `最像：${ps.found.ms} ms（${ps.found.correlation.toFixed(2)}）`, fo, { cls: 'lbl-strong' });
      if (!m4) { big(`${ps.found.ms} ms`, step(q, 0.82, 0.97), '提示音在錄音裡的位置。'); return; }

      // m4：第二像的地方，也拿出來檢查
      const ru = ps.noteStart.atRunnerUp; const ruC = (ps.curve.find(([ms]) => ms === ru.ms) || [0, 0])[1];
      const xr = xOf(ru.ms); const ro = step(q4, 0.3, 0.45);
      sc.circle('ru', xr, cy(ruC), 4.5, 's-ink2', ro, { fill: 'none', 'stroke-width': 1.5 });
      T('rul', xr + 10, cy(ruC) - 8, `第二像：${ru.ms} ms`, ro, { cls: 'lbl' });
      // 量尺：最弱那個音，比之前響幾倍（對數刻度）
      const gy = portrait ? 360 : 374; const gh = portrait ? 36 : 32; const gx = X + (portrait ? 0 : 150); const gw = X + WW - gx - (portrait ? fs(45) : 0);
      const lx = (r) => gx + ((Math.log10(r) - Math.log10(0.5)) / (Math.log10(40) - Math.log10(0.5))) * gw;
      const go = step(q4, 0.4, 0.55);
      const ay = gy + 2 * gh + 44;
      const ayU = ay + Math.max(34, 8 + fs(11) * 2.1); const ayM = portrait ? ayU + 6 + fs(12) * 1.15 : gy - 12;
      sc.line('min', lx(1.2), gy - 24, lx(1.2), portrait ? ayM - fs(12) : gy + 2 * gh + 44, 's-ink', go, { 'stroke-dasharray': '4 3', 'stroke-width': 1.4 });
      // 對數刻度：1 倍＝沒變
      sc.line('lax', gx, ay, gx + gw, ay, 'axis', go);
      [0.5, 1, 2, 5, 10, 20, 40].forEach((r) => { sc.line(`lt${r}`, lx(r), ay, lx(r), ay + 5, 'tick', go); T(`ltl${r}`, lx(r), ay + Math.max(18, 4 + fs(11)), portrait && (r === 5 || r === 20 || r === 40) ? '' : `${r}`, go, { anchor: 'middle', mono: true, cls: 'lbl-muted', size: 11 }); });
      T('ltu', gx + gw, ayU, '倍（1 ＝ 沒變）', go, { anchor: 'end', cls: 'lbl-muted', size: 11 });
      T('minl', lx(1.2) + 6, ayM, '門檻 1.2 倍：每個音都要過', go, { cls: 'lbl-strong', size: 12 });
      const rows = [[ps.found.ms, ps.noteStart.atTrue, 's-ink f-ink2', xp, cy(ps.found.correlation)], [ru.ms, ru.value, 's-ink2', xr, cy(ruC)]];
      rows.forEach(([ms, ratio, cls, px, py], k) => {
        const y = gy + k * (gh + 34);
        const grow = step(q4, 0.5 + k * 0.15, 0.7 + k * 0.15);
        const xa = lx(1.2); const xb = lerp(xa, lx(ratio), grow);
        sc.rect(`bar${k}`, Math.min(xa, xb), y, Math.abs(xb - xa), gh, cls, go, { rx: 3, fill: k ? 'none' : null, 'stroke-width': 1.4 });
        T(`bl${k}`, portrait ? X : X, portrait ? y - 8 : y + gh / 2 + 5, portrait ? `${ms} ms 那裡` : `${ms} ms 那裡`, go, { cls: 'lbl' });
        T(`bv${k}`, Math.max(xa, xb) + 8, y + gh / 2 + 5, `${ratio >= 10 ? ratio.toFixed(1) : ratio.toFixed(2)} 倍${portrait && k ? '：不是這裡' : ''}`, grow, { cls: k ? 'lbl' : 'lbl-strong', mono: true });
        sc.path(`lead${k}`, `M${px},${py + 8}V${y - (portrait ? 26 : 8)}`, 's-ink4', go * 0.8, { 'stroke-dasharray': '2 3' });
      });
      T('gt', X, portrait ? ayM + 8 + fs(13) * 1.3 : gy + 2 * gh + 44 + 62, '最弱那個音，在這個位置是否突然變響', go, { cls: 'lbl-muted' });
      if (!portrait) T('verdict', lx(ru.value) - 8, gy + (gh + 34) + gh / 2 + 5, '變小了：不是這裡', step(q4, 0.8, 0.95), { cls: 'lbl', anchor: portrait ? 'start' : 'end' });
      big(`${ps.noteStart.atTrue.toFixed(0)} 倍`, step(q4, 0.7, 0.9), '真正位置上，最弱那個音也變響了這麼多。');
      return;
    }

    if (t < 5) {
      // m5：兩條路相減，再加播放器差（教學數字）
      const q = p; const max = 280;
      const x0 = X + (portrait ? 0 : 0); const ww = WW; const xOf = (ms) => x0 + (ms / max) * ww;
      const rh = portrait ? 46 : 50; const y1 = portrait ? 100 : 96; const gap = portrait ? 150 : 160;
      const a = step(q, 0.02, 0.2); const b = step(q, 0.18, 0.36); const sub = step(q, 0.38, 0.6); const add = step(q, 0.62, 0.8);
      // 刻度
      for (let ms = 0; ms <= max; ms += 40) { sc.line(`tk${ms}`, xOf(ms), y1 + gap + rh + 64, xOf(ms), y1 + gap + rh + 70, 'tick', 1); T(`tkl${ms}`, xOf(ms), y1 + gap + rh + 70 + Math.max(20, 2 + fs(12)), `${ms}`, 1, { anchor: 'middle', cls: 'lbl-muted', size: 12, mono: true }); }
      T('unit', X + WW, y1 + gap + rh + 70 + Math.max(40, 6 + fs(12) + fs(11)), 'ms', 1, { anchor: 'end', cls: 'lbl-muted', size: 11 });
      // 人聲的路：被伴奏的路抵掉的那一段變淡，剩下的就是差
      sc.rect('pv', xOf(0), y1, xOf(Math.min(PATH_B, PATH_V * a)) - xOf(0), rh, 'f-voice', lerp(0.9, 0.22, sub), { rx: 3 });
      sc.rect('pv2', xOf(PATH_B), y1, Math.max(0, xOf(PATH_V * a) - xOf(PATH_B)), rh, 'f-voice', 0.9, { rx: 3 });
      T('pvl', xOf(0), y1 - 10, `人聲的路：手機喇叭 → 麥克風 → 網路　${PATH_V} ms`, a, { cls: 'lbl' });
      // 伴奏的路：先在第二列，相減時往上疊到人聲上
      const yb = lerp(y1 + gap, y1, sub);
      const over = sub > 0.5;
      sc.rect('pb', xOf(0), yb, xOf(PATH_B * b) - xOf(0), rh, over ? 's-backing' : 'f-backing', over ? 1 : 0.9, { rx: 3, fill: over ? 'none' : null, 'stroke-width': 1.6 });
      T('pbl', xOf(0), y1 + gap - 10, `伴奏的路：Robot 錄音 → 網路　${PATH_B} ms`, b * (1 - sub), { cls: 'lbl' });
      sc.path('diffBr', bracket(xOf(PATH_B), xOf(PATH_V), y1 + rh + 10, -1, 6), 's-ink', sub, { 'stroke-width': 1.3 });
      T('diffl', (xOf(PATH_B) + xOf(PATH_V)) / 2, y1 + rh + 30, `相減：人聲多走 ${PATH_V - PATH_B} ms`, sub, { anchor: 'middle', cls: 'lbl-strong' });
      // 第三列：差 110 + 播放器差 80
      const y3 = y1 + gap;   // 伴奏那列往上疊之後空出來，結果放進同一列
      const d = PATH_V - PATH_B;
      sc.rect('r1', xOf(0), y3, xOf(d * sub) - xOf(0), rh, 's-ink f-ink3', add > 0 ? 1 : sub, { rx: 3, 'stroke-width': 1.2 });
      sc.rect('r2', xOf(d), y3, xOf(d + DELTA * add) - xOf(d), rh, 's-ink2', add, { rx: 3, fill: 'none', 'stroke-width': 1.4, 'stroke-dasharray': '4 3' });
      T('r2l', xOf(d + DELTA / 2), y3 - 10, `＋ 播放器差 ${DELTA} ms`, add, { anchor: 'middle', cls: 'lbl' });
      const tot = step(q, 0.73, 0.84);
      sc.path('totBr', bracket(xOf(0), xOf(d + DELTA), y3 + rh + 10, -1, 6), 's-ink', tot, { 'stroke-width': 1.5 });
      T('totl', xOf((d + DELTA) / 2), y3 + rh + 32, `人聲要往前讀 ${d + DELTA} ms`, tot, { anchor: 'middle', cls: 'lbl-strong' });
      big(`${d + DELTA} ms`, tot, `${PATH_V} − ${PATH_B} ＋ ${DELTA} ＝ ${d + DELTA} ms（示例）`);
      return;
    }

    if (t < 7) {
      // m6：拿歌曲本身比 → m7：規律的歌被拒絕
      const rep = t >= 6; const q = p;
      const c = rep ? ct.repetitive : ct.varied; const B = rep ? S.rB : S.cB; const M = rep ? S.rM : S.cM;
      const secs = 7; const lagS = (rep ? 187 : c.result.micLagMs) / 1000;
      const yB = portrait ? 90 : 70; const yM = portrait ? 214 : 212; const h = portrait ? 74 : 80;
      const shrink = rep ? step(q, 0.35, 0.55) : 0;
      B.draw(0, secs, X, yB, WW, h, 1.4); B.opacity = 1 - shrink * 0.6;
      const align = rep ? 0.0 : step(q, 0.1, 0.4);
      const dx = -(lagS / secs) * WW * align;
      M.draw(0, secs, X + dx, yM, WW, h, 1.6); M.opacity = 1 - shrink * 0.6;
      T('lB', X, yB - 10, rep ? '伴奏（很規律）：Robot 那邊的' : '伴奏：Robot 那邊的', 1, { cls: 'lbl-muted' });
      T('lM', X, yM - 10, '手機麥克風：漏進來的歌＋人聲', 1, { cls: 'lbl-muted' });
      if (!rep) {
        // 對齊參考線：伴奏的幾個重音
        const env = c.backingEnvelope; const peaks = [];
        for (let k = 3; k < env.length - 3; k++) { const a = env[k][1]; if (a > 0.5 * Math.max(...env.map((e) => e[1])) && a >= env[k - 1][1] && a >= env[k + 1][1] && (!peaks.length || k - peaks[peaks.length - 1] > 40)) peaks.push(k); }
        peaks.slice(0, 7).forEach((k, j) => { const x = X + (k / env.length) * WW; sc.line(`gd${j}`, x, yB - 2, x, yM + h + 2, 's-ink3', 0.7, { 'stroke-dasharray': '2 4' }); });
        T('shift', X + WW, yM + h + 24, align < 0.98 ? '往左移，直到重音對上' : `分段確認後移動 ${c.result.micLagMs} ms`, 1, { anchor: 'end', cls: 'lbl' });
        // 五小段各自確認
        const wo = step(q, 0.45, 0.65); const wy = yM + h + 60;
        c.result.segmentLagsMs.forEach((lag, k) => {
          const xa = X + (k / 5) * WW + 4; const xb = X + ((k + 1) / 5) * WW - 4;
          sc.path(`w${k}`, bracket(xa, xb, wy, -1, 6), 's-ink2', wo, { 'stroke-width': 1.2 });
          T(`wl${k}`, (xa + xb) / 2, wy + 22, `${lag} ms`, step(q, 0.5 + k * 0.04, 0.6 + k * 0.04), { anchor: 'middle', mono: true, cls: 'lbl-strong' });
        });
        T('wn', X, wy + 50, '這次五段各自量，都得到相同結果。', wo, { cls: 'lbl-muted' });
        // 最像 vs 第二像
        const sy = wy + (portrait ? 92 : 96); const so = step(q, 0.7, 0.85); const d = c.result.diagnostics;
        const sx = X + fs(portrait ? 92 : 110); const swd = WW - (sx - X) - 120; const sxOf = (s) => sx + (s / 0.6) * swd;
        [[d.bestLagMs, d.bestScore, 'f-ink2'], [d.runnerUpLagMs, d.runnerUpScore, 's-ink3']].forEach(([lag, score, cls], k) => {
          const y = sy + k * (portrait ? 34 : 28);
          T(`sl${k}`, X, y + 13, k ? `第二像 ${lag} ms` : `最像 ${lag} ms`, so, { cls: k ? 'lbl-muted' : 'lbl' });
          sc.rect(`sb${k}`, sx, y, (sxOf(score) - sx) * so, portrait ? 20 : 16, cls, so, { rx: 2, fill: k ? 'none' : null, 'stroke-width': 1.2 });
          T(`sv${k}`, sxOf(score) + 8, y + 13, score.toFixed(3), so, { mono: true, cls: 'lbl' });
        });
        T('margin', X + WW, sy + (portrait ? 34 : 28) * 2 + 18, `差 ${d.peakMargin.toFixed(3)}，大於 0.05：通過這一關`, step(q, 0.8, 0.95), { anchor: 'end', cls: 'lbl-strong' });
        big(`${c.result.micLagMs} ms`, step(q, 0.4, 0.6), `實際設定 ${c.trueLagMs} ms：差 ${Math.abs(c.result.micLagMs - c.trueLagMs)} ms。`);
        return;
      }
      // m7：分數地形（教學）：每一拍都有一個幾乎一樣高的峰
      const ly = portrait ? 370 : 340; const lh = portrait ? 150 : 160; const lo = step(q, 0.35, 0.55);
      const lagMin = -1000; const lagMax = 1000; const lxOf = (ms) => X + ((ms - lagMin) / (lagMax - lagMin)) * WW;
      const score = (ms) => { let s = 0.05; for (let k = -3; k <= 3; k++) { const c0 = 187 + k * 625; const hgt = 0.47 - Math.abs(k) * 0.012; s = Math.max(s, 0.05 + (hgt - 0.05) * Math.exp(-((ms - c0) ** 2) / (2 * 45 ** 2))); } return s; };
      const syOf = (s) => ly + lh - (s / 0.6) * lh;
      const pts = []; for (let ms = lagMin; ms <= lagMax; ms += 10) pts.push([lxOf(ms), syOf(score(ms))]);
      const draw = step(q, 0.4, 0.7);
      sc.path('land', poly(pts.slice(0, Math.max(2, Math.round(pts.length * draw)))), 's-ink', lo, { 'stroke-width': 1.6 });
      sc.line('lax', X, ly + lh, X + WW, ly + lh, 'axis', lo);
      [-1000, -500, 0, 500, 1000].forEach((ms) => T(`lt${ms}`, lxOf(ms), ly + lh + 20, `${ms > 0 ? '+' : ''}${ms}`, lo, { anchor: 'middle', mono: true, cls: 'lbl-muted', size: 11 }));
      T('lal', X, ly - 14, portrait ? '錯開多少 ms 時有多像（示意）' : '錯開多少 ms 時有多像（示意）：每隔一拍 625 ms 就有一個峰', lo, { cls: 'lbl-muted' });
      const po = step(q, 0.7, 0.85);
      [187, 187 - 625].forEach((ms, k) => { sc.circle(`pk${k}`, lxOf(ms), syOf(score(ms)), 4.5, k ? 's-ink2' : 'f-ink', po, { fill: k ? 'none' : null, 'stroke-width': 1.5 }); });
      T('pkl', lxOf(187 - 312), syOf(0.47) - 12, '兩個峰差不到 0.05', po, { anchor: 'middle', cls: 'lbl-strong' });
      T('err', X, ly + lh + 52, '節奏太規律，兩個位置幾乎一樣像。', step(q, 0.82, 0.95), { cls: 'lbl' });
      big('不採用', step(q, 0.8, 0.95), '分不出是哪一拍，這次就不用。');
      return;
    }

    // m8：備援。兩邊各回報「歌播到第幾秒時，錄到哪個樣本」（sample-song-fallback.ts）。
    // 兩個樣本落在主機時間軸上的位置相減，再加歌曲位置差，就是估算；網路已算在落點裡。
    // 看不到的是手機出聲、喇叭到麥克風、收音緩衝。有實際測量時主機學下兩者的差（fallback-path-offset.ts），
    // 沒有時用這支麥克風前五次的中位數（mic-path-memory.ts）。教學數字：60 ＋ 80 ＝ 140，補 50 → 190。
    const q = p; const LAND = 60; const EST = LAND + DELTA; const TRUE = OFF * 1000; const LEARN = TRUE - EST;
    const yB = portrait ? 70 : 62; const yV = portrait ? 178 : 170; const h = portrait ? 56 : 64;
    const t0 = HERO_T - 0.5; const t1 = HERO_T + 0.7;
    const xOf = (tt) => X + ((tt - t0) / (t1 - t0)) * WW;
    const lanes = step(q, 0.0, 0.1);
    S.song.draw(t0, t1, X, yB, WW, h); S.song.opacity = 0.55 * lanes;
    S.voice.draw(t0 - OFF, t1 - OFF, X, yV, WW, h); S.voice.opacity = 0.55 * lanes;
    T('lB', X, yB - 12, portrait ? '伴奏' : '伴奏：Robot 錄到的，到主機時', lanes, { cls: 'lbl-muted' });
    T('lV', X, yV - 12, portrait ? '人聲' : '人聲：手機錄到的，到主機時', lanes, { cls: 'lbl-muted' });
    // 兩根釘：播放器報的秒數，配上那一刻錄到的樣本
    const xR = xOf(HERO_T); const xP = xOf(HERO_T + LAND / 1000);
    const pin = (k, x, y, cls, o) => {
      sc.line(`${k}ln`, x, y - 6, x, y + h + 6, cls, o, { 'stroke-width': 2.5 });
      sc.circle(`${k}c`, x, y + h / 2, 7, cls.replace('s-', 'f-'), o, { stroke: 'var(--bg)', 'stroke-width': 2 });
    };
    const rO = step(q, 0.1, 0.24); const pO = step(q, 0.22, 0.36);
    pin('pR', xR, yB, 's-backing', rO);
    pin('pP', xP, yV, 's-voice', pO);
    T('cR', xR + 12, yB - 12, portrait ? 'Robot：歌在 12.480 秒' : 'Robot 報：歌在 12.480 秒時，錄到這個樣本', rO, { cls: 'lbl-strong' });
    T('cP', xP + 12, yV + h + 24, portrait ? '手機：歌在 12.400 秒' : '手機報：歌在 12.400 秒時，錄到這個樣本', pO, { cls: 'lbl-strong' });
    // 落到主機時間軸
    const ay = portrait ? 300 : 290; const dO = step(q, 0.36, 0.48);
    sc.line('ax', X, ay, X + WW, ay, 's-strong', lanes, { 'stroke-width': 1.2 });
    T('axl', X + WW, ay - 10, '主機的時間軸', lanes, { cls: 'lbl-muted', anchor: 'end' });
    sc.line('gR', xR, yB + h + 6, xR, ay, 's-backing dash-expected', dO, { 'stroke-width': 1.3 });
    sc.line('gP', xP, yV + h + 34, xP, ay, 's-voice dash-expected', dO, { 'stroke-width': 1.3 });
    sc.path('brL', bracket(xR, xP, ay + 10, -1, 6), 's-ink', dO, { 'stroke-width': 1.5 });
    T('brLl', (xR + xP) / 2, ay + 34, `落點差 ${LAND} ms`, dO, { anchor: 'middle', cls: 'lbl-strong' });
    // 算式：沿用 m5 的比例尺與畫法
    const max = 280; const xm = (ms) => X + (ms / max) * WW;
    const y3 = portrait ? 410 : 402; const rh = portrait ? 38 : 40;
    const e1 = step(q, 0.48, 0.56); const e2 = step(q, 0.56, 0.64); const eB = step(q, 0.62, 0.7);
    const e3 = step(q, 0.7, 0.78); const e4 = step(q, 0.8, 0.88); const eT = step(q, 0.86, 0.94);
    sc.rect('e1', xm(0), y3, xm(LAND * e1) - xm(0), rh, 's-ink f-ink3', e1 ? 1 : 0, { rx: 3, 'stroke-width': 1.2 });
    T('e1l', xm(0), y3 - 10, `落點差 ${LAND}`, e1, { cls: 'lbl' });
    sc.rect('e2', xm(LAND), y3, xm(LAND + DELTA * e2) - xm(LAND), rh, 's-ink2', e2, { rx: 3, fill: 'none', 'stroke-width': 1.4, 'stroke-dasharray': '4 3' });
    T('e2l', xm(LAND + DELTA / 2), y3 - 10, portrait ? `＋ 歌差 ${DELTA}` : `＋ 歌曲位置差 ${DELTA}（12.480 − 12.400）`, e2, { anchor: 'middle', cls: 'lbl' });
    sc.path('brE', bracket(xm(0), xm(EST), y3 + rh + 10, -1, 6), 's-ink', eB * (1 - eT), { 'stroke-width': 1.5 });
    T('brEl', xm(EST / 2), y3 + rh + 32, `估算 ${EST} ms`, eB * (1 - step(eT, 0, 0.45)), { anchor: 'middle', cls: 'lbl-strong' });
    // 和真正的差比：缺的是看不到的那一段；再用學到的差補上
    sc.rect('miss', xm(EST), y3, xm(EST + LEARN * e3) - xm(EST), rh, 's-ink4', e3 * (1 - e4), { fill: defs.hatch, 'stroke-width': 1, rx: 3 });
    sc.rect('learn', xm(EST), y3, xm(EST + LEARN * e4) - xm(EST), rh, 's-ink', e4, { rx: 3, fill: 'none', 'stroke-width': 1.6 });
    sc.line('true', xm(TRUE), y3 - 34, xm(TRUE), y3 + rh + 6, 's-ink2', e3, { 'stroke-width': 1.4 });
    T('truel', xm(TRUE) + 8, y3 - 22, `真正的差 ${TRUE} ms`, e3, { cls: 'lbl' });
    T('missl', xm(EST) + 4, y3 + rh + 32, portrait ? `看不到 ${LEARN} ms` : `看不到的 ${LEARN} ms：手機出聲、喇叭到麥克風、收音緩衝`, e3 * (1 - e4), { cls: 'lbl-muted' });
    T('learnl', xm(EST + LEARN) + 8, y3 + rh / 2 + 5, `＋ 學到的 ${LEARN}`, e4, { cls: 'lbl-strong' });
    sc.path('brT', bracket(xm(0), xm(TRUE), y3 + rh + 10, -1, 6), 's-ink', eT, { 'stroke-width': 1.6 });
    T('brTl', xm(TRUE / 2), y3 + rh + 32, `放到 ${TRUE} ms`, step(eT, 0.55, 1), { anchor: 'middle', cls: 'lbl-strong' });
    const wy = y3 + rh + (portrait ? 78 : 74);
    T('why1', X, wy, portrait ? '50 從哪來：有校準時記下兩者的差，' : '50 從哪來：有實際測量時，主機記下估算和校準差多少；', e4, { cls: 'lbl' });
    T('why2', X, wy + fs(22), portrait ? '沒有就用這支麥克風前五次的中位數。' : '這次沒有，就用這支麥克風前五次的中位數。都沒有，只用估算。', e4, { cls: 'lbl' });
    if (q < 0.84) big(`≈ ${EST} ms`, eB, '只靠兩邊的回報，少了看不到的那一段。');
    else big(`${TRUE} ms`, eT, `估算 ${EST} ＋ 學到的 ${LEARN}。Relay 仍標為「估計值」。`);
  }
  return { update };
}
