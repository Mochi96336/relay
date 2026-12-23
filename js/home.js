// 首頁開場：先讓讀者自己把人聲推回拍子上，再看 Relay 量出差距並對準；
// 往下捲時，兩條波形收成總圖上的兩條聲音路線。
// 聲音全部在瀏覽器裡合成，人聲延遲可以連續調整。

import { loadAll } from './lib/data.js';
import { scenes, stations } from '../data/scenes.js';
import { show, headOf, isQuestion, current } from './ask.js';
import { withFrom } from './lib/back.js';

(() => {
const $ = (s) => document.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => (t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const reduce = matchMedia('(prefers-reduced-motion: reduce)');

// ── 時間設定 ───────────────────────────────
const SR = 44100;
const BEAT = 625;                 // 96 BPM
const LOOP_BEATS = 8;
const LOOP = BEAT * LOOP_BEATS;   // 5000 ms
const RAW = 190;                  // 全站的例子：同一句人聲晚 190 ms
const MAX_AHEAD = 400;            // 人聲最多往前讀 400 ms（600 ms 預留減 200 ms 安全距離）
const BASE = .21;                 // 為了能「推太早」，兩路都先延後這麼多（秒）
const MEL = [[0, 1, 69], [1, .5, 72], [1.5, .5, 71], [2, 1, 69], [3, 1, 64], [4, 1, 65], [5, .5, 69], [5.5, .5, 72], [6, 1.5, 71]];

// ── 合成：伴奏（電鋼琴和弦、軟大鼓、敲邊、輕沙鈴、圓低音）與人聲（「啦」的共振峰＋氣聲） ──
// 要讓人聽得出「晚」：伴奏的拍點乾淨、疏一點，人聲每個字都有明確的起音。
const CHORDS = [[45, [57, 60, 64, 67]], [48, [55, 60, 64, 69]], [41, [57, 60, 64, 65]], [43, [55, 59, 62, 67]]];   // Am7 C6 Fmaj7 G，各兩拍
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
function synth() {
  const N = Math.round(SR * LOOP / 1000);
  const back = new Float32Array(N), voice = new Float32Array(N);
  const B = BEAT / 1000, TAU = 2 * Math.PI;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const add = (buf, start, dur, fn) => {
    const s0 = Math.round(start * SR), n = Math.round(dur * SR);
    for (let i = 0; i < n; i++) buf[(s0 + i) % N] += fn(i / SR);
  };
  // 電鋼琴：基音加一點很快消失的鐘聲
  const keys = (at, m, vel, dur) => {
    const f = hz(m);
    add(back, at, dur, (t) => Math.min(1, t / .004) * Math.min(1, (dur - t) / .08) * vel
      * Math.sin(TAU * f * t + .9 * Math.exp(-t * 9) * Math.sin(TAU * f * 2 * t)) * Math.exp(-t * 2.6));
  };
  for (let b = 0; b < LOOP_BEATS; b++) {
    const [bass, chord] = CHORDS[b >> 1], on = b % 2 === 0;
    chord.forEach((m, i) => keys(b * B + i * .004, m, on ? .16 : .1, on ? 1.1 : .6));
    if (on) {
      let ph = 0;
      add(back, b * B, .3, (t) => { ph += TAU * (48 + 60 * Math.exp(-t * 32)) / SR; return Math.sin(ph) * Math.exp(-t * 11) * .62; });
      const f = hz(bass);
      add(back, b * B, 1.05, (t) => Math.min(1, t / .006) * Math.min(1, (1.05 - t) / .1) * (Math.sin(TAU * f * t) + .22 * Math.sin(2 * TAU * f * t)) * Math.exp(-t * 2) * .26);
    } else {
      add(back, b * B, .09, (t) => (Math.sin(TAU * 1700 * t) * .5 + Math.sin(TAU * 820 * t) * .6 + rnd() * .35) * Math.exp(-t * 60) * .95);
    }
    let prev = 0;
    add(back, (b + .5) * B, .07, (t) => { const n = rnd(), v = n - prev; prev = n; return v * Math.min(1, t / .008) * Math.exp(-t * 60) * .06; });
  }
  // 人聲：泛音照母音「啊」的共振峰加權；起音時共振峰從低往上滑，聽起來像「啦」
  const FM = [[730, 110, 1], [1150, 130, .55], [2600, 200, .2], [3300, 260, .1]];
  const formant = (f, k) => FM.reduce((v, [c, w, g], i) => v + g / (1 + ((f - c * (i < 2 ? k : 1)) / w) ** 2), .012);
  for (const [s, l, m] of MEL) {
    const f = hz(m), d = l * B * .88, n = Math.round(d * SR), s0 = Math.round(s * B * SR);
    const K = Math.min(16, Math.floor(5000 / f)), amp = new Float32Array(K + 1);
    let ph = 0, br = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      if (i % 128 === 0) {
        const open = 1 - .55 * Math.exp(-t * 38);
        for (let k = 1; k <= K; k++) amp[k] = formant(f * k, open) / k ** .35;
      }
      const vib = .006 * Math.sin(TAU * 5.4 * t) * Math.min(1, Math.max(0, t - .18) / .2);
      ph += TAU * f * (1 - .025 * Math.exp(-t * 30) + vib) / SR;
      const env = Math.min(1, t / .012) * (1 - .4 * t / d) * Math.min(1, (d - t) / .07) * (.82 + .18 * Math.sin(TAU * Math.min(.5, t / d * .7)));
      let v = 0;
      for (let k = 1; k <= K; k++) v += amp[k] * Math.sin(k * ph);
      br += .35 * (rnd() - br);
      voice[(s0 + i) % N] += (v + br * (.05 + .12 * Math.exp(-t * 45))) * env;
    }
  }
  // 人聲輕輕壓一下，字頭不會比字尾大太多
  let vp = 0; for (const v of voice) vp = Math.max(vp, Math.abs(v));
  for (let i = 0; i < N; i++) voice[i] = Math.tanh(voice[i] / vp * 2.4);
  for (const buf of [back, voice]) {
    let pk = 0; for (const v of buf) pk = Math.max(pk, Math.abs(v));
    const g = .85 / pk; for (let i = 0; i < N; i++) buf[i] *= g;
  }
  return { back, voice, N };
}
const S = synth();

// 每 2 ms 一格的振幅，用來畫波形
const BIN = 2, NB = LOOP / BIN;
function peaks(buf) {
  const out = new Float32Array(NB), per = buf.length / NB;
  for (let b = 0; b < NB; b++) {
    let m = 0; const e = Math.floor((b + 1) * per);
    for (let i = Math.floor(b * per); i < e; i++) m = Math.max(m, Math.abs(buf[i]));
    out[b] = m ** .9;
  }
  return out;
}
const PK = { back: peaks(S.back), voice: peaks(S.voice) };
function envAt(pk, t, span) {
  const i0 = Math.floor((((t % LOOP) + LOOP) % LOOP) / BIN), n = Math.max(1, Math.ceil(span / BIN));
  let m = 0; for (let k = 0; k < n; k++) m = Math.max(m, pk[(i0 + k) % NB]);
  return m;
}

// ── 狀態 ─────────────────────────────────
let L = RAW;               // 畫面上人聲比伴奏晚多少 ms（＝ 190 − 往前讀的量）
let ctx = null, bufs = null, master = null, srcs = [], t0 = 0, playing = false;
let drag = null, anim = null, touched = false, aligned = false, hitTimer = 0;
let p = 0, ws = 0, scrollDirty = true, dirty = true, running = false;
let W = 0, H = 0, narrow = false, hero = null, routes = null, visMs = LOOP, NPTS = 240, mapEls = null, layoutId = 0;
let heroShown = true;
const cache = {};
const DEFAULT_STATUS = '把人聲拖回拍子上，邊聽邊拖更準。';

const stick = $('#stick'), sec = $('#hx'), svg = $('#stage');
const wV = $('#wVoice'), wB = $('#wBack'), wLeak = $('#wLeak'), head = $('#head'), grab = $('#grab');
const gGrid = $('#grid'), gMap = $('#hxMap'), gConn = $('#conn'), gAnnot = $('#annot');
const lag = $('#lag'), status = $('#status'), playBtn = $('#play'), measureBtn = $('#measure');
const title = $('.hx-title'), mapTitle = $('#mapTitle'), mapTop = $('#mapTop');

const mk = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
};
function kick() { if (!running) { running = true; requestAnimationFrame(frame); } }
function markDirty() { dirty = true; kick(); }
const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
const setStatus = (t) => setText(status, t);
const f1 = (v) => v.toFixed(1);

// ── 聲音 ─────────────────────────────────
function ensureCtx() {
  if (ctx) return;
  ctx = new AudioContext();
  ctx.onstatechange = () => { if (playing && ctx.state !== 'running') stopAudio(false); };   // 來電等外力中斷：按鈕跟著回到「聽聽看」
  const mkBuf = (data) => { const b = ctx.createBuffer(1, S.N, SR); b.copyToChannel(data, 0); return b; };
  bufs = { back: mkBuf(S.back), voice: mkBuf(S.voice) };
  master = ctx.createGain(); master.gain.value = .7; master.connect(ctx.destination);
  const bDelay = ctx.createDelay(1); bDelay.delayTime.value = BASE;
  const bGain = ctx.createGain(); bGain.gain.value = .8;
  const vGain = ctx.createGain(); vGain.gain.value = .38;
  bDelay.connect(bGain).connect(master);
  // 人聲有兩個讀取點輪流用：換位置時交叉淡化，拖動時才不會像唱片變速那樣走音
  const vIn = ctx.createGain();
  taps = [0, 1].map((i) => {
    const d = ctx.createDelay(1), g = ctx.createGain();
    d.delayTime.value = BASE + L / 1000; g.gain.value = i ? 0 : 1;
    vIn.connect(d).connect(g).connect(vGain);
    return { d, g };
  });
  tapL = L; vGain.connect(master);
  // 一點點房間殘響，讓兩路像在同一個地方
  const len = Math.round(ctx.sampleRate * .7), ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / len * 7); }
  const room = ctx.createConvolver(), wet = ctx.createGain(); room.buffer = ir; wet.gain.value = .16;
  bGain.connect(room); vGain.connect(room); room.connect(wet).connect(master);
  ctx._in = { back: bDelay, voice: vIn };
}
let taps = null, tapOn = 0, tapL = 0, tapTimer = 0;
function moveTap() {
  if (!taps || tapTimer || Math.abs(L - tapL) < .5) return;
  const now = ctx.currentTime, a = taps[tapOn], b = taps[tapOn ^= 1];
  tapL = L;
  b.d.delayTime.setValueAtTime(BASE + L / 1000, now);
  for (const [t, v] of [[a, 0], [b, 1]]) { t.g.gain.cancelScheduledValues(now); t.g.gain.setValueAtTime(1 - v, now); t.g.gain.linearRampToValueAtTime(v, now + .035); }
  tapTimer = setTimeout(() => { tapTimer = 0; moveTap(); }, 60);
}
function setPlayUi() {
  playBtn.classList.toggle('is-on', playing);
  $('#playText').textContent = playing ? '停止' : '聽聽看';
  playBtn.setAttribute('aria-pressed', String(playing));
}
// 手機可能擋下聲音：確定啟動了才開始放、按鈕才變「停止」
let ask = 0;
const NO_SOUND = '聲音沒有啟動，再按一次「聽聽看」。';
async function play() {
  ensureCtx(); stopAudio(false);
  const id = ++ask;
  if (ctx.state !== 'running') {
    const late = setTimeout(() => { if (id === ask) { ask++; if (!anim) setStatus(NO_SOUND); } }, 1500);
    try { await ctx.resume(); } catch { /* 被擋下：由上面的提示說明 */ }
    if (id !== ask || ctx.state !== 'running') return;
    clearTimeout(late);
  }
  const now = ctx.currentTime;
  master.gain.cancelScheduledValues(now); master.gain.setValueAtTime(.7, now);
  t0 = now + .05;
  for (const k of ['back', 'voice']) {
    const s = ctx.createBufferSource(); s.buffer = bufs[k]; s.loop = true;
    s.connect(ctx._in[k]); s.start(t0); srcs.push(s);
  }
  if (status.textContent === NO_SOUND) setStatus(DEFAULT_STATUS);
  playing = true; setPlayUi(); markDirty();
}
function stopAudio(fade = true) {
  ask++;   // 還在等啟動的也一併取消
  if (srcs.length) {
    const now = ctx.currentTime, end = fade ? now + .12 : now;
    if (fade) { master.gain.cancelScheduledValues(now); master.gain.setValueAtTime(master.gain.value, now); master.gain.linearRampToValueAtTime(0, end); }
    for (const s of srcs) { try { s.stop(end + .01); } catch { /* 已停止 */ } }
    srcs = [];
  }
  if (playing) { playing = false; setPlayUi(); markDirty(); }
}
function setL(v) {
  L = clamp(v, RAW - MAX_AHEAD, RAW);
  moveTap();
  grab.setAttribute('aria-valuenow', Math.round(L));
  grab.setAttribute('aria-valuetext', lagText(L));
  markDirty();
}
function playPos() {
  if (!playing) return null;
  const t = (ctx.currentTime - t0 - BASE - (ctx.outputLatency || 0)) * 1000;
  return t < 0 ? null : t % LOOP;
}

// ── 版面 ─────────────────────────────────
// 總圖用設計座標，依可用空間等比縮放；標籤字級固定，不跟著縮。
// early：捲動途中先沿線出現的站名，讓變形中段也讀得懂。
const DESK = {
  w: 1200, h: 560,
  voice: [[90, 110], [500, 110], [700, 277], [790, 277]],
  back: [[90, 470], [500, 470], [700, 283], [790, 283]],
  out: [[[790, 280], [980, 280], [1060, 170], [1150, 170]], [[980, 280], [1060, 390], [1150, 390]]],
  measure: [[420, 118], [420, 462]], taps: [[420, 110], [420, 470]],
  adopt: [[428, 280], [660, 280]],
  token: [{ at: [420, 280], dx: 12, dy: 22, a: 'start' }, { at: [544, 280], dx: 0, dy: 24, a: 'middle' }, { at: [790, 280], dx: 16, dy: 28, a: 'end' }],
  st: [
    { at: [90, 110], id: 'phone', name: '手機', sub: '歌手跟著唱', pos: 'above', a: 'start', tone: 'voice', early: true },
    { at: [220, 110], id: 's1', name: '① 收音', sub: '手機錄下人聲', pos: 'above', tone: 'voice', href: 'A1' },
    { at: [330, 110], id: 's2', name: '② 傳輸', sub: '經網路送到主機', pos: 'above', tone: 'voice', href: 'A7' },
    { at: [90, 470], id: 'robot', name: 'Robot', sub: '播同一首歌', pos: 'below', a: 'start', tone: 'back', href: 'B3', early: true },
    { at: [300, 470], id: 'hostb', name: '主機接收伴奏', sub: '錄下播放器的聲音', pos: 'below', tone: 'back', href: 'B3' },
    { at: [432, 200], id: 's3', name: '③ 測量', sub: '取片段比對、估計差距', pos: 'right', href: 'D7' },
    { at: [544, 280], id: 's4', name: '④ 採用', sub: '定出目標提前量', pos: 'above', href: 'D10' },
    { at: [790, 280], id: 's5', name: '⑤ 對齊', sub: '把人聲往前讀', pos: 'above', tone: 'ink', href: 'A14', early: true },
    { at: [900, 280], id: 's6', name: '⑥ 混音', sub: '兩路合成一路', pos: 'below', tone: 'out', href: 'C1' },
    { at: [1150, 170], id: 'aud', name: '聽眾', sub: '聽到混音', pos: 'above', a: 'end', tone: 'out', href: 'C3' },
    { at: [1150, 390], id: 's7', name: '⑦ 錄音', sub: '存成檔案', pos: 'below', a: 'end', tone: 'out', href: 'C6' },
  ],
};
const MOB = {
  w: 400, h: 680,
  voice: [[70, 40], [70, 320], [197, 394]],
  back: [[330, 40], [330, 320], [203, 394]],
  out: [[[200, 398], [200, 510], [95, 580], [95, 612]], [[200, 510], [305, 580], [305, 612]]],
  measure: [[78, 230], [322, 230]], taps: [[70, 230], [330, 230]],
  adopt: [[200, 296], [200, 362]],
  token: [{ at: [200, 230], dx: 0, dy: -12, a: 'middle' }, { at: [200, 330], dx: -12, dy: 5, a: 'end' }, { at: [200, 400], dx: -14, dy: 6, a: 'end' }],
  st: [
    { at: [70, 40], id: 'phone', name: '手機', sub: '歌手跟著唱', pos: 'right', tone: 'voice', early: true },
    { at: [70, 95], id: 's1', name: '① 收音', sub: '手機錄下人聲', pos: 'right', tone: 'voice', href: 'A1' },
    { at: [70, 150], id: 's2', name: '② 傳輸', sub: '經網路送到主機', pos: 'right', tone: 'voice', href: 'A7' },
    { at: [330, 40], id: 'robot', name: 'Robot', sub: '另一台播放器', pos: 'left', tone: 'back', href: 'B3', early: true },
    { at: [330, 95], id: 'hostb', name: '主機接收伴奏', sub: '錄下播放器的聲音', pos: 'left', tone: 'back', href: 'B3' },
    { at: [200, 230], id: 's3', name: '③ 測量', sub: '取片段比對、估計差距', pos: 'below', href: 'D7' },
    { at: [200, 312], id: 's4', name: '④ 採用', sub: '目標提前量', pos: 'right', href: 'D10', nodot: true },
    { at: [200, 400], id: 's5', name: '⑤ 對齊', sub: '把人聲往前讀', pos: 'right', dy: 9, tone: 'ink', href: 'A14', early: true },
    { at: [200, 470], id: 's6', name: '⑥ 混音', sub: '兩路合成一路', pos: 'right', tone: 'out', href: 'C1' },
    { at: [95, 612], id: 'aud', name: '聽眾', sub: '聽到混音', pos: 'below', tone: 'out', href: 'C3' },
    { at: [305, 612], id: 's7', name: '⑦ 錄音', sub: '存成檔案', pos: 'below', tone: 'out', href: 'C6' },
  ],
};

const KNOB = 13;                  // 把手半徑
// 點一站，說明展開在旁邊的空白處（設計座標）：x0–x1 是能用的寬度，y 是貼齊的那一邊，up＝往上長。
// lead 是從站連到說明的短線。手機改成緊接在那一站下面。
const SPOT = {
  phone: { x0: 96, x1: 396, y: 158, lead: [[90, 118], [90, 172], [92, 172]] },
  s1: { x0: 104, x1: 404, y: 158, lead: [[220, 118], [220, 150]] },
  s2: { x0: 104, x1: 404, y: 158, lead: [[330, 118], [330, 150]] },
  robot: { x0: 96, x1: 396, y: 424, up: true, lead: [[90, 462], [90, 408], [92, 408]] },
  hostb: { x0: 104, x1: 404, y: 424, up: true, lead: [[300, 462], [300, 432]] },
  s3: { x0: 96, x1: 396, y: 170, lead: [[416, 200], [402, 200]] },
  s4: { x0: 96, x1: 396, y: 210, lead: [[424, 280], [402, 280]] },
  s5: { x0: 690, x1: 1000, y: 212, up: true },
  s6: { x0: 690, x1: 1010, y: 356 },
  aud: { x0: 690, x1: 1000, y: 200, up: true, lead: [[1072, 140], [1006, 140]] },
  s7: { x0: 690, x1: 1000, y: 380, lead: [[1072, 428], [1006, 428]] },
};
// 內容依機制圖譜（Relay ca790fd）縮寫；fig 是一張 280×76 的小圖
const env = (pk, t0, t1, x0, x1, y, a, n = 90) => {
  const st = (t1 - t0) / n, up = [], dn = [];
  for (let i = 0; i <= n; i++) { const x = lerp(x0, x1, i / n), h = Math.max(.6, a * envAt(pk, t0 + i * st, st)); up.push(`${f1(x)} ${f1(y - h)}`); dn.push(`${f1(x)} ${f1(y + h)}`); }
  return `M${up.join('L')}L${dn.reverse().join('L')}Z`;
};
const P_ = (d, c) => `<path d="${d}" class="${c}"/>`;
const T_ = (x, y, t, a = 'start', c = '') => `<text x="${x}" y="${y}" text-anchor="${a}" class="${c}">${t}</text>`;
const INFO = {
  phone: { scene: 'p3', t: '歌手跟著手機上的歌唱。用喇叭放的話，歌會漏進麥克風；後面比對時會用到它。',
    fig: () => P_(env(PK.voice, 0, 2500, 0, 280, 36, 26), 'w-voice') + P_(env(PK.back, 0, 2500, 0, 280, 36, 10), 'w-leak') + T_(0, 74, '人聲', 'start', 'v') + T_(280, 74, '中間：漏進來的歌', 'end', 'b') },
  s1: { scene: 'c1', t: '聲音切成一包一包，每包 20 ms，並記下是什麼時候收的。', link: 'A1', n: '①',
    fig: () => P_(env(PK.voice, 0, 200, 0, 280, 34, 26), 'w-voice') + [...Array(9)].map((_, i) => P_(`M${28 * (i + 1)} 2V60`, 'cut')).join('') + P_('M0 62H28M0 59V65M28 59V65', 'ln') + T_(34, 74, '一包 20 ms') },
  s2: { scene: 't1', t: '封包經過網路，順序可能亂掉，也可能遺失。主機照編號排好，缺的先等一下，再請手機補送。', link: 'A7', n: '②',
    fig: () => [1, 2, 4, 3].map((n, i) => T_(20 + i * 26, 28, n, 'middle', 'num' + (n > 2 ? ' v' : ''))).join('') + P_('M124 23H156M150 18L156 23L150 28', 'ln') + [1, 2, 3, 4].map((n, i) => T_(180 + i * 26, 28, n, 'middle', 'num' + (n > 2 ? ' v' : ''))).join('') + T_(0, 58, '到的順序') + T_(168, 58, '主機排好') },
  robot: { scene: 'p1', t: 'Robot 是另一台機器，播同一首歌。它錄的是播放器的聲音，沒有人聲混在裡面。', link: 'B3',
    fig: () => P_(env(PK.back, 0, 2500, 0, 280, 32, 26), 'w-back') + T_(0, 74, '乾淨的伴奏', 'start', 'b') },
  hostb: { t: '伴奏也是每 20 ms 一框送進主機，排進主機的時間軸，當作人聲對齊的基準。', link: 'B3',
    fig: () => P_(env(PK.back, 0, 240, 0, 280, 32, 26), 'w-back') + [...Array(11)].map((_, i) => P_(`M${f1(280 / 12 * (i + 1))} 2V60`, 'cut')).join('') + T_(0, 74, '一格＝一框 20 ms') },
  s3: { scene: 'm1', t: `人聲和伴奏各取 6 秒，比對裡面的同一首歌，看人聲晚多少。不夠像，就不採用這次的結果。`, link: 'D7', n: '③',
    fig: () => P_(env(PK.back, -100 - RAW, 1300 - RAW, 0, 280, 18, 15), 'w-leak') + P_(env(PK.back, -100, 1300, 0, 280, 52, 15), 'w-back') + P_('M20 34V68M58 2V34', 'cut') + P_('M20 35H58M20 32V38M58 32V38', 'ln') + T_(64, 39, `晚 ${RAW} ms`) + T_(280, 11, '麥克風裡的歌', 'end', 'b') + T_(280, 74, '伴奏', 'end', 'b') },
  s4: { scene: 'a1', t: '可信度夠就先暫用；連續三次相差不超過 25 ms，才算確認。', link: 'D10', n: '④',
    fig: () => P_('M0 34H280', 'cut') + '<rect x="0" y="24" width="280" height="20" class="band"/>' + [[50, 37], [130, 31], [210, 34]].map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="5" class="pt"/>` + T_(x, 62, `第 ${i + 1} 次`, 'middle')).join('') + T_(280, 18, '相差 25 ms 以內', 'end') },
  s5: { scene: 'r1', t: `主機晚 ${600} ms 才混音，這段時間收到的聲音都先留著，所以人聲能往前讀 ${RAW} ms。`, link: 'A14', n: '⑤',
    fig: () => P_(env(PK.voice, 1250 - RAW - 230, 1250 - RAW + 710, 0, 280, 18, 14), 'w-voice') + P_(env(PK.back, 1250 - 230, 1250 + 710, 0, 280, 54, 14), 'w-back') + P_('M69 0V70', 'ln dash') + P_('M125 2V34M69 36H125M120 32L125 36L120 40', 'ln') + T_(131, 40, `人聲讀這裡，新 ${RAW} ms`) + T_(66, 76, '混音位置', 'middle') },
  s6: { scene: 'x1', t: '每 20 ms 混一格：同一刻的人聲和伴奏相加，就是房間聽到的聲音。', link: 'C1', n: '⑥',
    fig: () => P_(env(PK.voice, 0, 1250, 0, 80, 34, 24, 40), 'w-voice') + T_(92, 39, '＋', 'middle') + P_(env(PK.back, 0, 1250, 104, 180, 34, 24, 40), 'w-back') + T_(191, 39, '＝', 'middle') + P_(env(MIX(), 0, 1250, 203, 280, 34, 24, 40), 'w-out') },
  aud: { scene: 'x4', t: '混好的聲音送到每位聽眾那裡。各自先存一小段再播，網路短暫不穩時比較不會斷。', link: 'C3',
    fig: () => P_('M0 34H60M60 34L100 12H140M60 34H140M60 34L100 56H140', 'lo') + [12, 34, 56].map((y) => P_(env(MIX(), 0, 1250, 150, 280, y, 9, 60), 'w-out')).join('') },
  s7: { scene: 'k1', t: '錄下的是混好的聲音。停止後會核對長度，對得上才留下檔案。', link: 'C6', n: '⑦',
    fig: () => P_(env(MIX(), 0, 2500, 0, 280, 30, 24), 'w-out') + P_('M0 62H280M0 58V66M280 58V66', 'ln') + T_(140, 76, '長度對得上', 'middle', 'halo') },
};
let mixPk = null;
const MIX = () => mixPk || (mixPk = PK.voice.map((v, i) => Math.min(1, .62 * v + .55 * PK.back[i])));

function rel(el) {
  const r = el.getBoundingClientRect(), s = stick.getBoundingClientRect();
  return { top: r.top - s.top, bottom: r.bottom - s.top };
}
function prepRoute(pts) {
  const len = [0];
  for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, len, total: len[len.length - 1] };
}
function routeAt(r, f) {
  const d = f * r.total;
  let i = 1; while (i < r.pts.length - 1 && r.len[i] < d) i++;
  const [ax, ay] = r.pts[i - 1], [bx, by] = r.pts[i];
  const seg = r.len[i] - r.len[i - 1] || 1, t = clamp((d - r.len[i - 1]) / seg, 0, 1);
  return [lerp(ax, bx, t), lerp(ay, by, t), -(by - ay) / seg, (bx - ax) / seg];
}

function layout() {
  // 先量沒打開題目時的版面：總圖的座標不因題目而變
  const y0 = scrollY;
  sec.style.setProperty('--extra', '0px'); mapTop.classList.add('is-base'); flat = null; extra = 0;
  layoutId++;
  W = stick.clientWidth; H = stick.clientHeight; narrow = W < 720;
  const low = H < 480 && W >= 560;   // 橫放的手機
  const top = rel($('#heroTop')).bottom + (low ? 42 : narrow ? 42 : 58);
  const bot = rel($('#heroBottom')).top - (low ? 28 : narrow ? 32 : 36);
  const pad = narrow ? 20 : 56;
  const x0 = Math.max(pad, (W - 1200) / 2 + pad);
  const h = Math.max(low ? 112 : 120, bot - top);
  hero = { x0, x1: W - x0, vy: top + h * .26, by: top + h * .78, A: Math.min(narrow ? 40 : 66, h * .19) };
  visMs = (narrow ? 4 : 8) * BEAT;
  NPTS = narrow ? 150 : 280;
  hero.px = (hero.x1 - hero.x0) / visMs;
  const g = hero;
  grab.setAttribute('x', g.x0 - 8); grab.setAttribute('width', g.x1 - g.x0 + 16);
  grab.setAttribute('y', g.vy - g.A - 6); grab.setAttribute('height', 2 * g.A + 12 + KNOB * 2 + 8);
  g.ky = g.vy + g.A + KNOB + 6;

  // 直式平板也用直式總圖；橫式縮太小時站名會擠在一起
  const D = narrow || low || (W < 960 && H > W * .9) ? MOB : DESK;
  mapTop.classList.toggle('is-short', D === MOB);
  const mt = rel(mapTop).bottom + 16;
  spare = low ? Math.max(0, Math.ceil(mt + 616 - H)) : 0;   // 橫放的手機太矮：總圖往下加長，捲動來看
  svg.setAttribute('viewBox', `0 0 ${W} ${H + spare}`);
  const mb = H + spare - 16, ml = narrow ? 8 : pad * .6, mr = W - ml;
  const s = Math.min((mr - ml) / D.w, (mb - mt) / D.h);
  const sx = D === MOB ? Math.min((mr - ml) / D.w, s * (low ? 1.7 : 1.25)) : s;   // 矮螢幕：直式總圖可以比較寬
  const ox = ml + ((mr - ml) - D.w * sx) / 2, oy = mt + ((mb - mt) - D.h * s) / 2;
  const T = ([x, y]) => [ox + x * sx, oy + y * s];
  routes = { voice: prepRoute(D.voice.map(T)), back: prepRoute(D.back.map(T)) };
  buildMap(D, T, s < (D === MOB ? .86 : .95));
  buildGrid(); placeWalk();
  mapTop.classList.remove('is-base');
  drawAsk();
  if (scrollY !== y0) window.scrollTo({ top: y0, behavior: 'instant' });   // 量版面時頁面會短暫變矮
  if (openId) placeInfo();
  markDirty();
}

function buildGrid() {
  gGrid.replaceChildren();
  const g = hero;
  for (let b = 0; b <= visMs / BEAT; b++) {
    const x = g.x0 + b * BEAT * g.px;
    mk('line', { x1: x, x2: x, y1: g.vy - g.A - 22, y2: g.by + g.A + 10, class: 'grid-beat' + (((ws / BEAT + b) % 4) ? '' : ' is-bar') }, gGrid);
  }
  const vl = mk('text', { x: g.x0, y: g.vy - g.A - 32, class: 'track-label voice' }, gGrid);
  vl.textContent = '麥克風收到：人聲';
  mk('tspan', { class: 'leak' }, vl).textContent = '＋漏進來的歌';
  mk('text', { x: g.x0, y: g.by + g.A + 30, class: 'track-label back' }, gGrid).textContent = '伴奏：Robot 播的同一首歌';
  if (!narrow) mk('text', { x: g.x1, y: g.by + g.A + 30, 'text-anchor': 'end', class: 'track-label' }, gGrid).textContent = '虛線＝拍子';
  cache.annot = cache.conn = cache.wave = null;
}

function buildMap(D, T, tight) {
  gMap.replaceChildren();
  const lines = mk('g', {}, gMap);
  const path = (pts) => 'M' + pts.map(T).map(([x, y]) => `${f1(x)} ${f1(y)}`).join('L');
  const outs = D.out.map((o) => mk('path', { d: path(o), class: 'm-out', pathLength: 1 }, lines));
  mk('path', { d: path(D.measure), class: 'm-dash' }, lines);
  const [a0, a1] = D.adopt.map(T), dir = Math.sign(a1[0] - a0[0]) || 0, dv = Math.sign(a1[1] - a0[1]) || 0;
  mk('path', { d: path(D.adopt), class: 'm-dash' }, lines);
  mk('path', { d: dir ? `M${a1[0] - 8 * dir} ${a1[1] - 5}L${a1[0]} ${a1[1]}L${a1[0] - 8 * dir} ${a1[1] + 5}` : `M${a1[0] - 5} ${a1[1] - 8 * dv}L${a1[0]} ${a1[1]}L${a1[0] + 5} ${a1[1] - 8 * dv}`, class: 'm-dash', 'stroke-dasharray': 'none' }, lines);
  for (const t of D.taps) { const [x, y] = T(t); mk('circle', { cx: x, cy: y, r: 5, class: 'm-tap' }, lines); }
  const hosts = [];
  for (const st of D.st) {
    const [x, y] = T(st.at);
    const host = mk('g', { class: 'st', role: 'button', tabindex: 0, 'data-id': st.id, 'aria-expanded': 'false', 'aria-controls': 'info' }, gMap);
    if (st.tone && !st.nodot) mk('circle', { cx: x, cy: y, r: 6, class: `m-dot ${st.tone}` }, host);
    let nx = x, ny, sy, anchor = st.a || 'middle';
    if (st.pos === 'above') { ny = y - 32; sy = y - 13; }
    else if (st.pos === 'below') { ny = y + (tight ? 24 : 30); sy = y + 49; }
    else { ny = y - 2; sy = y + 17; nx = x + (st.pos === 'right' ? 14 : -14); anchor = st.pos === 'right' ? 'start' : 'end'; }
    if (st.dy) { ny += st.dy; sy += st.dy; }
    if (st.a === 'start') nx -= 6; if (st.a === 'end') nx += 6;
    mk('text', { x: nx, y: ny, 'text-anchor': anchor, class: 'm-name' }, host).textContent = st.name;
    if (!tight) mk('text', { x: nx, y: sy, 'text-anchor': anchor, class: 'm-sub' }, host).textContent = st.sub;
    const bb = host.getBBox();
    host.prepend(mk('rect', { x: bb.x - 6, y: bb.y - 6, width: bb.width + 12, height: bb.height + 12, class: 'hit' }));
    hosts.push({ el: host, early: !!st.early, id: st.id });
  }
  const lead = mk('path', { class: 'lead' }, gMap);
  const tok = mk('g', { class: 'token', 'aria-hidden': 'true' }, gMap);
  mk('circle', { r: 5 }, tok); mk('text', {}, tok);
  mapEls = { outs, lines, hosts, lead, tok, T, D, tight, s: T([1, 0])[0] - T([0, 0])[0] };
  markOpen();
}

// ── 繪製 ─────────────────────────────────
// m＝變形進度（0 開場波形，1 總圖路線）。上緣對到路線的上側，下緣對到下側，收縮時不交叉。
function wave(pk, shift, y0, amp, route, m, half, pow = 1) {
  const g = hero, step = visMs / (NPTS - 1), top = [], bot = [];
  const keep = 1 - ease(clamp(m * 1.6, 0, 1));
  for (let i = 0; i < NPTS; i++) {
    const t = ws + i * step - shift;
    const a = Math.max(1.2, amp * envAt(pk, t, step) ** pow * keep);
    const hx = g.x0 + i * step * g.px;
    const [rx, ry, nx, ny] = routeAt(route, i / (NPTS - 1));
    top.push(`${f1(lerp(hx, rx - nx * half, m))} ${f1(lerp(y0 - a, ry - ny * half, m))}`);
    bot.push(`${f1(lerp(hx, rx + nx * half, m))} ${f1(lerp(y0 + a, ry + ny * half, m))}`);
  }
  return 'M' + top.join('L') + 'L' + bot.reverse().join('L') + 'Z';
}

function lagText(v) {
  const r = Math.round(v);
  if (Math.abs(r) <= 3) return '對準';
  return r > 0 ? `晚 ${r} ms` : `早 ${-r} ms`;
}

function drawWaves(m) {
  const key = `${layoutId}|${ws}|${(L + tease).toFixed(2)}|${m.toFixed(4)}|${aligned}`;
  if (cache.wave === key) return;
  cache.wave = key;
  const g = hero;
  wB.setAttribute('d', wave(PK.back, 0, g.by, g.A, routes.back, m, 1.5));
  wV.setAttribute('d', wave(PK.voice, L + tease, g.vy, g.A, routes.voice, m, 1.5));
  // 漏進麥克風的歌：和人聲走同一條路，所以一起晚
  wLeak.setAttribute('d', wave(PK.back, L + tease, g.vy, g.A * .34, routes.voice, m, 0, 3));
  wLeak.style.opacity = clamp(1 - m * 3, 0, 1);
}

// 尺和把手在同一條線上：左端是拍子，右端是人聲現在的位置，把手就是可以拖的地方。
// 對準後尺留在原地，方向反過來：從剛收到的位置指回拍子，表示往前讀了多少。
function drawAnnot() {
  const v = L + tease;
  const key = `${layoutId}|${ws}|${v.toFixed(1)}|${aligned}|${touched}|${!!anim}`;
  if (cache.annot === key) return;
  cache.annot = key;
  gAnnot.replaceChildren();
  const g = hero, y = g.ky, bx = g.x0 + BEAT * g.px, ex = bx + v * g.px, rx = bx + RAW * g.px;
  const line = (d, cls) => mk('path', { d, class: cls }, gAnnot);
  const label = (x, t, cls = 'bracket-text') => { const e = mk('text', { x: f1(x), y: y + 5, class: cls }, gAnnot); e.textContent = t; return e; };
  line(`M${f1(bx)} ${f1(g.vy - g.A - 22)}V${f1(y + KNOB)}`, 'target');
  if (aligned) {
    line(`M${f1(rx)} ${y - 6}V${y + 6}M${f1(rx)} ${y}H${f1(bx + KNOB + 3)}`, 'bracket');
    label(rx + 10, `往前讀 ${RAW} ms`);
  } else {
    if (Math.abs(ex - bx) > 1) line(`M${f1(bx)} ${y}H${f1(ex)}`, 'bracket');
    if (anim) line(`M${f1(ex)} ${y - 6}V${y + 6}`, 'bracket');
    const t = label(Math.max(bx, ex) + (anim ? 10 : KNOB + 9), lagText(L));
    if (!touched && !anim) mk('tspan', { class: 'drag-hint', dx: 10 }, t).textContent = narrow ? '← 拖到虛線' : '← 往左拖，對到拍子的虛線';
  }
  if (anim) return;
  mk('circle', { cx: f1(ex), cy: f1(y), r: KNOB, class: 'knob' }, gAnnot);
  line(`M${f1(ex - 3.5)} ${y - 4}l-4 4l4 4M${f1(ex + 3.5)} ${y - 4}l4 4l-4 4`, 'knob-arrow');
}

// 進場時人聲自己往拍子探一下再彈回，示範它可以拖；只做一次，數字不跟著變
let tease = 0, teaseT = 0;
function endTease() { if (teaseT) { teaseT = 0; tease = 0; dirty = true; } }
function stepTease(now) {
  const t = (now - teaseT) / 1300;
  if (t >= 1) { endTease(); return; }
  if (t > 0) { tease = -75 * Math.sin(Math.PI * t) ** 2; dirty = true; }
}

// 量測：從人聲軌裡的「漏進來的歌」連到伴奏的同一拍
function drawConn() {
  const k = anim ? anim.k : 0;
  const key = `${layoutId}|${ws}|${L.toFixed(1)}|${k}`;
  if (cache.conn === key) return;
  cache.conn = key;
  gConn.replaceChildren();
  const g = hero;
  for (let b = 0; b < Math.min(k, visMs / BEAT); b++) {
    const xb = g.x0 + b * BEAT * g.px, xl = xb + L * g.px;
    if (xl > g.x1) continue;
    mk('line', { x1: f1(xl), y1: f1(g.vy + g.A * .34 + 4), x2: f1(xb), y2: f1(g.by - g.A * .62), class: 'conn' }, gConn);
    mk('circle', { cx: f1(xl), cy: f1(g.vy + g.A * .34 + 4), r: 3, class: 'm-tap' }, gConn);
  }
}

function drawHead(pos, ho) {
  if (pos == null || ho <= 0) { head.style.opacity = 0; return; }
  const g = hero, x = f1(g.x0 + (pos - ws) * g.px);
  head.setAttribute('x1', x); head.setAttribute('x2', x);
  head.setAttribute('y1', g.vy - g.A - 22); head.setAttribute('y2', g.by + g.A + 10);
  head.style.opacity = ho;
}

const PREBUFFER = 600;             // 主機混音前先留的聲音（ms）

// 190 ms 沿著 ③ 量到 → ④ 採用 → ⑤ 往前讀走過去，按了才播；q 是進度，0 還沒播、1 走完
const STEPS = [
  { id: 's3', lab: `晚 ${RAW} ms`, say: `③ 主機拿兩路裡的同一首歌來比，量出人聲晚 ${RAW} ms。` },
  { id: 's4', lab: `採用 ${RAW} ms`, say: `④ 結果可信，就採用 ${RAW} ms，當作人聲要提前的量。` },
  { id: 's5', lab: `往前讀 ${RAW} ms`, say: `⑤ 人聲往前讀 ${RAW} ms，和伴奏回到同一拍，再一起混音。` },
];
const REST = '點一站看它做什麼，或選一個問題。';
const WALK = 6000;                // 三步全程（ms）
const ALL = `③ 量出晚 ${RAW} ms，④ 結果可信就採用，⑤ 人聲往前讀 ${RAW} ms，和伴奏回到同一拍。`;
const walk = $('#walk'), walkBtn = $('#walkBtn'), walkText = $('#walkText');
let walkT = 0, walkQ = 0;         // walkT：開始播的時間，0＝沒在播
function stepWalk(now) {
  walkQ = clamp((now - walkT) / WALK, .001, 1); dirty = true;
  if (walkQ >= 1) walkT = 0;
}
function stopWalk() { if (walkT) { walkT = 0; walkQ = 0; markDirty(); } }
walkBtn.addEventListener('click', (e) => {
  e.stopPropagation(); closeInfo();
  if (reduce.matches) walkQ = 1; else { walkQ = .001; walkT = performance.now(); }
  markDirty();
});
// 桌機放在 ③ 左邊的空白，說明接在下面；手機放在 ③ 上方，說明寫在標題下
function placeWalk() {
  const { T, D } = mapEls, tall = D === MOB, [x, y] = T(tall ? [200, 200] : [150, 196]), [x1] = T([404, 0]);
  walk.classList.toggle('is-tall', tall);
  walk.style.cssText = `left:${f1(x)}px;top:${f1(y)}px;${tall ? '' : `width:${f1(x1 - x)}px`}`;
}
function drawSteps(q) {
  const done = q >= 1, k = clamp(Math.floor(q * 3), 0, 2), f = clamp(q, 0, 1) * 3 - k;
  const { tok, D, T, hosts } = mapEls, a = D.token[k], b = D.token[Math.min(2, k + 1)];
  const go = done || k === 2 ? 0 : ease(clamp((f - .68) / .32, 0, 1));   // 每一站先停，再走向下一站
  const [ax, ay] = T(a.at), [bx, by] = T(b.at);
  tok.style.display = q > 0 ? '' : 'none';
  tok.setAttribute('transform', `translate(${f1(lerp(ax, bx, go))} ${f1(lerp(ay, by, go))})`);
  const tx = tok.lastChild, c = go > .5 ? b : a;
  tx.setAttribute('x', c.dx); tx.setAttribute('y', D === DESK && c.a === 'end' && mapEls.s < .95 ? 44 : c.dy); tx.setAttribute('text-anchor', c.a);
  setText(tx, STEPS[go > .5 ? k + 1 : k].lab);
  const on = q > 0 && !done ? STEPS[go > .5 ? k + 1 : k] : null;
  for (const h of hosts) h.el.classList.toggle('is-now', !!on && h.id === on.id);
  gMap.classList.toggle('stepping', !!on && !openId);
  const say = on ? on.say : done ? (reduce.matches ? ALL : STEPS[2].say) : '';
  walk.classList.toggle('is-playing', !!on);
  setText(walkBtn, q > 0 ? '再看一次' : `看 ${RAW} ms 怎麼補回來`);
  setText(walkText, D === MOB ? '' : say);
  if (!asking()) setText(mapLede, (D === MOB && say) || REST);
}
const mapLede = $('#mapLede'), midCap = $('#midCap'), midTitle = $('#midTitle'), midText = $('#midText');
function midCopy() {
  setText(midTitle, '人聲和伴奏走不同的路');
  setText(midText, aligned ? `剛才那 ${RAW} ms，是主機在途中量出來、補回來的。`
    : Math.abs(L) <= 3 ? `你剛才靠耳朵和眼睛對準，Relay 則要自己量出這 ${RAW} ms。`
      : `人聲從手機來，伴奏從 Robot 來，播放和傳送的時間都不同，所以差了 ${RAW} ms。`);
}

const PH = 1;                     // 捲完時的進度；總圖在 .76 完全展開，剩下的是停留
function applyScroll() {
  let m, heroO, mapO, eO, midO = 0;
  if (reduce.matches) {
    const on = p > .5; m = on ? 1 : 0; heroO = on ? 0 : 1; mapO = eO = on ? 1 : 0;
  } else {
    const p0 = p * PH;   // 前段的捲動距離和以前一樣
    heroO = 1 - clamp((p0 - .03) / .1, 0, 1);
    m = ease(clamp((p0 - .08) / .3, 0, 1));
    eO = clamp((m - .94) / .06, 0, 1);
    midO = Math.min(clamp((p0 - .13) / .06, 0, 1), 1 - clamp((p0 - .54) / .06, 0, 1));
    mapO = clamp((p0 - .6) / .16, 0, 1);
  }
  stick.style.setProperty('--hero-o', heroO.toFixed(3));
  stick.style.setProperty('--map-o', mapO.toFixed(3));
  midCap.style.opacity = midO; midCap.style.visibility = midO > .02 ? '' : 'hidden';
  if (midO > 0) midCopy();
  if (openId && mapO < .9) closeInfo();
  if (asking() && mapO < 1) setMode('main');   // 往回捲離開總圖，題目就收起來
  if (mapO < .9) { stopWalk(); if (location.hash === '#map') putUrl(''); }
  drawSteps(mapO < .9 ? 0 : walkQ);
  stick.classList.toggle('show-hero', heroO > .02);
  stick.classList.toggle('show-map', mapO > .02);
  mapEls.lines.style.opacity = mapO;
  mapEls.lead.style.opacity = mapO;
  for (const o of mapEls.outs) o.style.strokeDasharray = `${mapO} 1`;
  for (const h of mapEls.hosts) {
    const o = h.early ? eO : mapO;
    h.el.style.opacity = o;
    h.el.style.visibility = o > .02 ? '' : 'hidden';
  }
  // 離開開場就停聲、取消量測
  const shown = heroO > .4;
  if (!shown && heroShown) { stopAudio(); cancelMeasure(); }
  heroShown = shown;
  return { m, heroO };
}

function render() {
  const { m } = applyScroll();
  const pos = playPos();
  const nws = narrow && pos != null ? Math.floor(pos / visMs) * visMs : 0;
  if (nws !== ws) { ws = nws; buildGrid(); }
  const ho = clamp(1 - m * 2.5, 0, 1);
  drawWaves(m);
  gGrid.style.opacity = ho; gAnnot.style.opacity = ho; gConn.style.opacity = ho;
  drawAnnot(); drawConn(); drawHead(pos, ho);
  grab.style.display = m > .05 ? 'none' : '';
  title.style.setProperty('--ghost', `${(L / RAW * .08).toFixed(4)}em`);
  title.style.setProperty('--ghost-o', Math.abs(L) <= 3 ? 0 : .5);
  setText(lag, anim && anim.readout ? anim.readout : lagText(L));
}

// ── 互動 ─────────────────────────────────
function report() {
  const r = Math.round(L), ahead = RAW - r;
  if (Math.abs(r) <= 3) {
    setStatus(`對準了，你把人聲往前推了 ${ahead} ms。接著按「讓 Relay 量」，看主機怎麼做。`);
    stick.classList.add('is-hit'); clearTimeout(hitTimer);
    hitTimer = setTimeout(() => stick.classList.remove('is-hit'), 900);
  } else if (Math.abs(r) <= 15) setStatus(`很接近了，還${r > 0 ? '晚' : '早'} ${Math.abs(r)} ms，這點差距已經很難聽出來。`);
  else if (r > 0) setStatus(`還晚 ${r} ms。繼續往左推${playing ? '' : '，可以邊聽邊拖'}。`);
  else setStatus(`推過頭了，人聲早了 ${-r} ms。往右拉回一點。`);
}
function userMove(v) { endTease(); touched = true; clearAligned(); setL(v); }
function svgX(e) { return e.clientX - svg.getBoundingClientRect().left; }

svg.addEventListener('pointerdown', (e) => {
  if (anim || grab.style.display === 'none' || e.button > 0 || !e.isPrimary) return;   // 第二根手指不算
  const y = e.clientY - svg.getBoundingClientRect().top;
  if (y < hero.vy - hero.A - 16 || y > hero.ky + KNOB + 8) return;
  endTease();
  drag = { x: svgX(e), L0: L, on: false, id: e.pointerId, touched, aligned };
});
svg.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = svgX(e) - drag.x;
  if (!drag.on) {
    if (Math.abs(dx) < 4) return;
    drag.on = true; svg.setPointerCapture(e.pointerId); stick.classList.add('is-drag');
  }
  userMove(drag.L0 + dx / hero.px);
});
const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  if (drag.on && e.type === 'pointercancel') {   // 被系統中斷（多半是改成捲動）：當作沒拖過
    ({ touched, aligned } = drag); stick.classList.toggle('is-aligned', aligned); setL(drag.L0);
  } else if (drag.on) {
    if (Math.abs(L) <= 10) setL(0);   // 很接近時吸住
    report();
  }
  drag = null; stick.classList.remove('is-drag');
};
svg.addEventListener('pointerup', endDrag);
svg.addEventListener('pointercancel', endDrag);

grab.addEventListener('keydown', (e) => {
  if (anim || e.altKey || e.ctrlKey || e.metaKey) return;
  const step = e.shiftKey ? 20 : 5;
  const next = { ArrowLeft: L - step, ArrowDown: L - step, ArrowRight: L + step, ArrowUp: L + step,
    PageDown: L - 20, PageUp: L + 20, Home: RAW - MAX_AHEAD, End: RAW }[e.key];
  if (next === undefined) return;
  e.preventDefault(); userMove(next); report();
});
for (const b of document.querySelectorAll('[data-nudge]')) {
  b.addEventListener('click', () => { if (!anim) { userMove(L + Number(b.dataset.nudge)); report(); } });
}

playBtn.addEventListener('click', () => { endTease(); playing ? stopAudio() : play(); });

function clearAligned() {
  if (!aligned) return;
  aligned = false; stick.classList.remove('is-aligned'); markDirty();
}
function endMeasureUi() {
  stick.classList.remove('is-measuring'); measureBtn.disabled = false;
}
function cancelMeasure() {
  if (!anim) return;
  setL(anim.L0); anim = null; endMeasureUi(); setStatus(DEFAULT_STATUS);
}

measureBtn.addEventListener('click', () => {
  if (anim) return;
  endTease();
  if (!playing) play();
  clearAligned();
  anim = { t0: performance.now(), L0: L, ahead: Math.round(RAW - L), k: 0, readout: '比對中' };
  stick.classList.add('is-measuring'); measureBtn.disabled = true;
});
$('#reset').addEventListener('click', () => {
  stopAudio();
  anim = null; endMeasureUi(); touched = false; clearAligned();
  setL(RAW); setStatus(DEFAULT_STATUS);
});
$('#skip').addEventListener('click', () => {
  stopAudio(); cancelMeasure();
  let done = false;
  const focusMap = () => { if (done) return; done = true; scrollDirty = true; frame(performance.now(), true); if (stick.classList.contains('show-map')) mapTitle.focus({ preventScroll: true }); };
  if ('onscrollend' in window) addEventListener('scrollend', focusMap, { once: true });
  setTimeout(focusMap, 1200);
  window.scrollTo({ top: endY(), behavior: reduce.matches ? 'auto' : 'smooth' });
});
document.addEventListener('visibilitychange', () => { if (document.hidden) stopAudio(false); });

// 量測：退回原始 → 比對中（連線一拍一拍出現）→ 停住看結果 → 往前讀對準
function stepAnim(now) {
  const t = Math.max(0, now - anim.t0), R = reduce.matches;
  const A = R ? 0 : 400, B = R ? 0 : 1600, Hd = R ? 0 : 2400, C = R ? 0 : 3200;
  const beats = visMs / BEAT;
  if (t < A) {
    setL(lerp(anim.L0, RAW, ease(t / A)));
    setStatus('主機看的是剛收到、還沒調整的聲音。');
  } else if (t < B) {
    if (L !== RAW) setL(RAW);
    const k = Math.ceil(((t - A) / (B - A)) * beats);
    if (k !== anim.k) { anim.k = k; markDirty(); }
    setStatus('拿麥克風收到的歌（中間的細峰），和 Robot 的伴奏比對。');
  } else if (t < Hd) {
    if (L !== RAW) setL(RAW);
    if (anim.k !== beats) { anim.k = beats; markDirty(); }
    if (anim.readout !== `量到 ${RAW} ms`) { anim.readout = `量到 ${RAW} ms`; markDirty(); }
    setStatus(`這次比對可信，主機採用 ${RAW} ms 當目標提前量。`);
  } else if (t < C) {
    anim.readout = null; anim.k = beats;
    setL(lerp(RAW, 0, ease((t - Hd) / (C - Hd))));
    setStatus(`主機先把聲音留一小段（預設 ${PREBUFFER} ms）才混，所以人聲能往前讀 ${RAW} ms。`);
  } else {
    setL(0);
    const was = anim.ahead;
    anim = null; endMeasureUi(); aligned = true; stick.classList.add('is-aligned'); markDirty();
    setStatus(`${touched ? `你推了 ${was} ms，Relay 量到 ${RAW} ms。` : ''}主機留著 ${PREBUFFER} ms 還沒混的聲音，所以人聲能往前讀 ${RAW} ms，和伴奏對在同一拍。`);
  }
}

// ── 點一站，就地展開 ──────────────────────────
const info = $('#info');
let openId = null;
let spare = 0;                    // 橫放的手機，總圖固定多出來的高度
let extra = 0;                    // 手機開題或展開一站時，開場區塊多出來的高度
// 手機：說明插在這一站下面，後面的站整段往下讓，不蓋住任何一站
let flat = null;                  // 還沒讓開時的座標
function unfold() {
  if (!flat) return;
  const T = flat; flat = null; extra = spare;
  redraw(T);
  if (scrollY > endY()) window.scrollTo({ top: endY(), behavior: 'instant' });
}
function redraw(T) {
  const had = gMap.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  sec.style.setProperty('--extra', `${extra}px`);
  svg.setAttribute('viewBox', `0 0 ${W} ${H + extra}`);
  buildMap(mapEls.D, T, mapEls.tight); placeWalk();
  if (had) mapEls.hosts.find((x) => x.id === had).el.focus({ preventScroll: true });
}
function markOpen() {
  for (const h of mapEls.hosts) { h.el.classList.toggle('is-open', h.id === openId); h.el.setAttribute('aria-expanded', String(h.id === openId)); }
}
function placeInfo() {
  const { T, D, s, lead } = mapEls, sp = SPOT[openId], st = D.st.find((x) => x.id === openId);
  const tall = D === MOB;
  info.classList.toggle('is-narrow', tall);
  info.style.cssText = '';
  if (tall) {
    lead.setAttribute('d', '');
    const base = flat = T, cut = base(st.at)[1] + (st.dy ?? 0) + (st.pos === 'below' ? (mapEls.tight ? 34 : 58) : mapEls.tight ? 12 : 26), h = info.offsetHeight;
    extra = spare + h + 8;
    redraw((q) => { const [x, y] = base(q); return [x, y > cut ? y + extra : y]; });
    info.style.top = `${f1(cut)}px`;
    const over = info.getBoundingClientRect().bottom + 8 - innerHeight;
    if (over > 0) window.scrollBy({ top: over, behavior: 'instant' });
    return;
  }
  const [x0, y] = T([sp.x0, sp.y]), [x1] = T([sp.x1, 0]);
  info.style.left = `${f1(x0)}px`; info.style.width = `${f1(Math.min(x1 - x0, 340))}px`;
  if (openId === 's3' || openId === 's4' || openId === 'aud' || openId === 's7') { info.style.left = `${f1(x1 - Math.min(x1 - x0, 340))}px`; }
  if (sp.up) info.style.bottom = `${f1(H - y)}px`; else info.style.top = `${f1(y)}px`;
  lead.setAttribute('d', !sp.lead ? '' : 'M' + sp.lead.map(T).map((q) => q.map(f1).join(' ')).join('L'));
}
// 開著的站寫進網址：去了別頁再回來，還停在這一站
const putUrl = (hash) => { if (location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash); };
function openInfo(id) {
  if (openId === id) { closeInfo(); return; }
  closeInfo(); stopWalk();
  openId = id; walk.hidden = true;
  const d = INFO[id], st = mapEls.D.st.find((x) => x.id === id);
  $('#infoFig').innerHTML = d.fig();
  $('#infoText').textContent = d.t;
  const a = $('#infoLink');
  if (d.link) a.href = withFrom(`atlas.html#${d.link}`, id);
  a.hidden = !d.link; a.textContent = '看怎麼判斷 →';
  const b = $('#infoStory');
  b.hidden = !d.scene; b.href = withFrom(`story.html#${d.scene}`, id);
  info.setAttribute('aria-label', st.name);
  info.hidden = false;
  markOpen(); putUrl(`#${id}`);
  placeInfo(); markDirty();
}
function closeInfo() {
  if (!openId) return;
  if (location.hash === `#${openId}`) putUrl('#map');
  openId = null; info.hidden = true; walk.hidden = false; mapEls.lead.setAttribute('d', '');
  markOpen(); unfold();
  markDirty();
}
gMap.addEventListener('click', (e) => { const h = e.target.closest('.st'); if (h) { e.stopPropagation(); openInfo(h.dataset.id); } });
gMap.addEventListener('keydown', (e) => { const h = e.target.closest('.st'); if (h && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openInfo(h.dataset.id); } });
stick.addEventListener('click', (e) => { if (openId && !info.contains(e.target)) closeInfo(); });
$('#infoClose').addEventListener('click', () => { const h = mapEls.hosts.find((x) => x.id === openId); closeInfo(); h?.el.focus({ preventScroll: true }); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && openId) { const h = mapEls.hosts.find((x) => x.id === openId); closeInfo(); h.el.focus({ preventScroll: true }); } });

// ── 四個問題：主線留在原位，疊上一題 ─────────────
const MAIN = mapTitle.textContent;
const tabs = [...document.querySelectorAll('[data-mode]')];
const endY = () => sec.offsetTop + sec.offsetHeight - stick.offsetHeight;   // 主線全部展開的位置
function asking() { return current() !== 'main'; }
function drawAsk(m = current()) {
  extra = Math.max(spare, show(m, { W, H, tall: mapEls.D === MOB, T: mapEls.T }));
  sec.style.setProperty('--extra', `${extra}px`);
}
// 開一題之前先捲到主線展開的位置；主線固定在畫面上，所以看不出移動
function setMode(m, nav) {
  const was = current(), url = `#${m === 'main' ? 'map' : m}`;
  closeInfo(); stopWalk();
  if (m !== 'main') { stopAudio(); cancelMeasure(); }
  const [t, l] = m === 'main' ? [MAIN, REST] : headOf(m);
  setText(mapTitle, t); setText(mapLede, l);
  for (const b of tabs) b.setAttribute('aria-pressed', String(b.dataset.mode === m));
  stick.classList.toggle('is-asking', m !== 'main');
  drawAsk(m);
  if (nav === 'push' && was !== m) history.pushState(null, '', url); else if (nav !== 'keep') history.replaceState(null, '', url);
  if (m !== 'main') { const y = endY(); if (scrollY < y - 1 || nav === 'push') window.scrollTo({ top: y, behavior: 'instant' }); }
  scrollDirty = true; kick();
}
for (const b of tabs) b.addEventListener('click', (e) => { e.stopPropagation(); if (b.dataset.mode !== current()) setMode(b.dataset.mode, 'push'); });
function fromUrl() {
  const h = location.hash.slice(1), m = isQuestion(h) ? h : 'main';
  if (m !== current()) setMode(m, 'keep');
  // #map 直接到總圖；#s3 這類是某一站，順便展開
  const st = mapEls.hosts.some((x) => x.id === h);
  if (h !== 'map' && !st) return;
  if (scrollY < endY() - 1) window.scrollTo({ top: endY(), behavior: 'instant' });
  scrollDirty = true; kick();
  if (!st) closeInfo(); else if (openId !== h) openInfo(h);
}
$('#replay').addEventListener('click', (e) => { e.stopPropagation(); closeInfo(); window.scrollTo({ top: 0, behavior: reduce.matches ? 'auto' : 'smooth' }); });
addEventListener('popstate', fromUrl);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !openId && asking()) { setMode('main', 'push'); tabs[0].focus({ preventScroll: true }); } });

// ── 主迴圈 ───────────────────────────────
function frame(now, once) {
  if (!once) running = false;
  if (scrollDirty) {
    const r = sec.getBoundingClientRect();
    p = clamp(-r.top / Math.max(1, r.height - stick.offsetHeight), 0, 1);
    scrollDirty = false; dirty = true;
  }
  if (anim) stepAnim(now);
  if (walkT) stepWalk(now);
  if (teaseT) stepTease(now);
  if (dirty || playing || once) { dirty = false; render(); }
  // 只有在播放、量測或畫面有變時才排下一幀；離開畫面又沒聲音就停
  if (!once && (playing || anim || teaseT || walkT || dirty)) kick();
}
addEventListener('scroll', () => { scrollDirty = true; kick(); }, { passive: true });
new ResizeObserver(() => {
  if (stick.clientWidth === W && Math.abs(stick.clientHeight - extra - H) < 1) return;   // 只是題目把區塊加高
  const stay = asking() && p > .98;
  layout();
  if (stay) window.scrollTo({ top: endY(), behavior: 'instant' });   // 轉向、改尺寸：留在地圖上
  scrollDirty = true; kick();
}).observe(stick);
if (document.fonts) document.fonts.ready.then(() => { layout(); });
layout();
fromUrl();
if (!reduce.matches && scrollY < 40) teaseT = performance.now() + 1100;
kick();
})();

// 頁尾：幕數與資料版本
const [snap] = await loadAll('relay-snapshot.json');
document.getElementById('story-len').textContent = `序幕加 ${stations.length - 1} 站，${scenes.length} 幕`;
document.getElementById('foot').innerHTML = `資料：Relay main <code>${snap.mainCommit.slice(0, 7)}</code>${snap.merged.length ? ` 加上 ${snap.merged.length} 個開著的 PR 末端（共 ${snap.prs.length} 個 PR）合併後` : ' '}掃描，${new Date(snap.generatedAt).toLocaleDateString('zh-TW')}。<a href="about.html#data">資料怎麼來的</a>`;
