// SVG 小工具。圖的顏色一律用 base.css 的類別（來自 tokens），這裡不寫色碼。
export const NS = 'http://www.w3.org/2000/svg';

export function el(tag, attrs = {}, children = []) {
  const node = document.createElementNS(NS, tag);
  set(node, attrs);
  for (const c of [].concat(children)) if (c != null) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}
export function set(node, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) { node.removeAttribute(k === 'className' ? 'class' : k); continue; }
    if (k === 'text') { node.textContent = v; continue; }
    node.setAttribute(k === 'className' ? 'class' : k, typeof v === 'number' ? +v.toFixed(2) : v);
  }
  return node;
}
export const g = (attrs, children) => el('g', attrs, children);
export const text = (x, y, s, attrs = {}) => el('text', { x, y, ...attrs }, [s]);

// 紋理：斜紋＝缺失或補值；點＝預測出來的聲音
export function defs(svg, id = 'ra') {
  const d = el('defs');
  d.append(
    el('pattern', { id: `${id}-hatch`, width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, [
      el('line', { x1: 0, y1: 0, x2: 0, y2: 7, className: 's-ink3', 'stroke-width': 1.6 }),
    ]),
    el('pattern', { id: `${id}-hatch-loss`, width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, [
      el('line', { x1: 0, y1: 0, x2: 0, y2: 7, className: 's-loss', 'stroke-width': 1.6 }),
    ]),
    el('pattern', { id: `${id}-hatch-voice`, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, [
      el('line', { x1: 0, y1: 0, x2: 0, y2: 6, className: 's-voice', 'stroke-width': 1.4 }),
    ]),
    el('marker', { id: `${id}-arrow`, viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, [
      el('path', { d: 'M1,1 L9,5 L1,9', fill: 'none', stroke: 'context-stroke', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    ]),
  );
  svg.append(d);
  return {
    hatch: `url(#${id}-hatch)`, hatchLoss: `url(#${id}-hatch-loss)`, hatchVoice: `url(#${id}-hatch-voice)`, arrow: `url(#${id}-arrow)`,
  };
}

// 波形：envelope 是 [min, max] 陣列（-1..1）。從 i0 到 i1 的部分畫進 (x, y, w, h)。
export function wavePath(env, x, y, w, h, i0 = 0, i1 = env.length, gain = 1) {
  // Use absolute sample positions so a fractional change of time window
  // moves the trace continuously, including when the first/last bin changes.
  if (i1<=i0) return '';
  const top = []; const bot = [];
  const end = Math.max(i0 + 1, i1 - 1);
  for (let i = Math.floor(i0); i <= Math.ceil(end); i++) {
    const [lo, hi] = env[Math.min(env.length - 1, Math.max(0, i))] || [0, 0];
    const px = x + Math.min(1,Math.max(0,(i-i0)/(end-i0))) * w;
    top.push(`${px.toFixed(1)},${(y + h / 2 - Math.max(hi * gain, 0.004) * h / 2).toFixed(1)}`);
    bot.push(`${px.toFixed(1)},${(y + h / 2 - Math.min(lo * gain, -0.004) * h / 2).toFixed(1)}`);
  }
  return `M${top.join('L')}L${bot.reverse().join('L')}Z`;
}

// 折線
export const poly = (pts) => 'M' + pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L');

// 圓角膠囊（封包）
export const capsule = (x, y, w, h) => {
  const r = Math.min(h / 2, w / 2);
  return `M${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w - r},${y + h}H${x + r}A${r},${r} 0 0 1 ${x + r},${y}Z`;
};

// 括號（量距離）：從 x1 到 x2，在 y，開口朝 dir（1 向下，-1 向上）
export const bracket = (x1, x2, y, dir = 1, tick = 6) =>
  `M${x1},${y + tick * dir}V${y}H${x2}V${y + tick * dir}`;
