// 6 混音：x1 整理人聲（低切、增益、限幅；壓縮可選）→ x2 殘響（可選）→ x3 相加 → x4 送給每位聽眾
import { g, wavePath, poly, bracket } from '../lib/svg.js';
import { lerp, step, clamp } from '../lib/motion.js';
import { Strip, Scene, HERO_T, BEAT, ENV_RATE } from './common.js';

const LEAD = 0.19;
const CEIL = Math.pow(10, -1 / 20);     // −1 dBFS

export function create(svg, { L, replay, defs, fs, big }) {
  const { W, portrait } = L;
  const v = replay.visual;
  const X = portrait ? 34 : 70; const WW = W - 2 * X;
  const waves = g({}); svg.append(waves);
  const sc = new Scene(svg);
  const T = (k, x, y, s, o = 1, opt = {}) => sc.text(k, x, y, s, { ...opt, size: fs(opt.size ?? 13) }, o);
  const song = new Strip(waves, v.song, { cls: 'f-backing' });
  const voice = new Strip(waves, v.voice, { cls: 'f-voice' });
  // 輸出＝伴奏＋對齊後的人聲（envelope 相加，示意）
  const out = v.song.map(([lo, hi], k) => { const j = Math.min(v.voice.length - 1, k + Math.round(0 * ENV_RATE)); return [lo + v.voice[j][0] * 0.8, hi + v.voice[j][1] * 0.8]; });
  const output = new Strip(waves, out, { cls: 'f-output' });
  output.path.signal.source='room-mix';

  // 殘響尾巴（示意：由人聲輪廓推出，約低 18 dB、衰減 0.35 s）
  const wetGain = Math.pow(10, -18 / 20) * 4;      // ×4 只為了畫得看得見；標籤寫實際值
  const tail = []; let acc = 0;
  for (let k = 0; k < v.voice.length; k++) { acc = Math.max(acc * Math.exp(-1 / (ENV_RATE * 0.6)), v.voice[k][1]); tail.push([-acc * wetGain, acc * wetGain]); }
  const wet = new Strip(waves, tail, { cls: 'f-voice' });
  // 找一個字和字之間的空隙：放大到 0.8 秒，尾巴在空隙裡才看得清楚
  let restT = HERO_T + 1;
  { const lv = v.voice.map(([lo, hi]) => Math.max(Math.abs(lo), Math.abs(hi)));
    for (let k = Math.round(2.0 * ENV_RATE); k < lv.length - 20; k++) if (lv[k - 1] > 0.08 && lv.slice(k, k + 6).every((a) => a < 0.02)) { restT = k / ENV_RATE; break; } }

  function update(i, p) {
    const t = i + p;
    sc.begin(i); for (const s of [song, voice, output, wet]) s.opacity = 0;

    if (t < 1) {
      // x1：處理鏈。上方四個關卡依序亮起；下方同一段人聲跟著變
      const stages = portrait ? [['低切', ''], ['增益', ''], ['壓縮', ''], ['限幅', '']] : [['低切 80 Hz', '切掉呼吸、碰撞聲'], ['增益', '照這支麥克風的設定放大'], ['壓縮 3:1', '選用：預設關'], ['限幅 −1 dBFS', '最高點不超過這裡']];
      const cy = portrait ? 24 : 20; const n = stages.length; const gap = 12; const cw = (WW - gap * (n - 1)) / n; const ch = portrait ? 64 : 54;
      const ph = [step(p, 0.08, 0.28), step(p, 0.3, 0.5), 0, step(p, 0.55, 0.75)];
      stages.forEach(([a, b], k) => {
        const x = X + k * (cw + gap); const optional = k === 2;
        const on = ph[k] > 0.5;
        sc.line(`st${k}`,x+10,cy+ch-5,x+cw-10,cy+ch-5,optional?'s-ink4 dash-expected':(on?'s-ink':'s-line'),1,{'stroke-width':on?2:1});
        T(`sta${k}`, x + cw / 2, cy + ch / 2 - (portrait ? 4 : 2), a, 1, { anchor: 'middle', cls: optional ? 'lbl-muted' : (on ? 'lbl-strong' : 'lbl'), size: portrait ? 12 : 13 });
        T(`stb${k}`, x + cw / 2, cy + ch + fs(18), portrait ? '' : b, 1, { anchor: 'middle', cls: 'lbl-muted', size: 12 });
        if (k < n - 1) sc.path(`ar${k}`, `M${x + cw + 2},${cy + ch / 2}H${x + cw + gap - 2}`, 's-ink3', 1, { 'stroke-width': 1.2 });
      });
      // 人聲：0.9 s 一段，畫成 ±1 的滿刻度框
      const y = portrait ? 150 : 140; const h = portrait ? 320 : 360; const mid = y + h / 2;
      sc.rect('fs', X, y, WW, h, 's-line', 1, { fill: 'none', rx: 3 });
      sc.line('mid', X, mid, X + WW, mid, 'axis', 1);
      const t0 = HERO_T - 0.1; const t1 = t0 + 1.4; const i0 = Math.round(t0 * ENV_RATE); const i1 = Math.round(t1 * ENV_RATE);
      const gain = lerp(1.0, 2.6, ph[1]);
      const rumble = 1 - ph[0];
      let top = ''; let bot = ''; const N = i1 - i0;
      for (let k = 0; k < N; k++) {
        const [lo, hi] = v.voice[i0 + k]; const x = X + (k / (N - 1)) * WW;
        const wob = rumble * 0.12 * Math.sin(k * 0.21) + rumble * 0.05 * Math.sin(k * 0.05);
        let a = Math.min(hi * gain, 1.4) + wob; let b = Math.max(lo * gain, -1.4) + wob;
        const lim = ph[3];
        a = lerp(a, Math.min(a, CEIL), lim); b = lerp(b, Math.max(b, -CEIL), lim);
        top += `${k ? 'L' : 'M'}${x.toFixed(1)},${(mid - a * h / 2).toFixed(1)}`;
        bot = `L${x.toFixed(1)},${(mid - b * h / 2).toFixed(1)}` + bot;
      }
      const peak=sc.path('v', top + bot + 'Z', 'f-voice', 0.9);
      peak.signal={source:v.voice,view:[i0/ENV_RATE,i1/ENV_RATE,X,y,WW,h,gain],ceiling:CEIL};
      const lo = ph[3];
      sc.line('ceilT', X, mid - CEIL * h / 2, X + WW, mid - CEIL * h / 2, 's-ink2', lo, { 'stroke-dasharray': '4 3', 'stroke-width': 1.3 });
      sc.line('ceilB', X, mid + CEIL * h / 2, X + WW, mid + CEIL * h / 2, 's-ink2', lo, { 'stroke-dasharray': '4 3', 'stroke-width': 1.3 });
      T('ceilL', X + WW - 6, mid - CEIL * h / 2 - 6, '−1 dBFS', lo, { anchor: 'end', cls: 'lbl', size: 12, halo: true });
      T('fsL', X, y + h + fs(22), '框的上下緣＝數位的最大值；超過就會破音', 1, { cls: 'lbl-muted', size: 12 });
      T('rumL', X + 8, y + 22, '低頻的晃動', rumble > 0.1 ? 1 : 0, { cls: 'lbl-muted', size: 12, halo: true });
      return;
    }

    if (t < 2) {
      // x2：殘響（預設關）：乾聲 vs 加上很輕的尾巴
      const y1 = portrait ? 90 : 76; const h = portrait ? 150 : 160; const y2 = y1 + h + (portrait ? 80 : 76);
      const t0 = restT - 0.35; const t1 = restT + 0.45;    // 字和字的空隙：尾巴在這裡才看得到
      const gn = 0.8 / Math.max(...v.voice.slice(Math.round(t0 * ENV_RATE), Math.round(t1 * ENV_RATE)).map((e) => e[1]));
      voice.draw(t0, t1, X, y1, WW, h, gn); voice.opacity = 1;
      T('l1', X, y1 - 12, '原聲（預設）', 1, { cls: 'lbl-muted' });
      const o = step(p, 0.15, 0.45);
      wet.draw(t0, t1, X, y2, WW, h, gn); wet.opacity = 0.55 * o;
      sc.el('wetBody', 'path', { d: wavePath(v.voice, X, y2, WW, h, Math.round(t0 * ENV_RATE), Math.round(t1 * ENV_RATE), gn), class: 'f-voice' }, o);
      const gx = X + ((restT - t0) / (t1 - t0)) * WW;
      sc.path('tailBr', bracket(gx, gx + WW * 0.16, y2 + h + 6, -1, 6), 's-ink2', step(p, 0.4, 0.6), { 'stroke-width': 1.2 });
      T('tailL', gx, y2 + h + fs(22), '空隙裡的尾巴', step(p, 0.4, 0.6), { cls: 'lbl-strong', size: 12 });
      T('l2', X, y2 - 12, '加殘響（架設時可打開）：淡色是尾巴', o, { cls: 'lbl-muted' });
      T('db', X, y2 + h + fs(48), '尾巴約比人聲低 18 dB（圖上放大 4 倍才看得見）', step(p, 0.4, 0.6), { anchor: 'start', cls: 'lbl', size: 12 });
      T('sep', X, y2 + h + fs(70), '分開存的人聲軌，一律不加。', step(p, 0.55, 0.75), { cls: 'lbl-muted' });
      big('−18 dB', step(p, 0.4, 0.6), '音量很低，只多一點空間感。');
      return;
    }

    if (t < 3) {
      // x3：相加
      const y1 = portrait ? 80 : 70; const h = portrait ? 90 : 90; const gap = portrait ? 40 : 40;
      const y2 = y1 + h + gap; const y3 = y2 + h + gap + (portrait ? 30 : 24); const h3 = h * 1.25;
      const t0 = HERO_T - 0.9; const t1 = HERO_T + 1.5; const span = t1 - t0; const xOf = (s) => X + ((s - t0) / span) * WW;
      song.draw(t0, t1, X, y1, WW, h); song.opacity = 1;
      voice.draw(t0, t1, X, y2, WW, h); voice.opacity = 1;
      T('l1', X, y1 - 10, '伴奏', 1, { cls: 'lbl-muted' });
      T('l2', X, y2 - 10, '人聲（已往前讀 190 ms）', 1, { cls: 'lbl-muted' });
      const sum = step(p, 0.2, 0.6);
      output.draw(t0, lerp(t0, t1, sum), X, y3, WW * sum, h3); output.opacity = 1;
      T('l3', X, y3 - 10, '相加：聽眾聽到的', sum, { cls: 'lbl-strong' });
      big('同一拍', sum, '伴奏加上往前讀 190 ms 的人聲，就是聽眾聽到的。');
      const bx = xOf(HERO_T); const bw = xOf(HERO_T + BEAT) - bx; const ho = step(p, 0.55, 0.75);
      sc.rect('hero', bx, y1 - 4, bw, y3 + h3 - y1 + 8, 's-ink', ho, { fill: 'none', rx: 4, 'stroke-width': 1.6 });
      T('heroL', bx + 4, y3 + h3 + fs(22), '這一拍：伴奏和人聲落在同一刻', ho, { cls: 'lbl-strong', size: 12 });
      return;
    }

    // x4：送給每位聽眾。橫軸＝歌曲位置；直線＝主機現在混到哪（最新）。
    // 每位聽眾從同一份混音各自播放。第三位網路卡住：播放停在原地、越來越落後；
    // 恢復後收到的下一幀已經跳號，他直接接到最新的地方，中間那段不補播（L04）。
    const lx = portrait ? X : X + 130; const lw = X + WW - lx;
    const B = HERO_T - 1.8; const SPAN = 5.8; const sx = (s) => lx + ((s - B) / SPAN) * lw;
    const STOP = 2.2; const RESUME = 3.5; const LAG = 0.2; const SKIP = RESUME - LAG - STOP;  // 1.1 s
    // 牆上時間（從 B 起算）：前 20% 一起播、20–58% 卡住、之後跳回最新
    const w = p < 0.2 ? lerp(1.0, STOP + LAG, p / 0.2) : p < 0.58 ? lerp(STOP + LAG, RESUME, (p - 0.2) / 0.38) : lerp(RESUME, 5.5, clamp((p - 0.58) / 0.34));
    const rows = portrait ? [36, 176, 286, 396] : [26, 160, 268, 376]; const rh = portrait ? 56 : 62;
    const ix = (s) => Math.round(s * ENV_RATE);
    const heard = (k, a, b, y, o = 1) => { if (b - a < 0.02) { sc.el(k, 'path', { d: '', class: 'f-output' }, 0); return; }
      sc.el(k, 'path', { d: wavePath(out, sx(B + a), y, sx(B + b) - sx(B + a), rh, ix(B + a), ix(B + b), 0.62), class: 'f-output' }, o); };
    const lane = (k, y) => sc.rect(k, lx, y, lw, rh, 's-line', 1, { fill: 'none', rx: 3 });
    const live = sx(B + w);
    // 主機：混音＋錄音
    lane('lane0', rows[0]); output.draw(B,B+w,lx,rows[0],lw*w/SPAN,rh,.62); output.opacity=1;
    T('l0', portrait ? X : X, portrait ? rows[0] - 10 : rows[0] + rh / 2 + 5, portrait ? '主機的混音（同時錄進檔案）' : '主機的混音', 1, { cls: 'lbl-strong' });
    if (!portrait) T('l0b', X, rows[0] + rh / 2 + 24, '同時錄進檔案', 1, { cls: 'lbl-muted', size: 12 });
    sc.line('live', live, rows[0] - 8, live, rows[3] + rh + 6, 's-output', 1, { 'stroke-width': 2 });
    T('liveL', live, rows[0] - 12, '最新', portrait ? 0 : 1, { anchor: 'middle', cls: 'lbl-muted', size: 12 });
    // 聽眾
    const stalled = w >= STOP + LAG && w < RESUME; const jumped = w >= RESUME;
    for (let k = 0; k < 3; k++) {
      const y = rows[k + 1]; const slow = k === 2;
      lane(`lane${k + 1}`, y);
      T(`n${k}`, X, portrait ? y - 10 : y + rh / 2 + 5, `聽眾 ${k + 1}${slow && portrait ? '（網路卡住）' : ''}`, 1, { cls: slow ? 'lbl-strong' : 'lbl' });
      if (slow && !portrait) T('n2b', X, y + rh / 2 + 24, '網路卡住', 1, { cls: 'lbl-muted', size: 12 });
      let pos;
      if (!slow) { pos = w - (k ? 0.16 : 0.1); heard(`h${k + 1}`, 0, pos, y); heard(`h${k + 1}b`, 0, 0, y, 0); }
      else {
        pos = jumped ? w - LAG : Math.min(w - LAG, STOP);
        heard('h3', 0, Math.min(pos, STOP), y); heard('h3b', STOP + SKIP, jumped ? pos : STOP + SKIP, y);
      }
      sc.line(`ph${k}`, sx(B + pos), y - 4, sx(B + pos), y + rh + 4, 's-ink', 1, { 'stroke-width': 2 });
    }
    // 第三位：停住、落後多少、跳到哪
    const y3 = rows[3]; const xs = sx(B + STOP); const xr = sx(B + STOP + SKIP);
    const lagNow = jumped ? LAG : (w >= STOP + LAG ? w - STOP : LAG);
    const lo = stalled ? 1 : 0;
    sc.line('lagLn', xs + 3, y3 + rh / 2, live - 3, y3 + rh / 2, 's-ink3', lo, { 'stroke-dasharray': '3 3', 'stroke-width': 1.2 });
    T('lagL', live + 8, y3 + rh / 2 + 4, `落後 ${lagNow.toFixed(1)} s`, lo, { cls: 'lbl-strong', size: 12, halo: true });
    const jo = jumped ? step(w, RESUME, RESUME + 0.35) : 0;
    sc.rect('skipped', xs, y3, xr - xs, rh, 's-ink3', jo, { fill: defs.hatch, rx: 2, 'stroke-width': 1 });
    sc.path('jumpArc', `M${xs},${y3 - 6}Q${(xs + xr) / 2},${y3 - 40} ${xr},${y3 - 6}`, 's-ink2', jo, { 'stroke-width': 1.4, 'marker-end': defs.arrow });
    const so = w >= STOP + LAG ? 1 : 0;
    sc.line('stopTk', xs, y3 + rh + 6, xs, y3 + rh + 14, 's-ink', so, { 'stroke-width': 1.4 });
    T('stopL', xs, y3 + rh + fs(30), '停在這裡', so, { anchor: 'middle', cls: 'lbl', size: 12 });
    sc.line('resTk', xr, y3 + rh + 6, xr, y3 + rh + 14, 's-ink', jo, { 'stroke-width': 1.4 });
    T('resL', xr, y3 + rh + fs(30), '接上最新', jo, { anchor: 'middle', cls: 'lbl-strong', size: 12 });
    T('skipL', (xs + xr) / 2, y3 + rh + fs(50), `中間 ${SKIP.toFixed(1)} s 不補播`, jo, { anchor: 'middle', cls: 'lbl-muted', size: 12 });
    T('note', X, y3 + rh + fs(84), '主機的混音和錄音一直往前；聽眾 1、2 也照常。', step(w, RESUME + 0.4, RESUME + 1), { cls: 'lbl' });
    if (jumped) big(`跳過 ${SKIP.toFixed(1)} s`, 1, '只有這位聽眾跳過一段，直接接到最新的地方。');
    else if (stalled) big(`落後 ${lagNow.toFixed(1)} s`, 1, '聽眾 3 的網路卡住，播放停在原地；混音照常往前。');
    else big('一份混音', 1, '每位聽眾從同一份混音各自播放，只比最新晚一點。');
  }
  return { update };
}
