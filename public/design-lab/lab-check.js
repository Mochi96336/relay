/**
 * Design Lab check mode: reads a rendered frame and marks where it departs
 * from docs/DESIGN.md. It only reads the page and draws an overlay on top; it never
 * changes the page. A finding is a place to look, not a verdict: whether the
 * page should change is a design decision.
 */

export const RULES = [
  { id: 'touch', ref: '§10', color: '#ff6b6b' },
  { id: 'capsule', ref: '§3', color: '#c59bff' },
  { id: 'box', ref: '§2', color: '#f2b84b' },
  { id: 'accent', ref: '§4', color: '#4fd6e8' },
  { id: 'overflow', ref: '§10', color: '#ff9f43' },
  { id: 'contrast', ref: 'WCAG', color: '#8fb4ff' },
  { id: 'truncated', ref: 'info', color: '#a0a4ab' },
];

const OVERLAY_ID = 'design-lab-overlay';
const INTERACTIVE = 'button, a[href], summary, input:not([type="hidden"]), select, textarea, [role="button"]';
const MEDIA = new Set(['IMG', 'SVG', 'CANVAS', 'VIDEO', 'IFRAME', 'PICTURE', 'PATH']);
const TOUCH_MIN = 44;

/** `rgb(…)`/`rgba(…)` as computed by the browser, or null for anything else. */
export function parseColor(value) {
  const match = /^rgba?\(([^)]+)\)$/.exec(String(value).trim());
  if (!match) {
    const hex = /^#([0-9a-f]{6})$/i.exec(String(value).trim());
    if (!hex) return null;
    const n = Number.parseInt(hex[1], 16);
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.some(Number.isNaN)) return null;
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
}

function luminance({ r, g, b }) {
  const channel = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `top` drawn over `bottom` with `top`'s alpha (times `opacity`). */
export function composite(top, bottom, opacity = 1) {
  const a = top.a * opacity;
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  };
}

/**
 * A shaped control rounded all the way: a pill, or a circle holding words.
 * Round is for avatars and slider thumbs, which carry no text.
 */
export function isCapsule({ width, height, radius, shaped, text }) {
  return shaped && radius >= Math.min(width, height) / 2 - 1 && (width > height * 1.25 || text);
}

/** WCAG AA: large text is 24 px, or 18.66 px when bold. */
export function contrastMinimum(fontSizePx, fontWeight) {
  return fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700) ? 3 : 4.5;
}

function sameColor(a, b) {
  return a && b && a.a > 0.05 && Math.abs(a.r - b.r) < 1 && Math.abs(a.g - b.g) < 1 && Math.abs(a.b - b.b) < 1;
}

function describe(el) {
  const label = el.getAttribute('aria-label') || el.getAttribute('title')
    || (el.textContent || '').replace(/\s+/g, ' ').trim()
    || (el.id ? `#${el.id}` : '')
    || `${el.tagName.toLowerCase()}${el.classList.length ? `.${el.classList[0]}` : ''}`;
  return label.length > 28 ? `${label.slice(0, 27)}…` : label;
}

function ownText(el) {
  for (const node of el.childNodes) {
    if (node.nodeType === 3 && node.textContent.trim()) return true;
  }
  return false;
}

/** Inspect a frame's document; returns findings with their elements. */
export function inspect(win) {
  const doc = win.document;
  const styles = new Map();
  const style = (el) => {
    let cs = styles.get(el);
    if (!cs) { cs = win.getComputedStyle(el); styles.set(el, cs); }
    return cs;
  };
  const opacities = new Map();
  const opacity = (el) => {
    if (!el || el === doc.documentElement) return 1;
    if (opacities.has(el)) return opacities.get(el);
    const value = Number(style(el).opacity) * opacity(el.parentElement);
    opacities.set(el, value);
    return value;
  };
  // A closed <details> keeps its content laid out (content-visibility), so
  // the box alone does not say whether anything is on screen.
  const visible = (el, rect) => rect.width > 2 && rect.height > 2
    && (el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true)
    && !(el.closest('details:not([open])') && !el.closest('summary'))
    && style(el).visibility !== 'hidden' && opacity(el) > 0.05;
  // Sheets and popovers: fixed, raised, or hung from an open <details>.
  const floating = (el) => {
    for (let node = el; node && node !== doc.body; node = node.parentElement) {
      const cs = style(node);
      if (cs.position === 'fixed' || (cs.position === 'absolute' && (cs.zIndex !== 'auto' || node.closest('details[open]')))) return true;
    }
    return false;
  };
  const root = doc.documentElement;
  const accent = parseColor(win.getComputedStyle(root).getPropertyValue('--accent'));
  const pageBg = parseColor(style(doc.body).backgroundColor)?.a > 0.5
    ? parseColor(style(doc.body).backgroundColor)
    : parseColor(win.getComputedStyle(root).getPropertyValue('--bg')) ?? { r: 0, g: 0, b: 0, a: 1 };
  const backdrop = (el) => {
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      const cs = style(node);
      if (cs.backgroundImage !== 'none') return null; // over an image or gradient: unknown
      const bg = parseColor(cs.backgroundColor);
      if (bg && bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 1) break;
      }
    }
    return layers.reverse().reduce((under, layer) => composite(layer, under), pageBg);
  };

  const findings = [];
  const add = (rule, el, detail) => findings.push({ rule, el, label: describe(el), detail });
  const overlay = doc.getElementById(OVERLAY_ID);
  const boxed = new Set();
  const overflowed = new Set();

  for (const el of doc.body.querySelectorAll('*')) {
    if (overlay && overlay.contains(el)) continue;
    const rect = el.getBoundingClientRect();
    if (!visible(el, rect)) continue;
    const cs = style(el);
    const interactive = el.matches(INTERACTIVE);
    const radius = Number.parseFloat(cs.borderTopLeftRadius) || 0;
    const bg = parseColor(cs.backgroundColor);
    const filled = bg && bg.a > 0.05 && !sameColor(bg, pageBg);
    const sides = ['Top', 'Right', 'Bottom', 'Left'].filter((side) => Number.parseFloat(cs[`border${side}Width`]) > 0
      && cs[`border${side}Style`] !== 'none' && (parseColor(cs[`border${side}Color`])?.a ?? 0) > 0.05);

    // §10: what a finger presses is at least 44 px both ways. A control
    // inside a label is pressed through the label.
    if (interactive && el.type !== 'range') {
      const target = el.closest('label') ?? el;
      const box = target.getBoundingClientRect();
      if (box.width < TOUCH_MIN - 0.5 || box.height < TOUCH_MIN - 0.5) {
        add('touch', el, `${Math.round(box.width)}×${Math.round(box.height)}`);
      }
    }

    // §3: commit actions are physical buttons with a control corner; text
    // actions have no shape at all. A filled or outlined pill is neither.
    if (interactive && isCapsule({
      width: rect.width, height: rect.height, radius, shaped: Boolean(filled || sides.length),
      text: Boolean((el.textContent || '').trim()) && !el.querySelector('img, svg'),
    })) {
      add('capsule', el, `r ${Math.round(radius)} / h ${Math.round(rect.height)}`);
    }

    // §2: the song card is the only boxed surface; for the Mic holder the
    // card is the player. Sheets and popovers float above the page and are
    // exempt; so are controls and media.
    if (!interactive && !MEDIA.has(el.tagName.toUpperCase()) && !el.matches('#song-observer, .youtube-player-shell')
      && !el.closest('label') && rect.width >= 40 && rect.height >= 24
      && ((filled && (radius > 0 || sides.length > 0)) || (sides.length === 4 && radius > 0))
      && ![...boxed].some((outer) => outer.contains(el)) && !floating(el)) {
      boxed.add(el);
      add('box', el, [filled ? 'fill' : '', sides.length ? `border ${sides.length}` : '', radius ? `r ${Math.round(radius)}` : ''].filter(Boolean).join(' · '));
    }

    // §4: list every place the accent is painted, so two at once stand out.
    if (accent && (sameColor(parseColor(cs.backgroundColor), accent)
      || (ownText(el) && sameColor(parseColor(cs.color), accent))
      || sides.some((side) => sameColor(parseColor(cs[`border${side}Color`]), accent)))) {
      add('accent', el, '');
    }

    // Content cut off at the edge of the screen, outside any scroller.
    if ((rect.right > win.innerWidth + 1 || rect.left < -1)
      && ![...overflowed].some((outer) => outer.contains(el))) {
      let clipped = false;
      for (let node = el.parentElement; node && node !== doc.body; node = node.parentElement) {
        if (style(node).overflowX !== 'visible') { clipped = true; break; }
      }
      if (!clipped) {
        overflowed.add(el);
        add('overflow', el, `${Math.round(rect.left)}…${Math.round(rect.right)} / ${win.innerWidth}`);
      }
    }

    if (ownText(el)) {
      // Text against what is actually behind it. Disabled controls are exempt.
      const fg = parseColor(cs.color);
      const under = backdrop(el);
      if (fg && under && !el.closest(':disabled, [aria-disabled="true"]')) {
        const ratio = contrastRatio(composite(fg, under, opacity(el)), under);
        const minimum = contrastMinimum(Number.parseFloat(cs.fontSize), Number(cs.fontWeight));
        if (ratio < minimum) add('contrast', el, `${ratio.toFixed(1)} < ${minimum}`);
      }
      // Names and titles that do not fit.
      if (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) add('truncated', el, '…');
      else if (Number(cs.webkitLineClamp) > 0 && el.scrollHeight > el.clientHeight + 1) add('truncated', el, `${cs.webkitLineClamp} lines`);
    }
  }
  return findings;
}

/** Draw findings over the frame. Coordinates are the page's, so the overlay scrolls with it. */
export function draw(win, findings, shown) {
  const doc = win.document;
  let overlay = doc.getElementById(OVERLAY_ID);
  if (!overlay) {
    overlay = doc.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647;';
    doc.body.append(overlay);
  }
  overlay.replaceChildren();
  const colors = new Map(RULES.map((rule) => [rule.id, rule]));
  for (const finding of findings) {
    if (!shown.has(finding.rule)) continue;
    const rect = finding.el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const rule = colors.get(finding.rule);
    const mark = doc.createElement('div');
    const solid = finding.rule === 'touch' || finding.rule === 'capsule' || finding.rule === 'box' || finding.rule === 'overflow';
    mark.style.cssText = `position:absolute;left:${rect.left + win.scrollX}px;top:${rect.top + win.scrollY}px;`
      + `width:${rect.width}px;height:${rect.height}px;box-sizing:border-box;`
      + `outline:2px ${solid ? 'solid' : 'dashed'} ${rule.color};outline-offset:-1px;`
      + (finding.active ? `background:${rule.color}33;` : '');
    if (solid || finding.active) {
      const tag = doc.createElement('span');
      tag.textContent = finding.detail ? `${rule.ref} ${finding.detail}` : rule.ref;
      tag.style.cssText = `position:absolute;left:-1px;bottom:100%;padding:1px 4px;background:${rule.color};`
        + 'color:#0d0e10;font:600 10px/1.3 system-ui,sans-serif;white-space:nowrap;';
      mark.append(tag);
    }
    overlay.append(mark);
  }
}

export function clear(win) {
  win.document.getElementById(OVERLAY_ID)?.remove();
}
