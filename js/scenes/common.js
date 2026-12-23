// 各站共用的圖形物件。顏色一律用 base.css 的類別。
import { el, g, set, text, wavePath } from '../lib/svg.js';

export const BEAT = 0.625;          // 96 BPM（replay.mjs 的合成歌）
export const HERO_BEAT = 4;         // 跟著走的「這一拍」：第 5 拍，2.5–3.125 s
export const HERO_T = HERO_BEAT * BEAT;
export const ENV_RATE = 120;        // replay.visual 的 envelope：每秒 120 格

// 標籤：可加暗邊（壓在線上時仍可讀）
export function label(parent, x, y, s, { size = 14, cls = 'lbl', anchor = 'start', halo = false, weight, mono = false } = {}) {
  const t = text(x, y, s, { 'font-size': size, class: `${cls}${halo ? ' halo' : ''}${mono ? ' mono' : ''}`, 'text-anchor': anchor, 'font-weight': weight });
  parent.append(t);
  return t;
}
export function setLabel(t, x, y, s, extra = {}) {
  set(t, { x, y, ...extra });
  if (s !== undefined && t.textContent !== String(s)) t.textContent = s;
  return t;
}

// 一條波形：env 是每秒 ENV_RATE 格的 [min,max]；畫時間 t0–t1 到 (x, y, w, h)
export class Strip {
  constructor(parent, env, { cls = 'f-voice', rate = ENV_RATE, outline = false } = {}) {
    this.env = env; this.rate = rate;
    this.path = el('path', { class: outline ? cls.replace('f-', 's-') : cls, fill: outline ? 'none' : null, 'stroke-width': outline ? 1.2 : null });
    this.path.signal = {
      source: env,
      project: (values, previous, u) => {
        const gain = values[6];
        // 在波形取樣時插入投影，不拉伸點陣圖。限幅前後用同一段音源。
        const ceiling=previous.ceiling == null ? 10 : previous.ceiling + (1.4-previous.ceiling)*u;
        const data=ceiling>=1.4 ? env : env.map(([lo,hi])=>[Math.max(-ceiling/gain,lo),Math.min(ceiling/gain,hi)]);
        this.render(data, ...values);
      }
    };
    parent.append(this.path);
  }
  draw(t0, t1, x, y, w, h, gain = 1) {
    this.path.signal.view=[t0,t1,x,y,w,h,gain];
    this.render(this.env, ...this.path.signal.view);
  }
  render(data, t0, t1, x, y, w, h, gain) {
    const i0 = Math.max(0, t0 * this.rate); const i1 = Math.min(data.length, t1 * this.rate);
    if (i1 <= i0) { this.path.setAttribute('d', ''); return; }
    // 實際可畫的範圍（t0 可能小於 0）
    const xa = x + ((i0 / this.rate - t0) / (t1 - t0)) * w;
    const xb = x + ((i1 / this.rate - t0) / (t1 - t0)) * w;
    this.path.setAttribute('d', wavePath(data, xa, y, xb - xa, h, i0, i1, gain));
  }
  set opacity(o) { this.path.style.opacity = o; }
}

// 拍子格線：在 t0–t1 之間，每拍一條細線；hero 那一拍加粗
export class Beats {
  constructor(parent, { cls = 's-line' } = {}) { this.g = g({}); this.cls = cls; parent.append(this.g); this.lines = []; }
  draw(t0, t1, x, y, w, h, { offset = 0, hero = true, opacity = 1 } = {}) {
    const first = Math.ceil((t0 - offset) / BEAT); const last = Math.floor((t1 - offset) / BEAT);
    let k = 0;
    for (let b = first; b <= last; b++, k++) {
      let ln = this.lines[k];
      if (!ln) { ln = el('line', { 'stroke-width': 1 }); this.g.append(ln); this.lines[k] = ln; }
      const px = x + ((b * BEAT + offset - t0) / (t1 - t0)) * w;
      set(ln, { x1: px, x2: px, y1: y, y2: y + h, class: b === HERO_BEAT && hero ? 's-ink3' : this.cls, 'stroke-dasharray': b === HERO_BEAT && hero ? null : '2 4' });
      ln.style.display = '';
    }
    for (; k < this.lines.length; k++) this.lines[k].style.display = 'none';
    this.g.style.opacity = opacity;
  }
}

// 「這一拍」的外框：同一個物件跨幕保留
export class HeroBox {
  constructor(parent, cls = 's-ink') {
    this.rect = el('rect', { class: cls, fill: 'none', 'stroke-width': 1.6, rx: 4 });
    this.tag = text(0, 0, '這一拍', { class: 'lbl-strong', 'font-size': 13 });
    parent.append(this.rect, this.tag);
  }
  place(x, y, w, h, { size = 13, show = 1, tag = '這一拍', below = false } = {}) {
    set(this.rect, { x, y, width: Math.max(0, w), height: h });
    set(this.tag, { x: x + 2, y: below ? y + h + size + 4 : y - 7, 'font-size': size });
    this.tag.textContent = tag;
    this.rect.style.opacity = show; this.tag.style.opacity = show;
  }
}

// 裝置圖示：只用線，不做插畫
export function phoneGlyph(parent, cx, cy, s = 1, cls = 's-ink2') {
  const gp = g({ class: 'glyph' });
  gp.append(
    el('rect', { x: cx - 15 * s, y: cy - 26 * s, width: 30 * s, height: 52 * s, rx: 6 * s, class: cls, fill: 'none', 'stroke-width': 1.6 }),
    el('line', { x1: cx - 5 * s, x2: cx + 5 * s, y1: cy + 20 * s, y2: cy + 20 * s, class: cls, 'stroke-width': 1.6, 'stroke-linecap': 'round' }),
  );
  parent.append(gp);
  return gp;
}
export function robotGlyph(parent, cx, cy, s = 1, cls = 's-ink2') {
  const gp = g({ class: 'glyph' });
  gp.append(
    el('rect', { x: cx - 26 * s, y: cy - 18 * s, width: 52 * s, height: 32 * s, rx: 3 * s, class: cls, fill: 'none', 'stroke-width': 1.6 }),
    el('line', { x1: cx - 12 * s, x2: cx + 12 * s, y1: cy + 22 * s, y2: cy + 22 * s, class: cls, 'stroke-width': 1.6 }),
    el('line', { x1: cx, x2: cx, y1: cy + 14 * s, y2: cy + 22 * s, class: cls, 'stroke-width': 1.6 }),
  );
  parent.append(gp);
  return gp;
}
export function hostGlyph(parent, cx, cy, s = 1, cls = 's-ink2') {
  const gp = g({ class: 'glyph' });
  for (let k = 0; k < 3; k++) gp.append(el('rect', { x: cx - 24 * s, y: cy - 22 * s + k * 15 * s, width: 48 * s, height: 12 * s, rx: 2 * s, class: cls, fill: 'none', 'stroke-width': 1.5 }));
  parent.append(gp);
  return gp;
}
export function moveGlyph(gp, dx, dy, sc = 1, opacity = 1) {
  gp.setAttribute('transform', `translate(${dx} ${dy}) scale(${sc})`);
  gp.style.opacity = opacity;
}

// 數字格式
export const n0 = (x) => Math.round(x).toLocaleString('en-US');
export const ms = (x, d = 0) => `${(+x).toFixed(d)} ms`;

// 每幕只描述「這一刻要看到什麼」：用 key 取元素，第一次用到才建立。
// 每次 update 先 begin()（全部藏起來），再逐一 put；沒被 put 的就不顯示。
// 兩層：圖形在下、文字在上（文字永遠不被線壓住）。
export class Scene {
  constructor(parent) {
    this.shapes = g({}); this.texts = g({}); parent.append(this.shapes, this.texts);
    this.m = new Map(); this.used = new Set();
  }
  begin(scene) {
    for (const node of this.used) node.style.display = 'none';
    this.used.clear();
    this.scene = scene;
  }
  el(key, tag, attrs, o = 1) {
    // 同名標記跨幕可能是不同元素，例如 r2 的 front 是直線，r5 是曲線。
    const id = `${this.scene}:${tag}:${key}`;
    let e = this.m.get(id);
    if (!e) { e = el(tag, {}); (tag === 'text' ? this.texts : this.shapes).append(e); this.m.set(id, e); }
    set(e, attrs); e.style.display = ''; e.style.opacity = o; this.used.add(e);
    return e;
  }
  path(key, d, cls, o = 1, extra = {}) { return this.el(key, 'path', { d, class: cls, fill: cls.includes('f-') ? null : 'none', ...extra }, o); }
  rect(key, x, y, w, h, cls, o = 1, extra = {}) { return this.el(key, 'rect', { x, y, width: Math.max(0, w), height: Math.max(0, h), class: cls, ...extra }, o); }
  line(key, x1, y1, x2, y2, cls, o = 1, extra = {}) { return this.el(key, 'line', { x1, y1, x2, y2, class: cls, ...extra }, o); }
  circle(key, cx, cy, r, cls, o = 1, extra = {}) { return this.el(key, 'circle', { cx, cy, r, class: cls, ...extra }, o); }
  text(key, x, y, s, { size = 13, cls = 'lbl', anchor = 'start', halo = false, mono = false, weight } = {}, o = 1) {
    const e = this.el(key, 'text', { x, y, 'font-size': size, class: `${cls}${halo ? ' halo' : ''}${mono ? ' mono' : ''}`, 'text-anchor': anchor, 'font-weight': weight }, o);
    if (e.textContent !== String(s)) e.textContent = s;
    return e;
  }
}
