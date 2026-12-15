import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

import type express from 'express';

import { buildLiveVisualFixture } from '../scripts/build-live-visual-fixture.mjs';

/**
 * Design Lab: every Live state side by side, on the device in hand.
 *
 * Each frame is the production Live page (index.html, its CSS and its
 * presenters) with the runtime replaced by the same deterministic state
 * driver CI screenshots (scripts/build-live-visual-fixture.mjs and
 * test/fixtures/live-visual-bootstrap.js). There is no second copy of the
 * page to drift. A state added to the driver appears here and in CI.
 *
 * A frame never touches the live room. The driver installs its own fixture
 * socket that answers product status; the guard below runs first, so any
 * socket opened before or around the driver fails instead of reaching Relay,
 * and status reads get 404. A frame holds only fixture data, so it follows
 * the page's own key rule.
 */
export type DesignLabOptions = {
  publicDir: string;
  /** The state driver, served to frames as /design-lab/bootstrap.js. */
  bootstrapPath: string;
  relayKey: string | null;
  /**
   * Drafts to compare against the page: each subdirectory is one variant
   * holding only the stylesheets and modules it replaces, at their public
   * paths. It lives outside the repository and is removed once the draft is
   * decided. `_telemetry/<name>.json` holds room telemetry for the replay
   * state: numbers measured from real takes, never their audio.
   */
  variantsDir?: string | null;
};

const VARIANT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VARIANT_FILE = /^[a-z0-9][a-z0-9-]*\.(css|js)$/;

/** Point the page's stylesheets at a variant; a file the variant lacks falls back to the page's own. */
export function withVariantStyles(html: string, variant: string) {
  return html.replace(/(<link\b[^>]*\bhref=")\/([^"]+\.css)"/g, `$1/design-lab/v/${variant}/$2"`);
}

/**
 * Load a variant's own modules in place of the page's, by an import map at the
 * top of <head>, before anything fetches a module. A module the variant
 * imports relatively and does not hold falls back to the page's own.
 */
export function withVariantModules(html: string, variant: string, modules: string[]) {
  if (modules.length === 0) return html;
  const imports = Object.fromEntries(modules.map((file) => [`/${file}`, `/design-lab/v/${variant}/${file}`]));
  const map = `\n    <script type="importmap">${JSON.stringify({ imports })}</script>`;
  return html.replace(/<head\b[^>]*>/, (head) => `${head}${map}`);
}

/** Drop the page's modulepreload links. */
export function withoutModulePreloads(html: string) {
  return html.replace(/\n?[ \t]*<link\b[^>]*\brel="modulepreload"[^>]*>/g, '');
}

/** Keep a stylesheet's @imports inside the same variant. */
export function withVariantImports(css: string, variant: string) {
  return css.replace(/@import\s+url\((['"]?)\/([^'")]+\.css)\1\)/g, `@import url($1/design-lab/v/${variant}/$2$1)`);
}

export const DESIGN_LAB_STATES = [
  { state: 'listener', zh: '聽眾：歌曲播放中', en: 'Listener, song playing' },
  { state: 'sound-held', zh: '聲音被瀏覽器擋住', en: 'Sound held back' },
  { state: 'no-song', zh: '別人在唱、還沒有歌（聽眾）', en: 'Someone singing, no song yet, listener' },
  { state: 'lyrics', zh: '歌詞開著（捲到中間）', en: 'Lyrics open, scrolled' },
  { state: 'lyrics-free', zh: '歌詞開著（Mic 空著）', en: 'Lyrics open, Mic free' },
  { state: 'lyrics-singer', zh: '歌詞開著（自己在唱）', en: 'Lyrics open, singing' },
  { state: 'change-song', zh: '換歌中（Mic 空著）', en: 'Changing the song, Mic free' },
  { state: 'duet-invite', zh: '開放副 Mic', en: 'Second Mic open' },
  { state: 'duet', zh: '雙人合唱中', en: 'Duet in progress' },
  { state: 'empty', zh: '空房間', en: 'Empty room' },
  { state: 'mic-starting', zh: '剛按下拿 Mic（啟動中）', en: 'Just pressed Take Mic, starting' },
  { state: 'singer', zh: '自己在唱', en: 'Singing' },
  { state: 'mic-retry', zh: '自己的 Mic 斷了（重試 Mic）', en: 'Own Mic dropped, Retry Mic' },
  { state: 'replay', zh: '重播真實唱歌（聽眾）', en: 'Replay of real singing, listener' },
  { state: 'replay-singer', zh: '重播真實唱歌（自己唱）', en: 'Replay of real singing, singer' },
  { state: 'recording', zh: '錄音中', en: 'Recording' },
  { state: 'recording-blocked', zh: '無法開始錄音', en: 'Recording blocked' },
  { state: 'takeover', zh: '接手 Mic', en: 'Taking over the Mic' },
  { state: 'reconnecting', zh: '重新連線中', en: 'Reconnecting' },
  { state: 'system-issue', zh: '系統問題', en: 'System issue' },
  { state: 'system-warning', zh: '黃色警示（聽眾）', en: 'System warning, listener' },
  { state: 'system-progress', zh: '系統進行中（聽眾）', en: 'System step in progress, listener' },
  { state: 'people', zh: '人員選單', en: 'People menu' },
  { state: 'more', zh: '更多選單', en: 'More menu' },
  { state: 'system', zh: 'System 面板', en: 'System panel' },
  { state: 'recordings', zh: '錄音庫', en: 'Recordings' },
] as const;

const STATES = new Set<string>(DESIGN_LAB_STATES.map(({ state }) => state));

/** Runs before the driver: no socket reaches the room and no status read returns real data. The driver may layer its own fixture socket and fetch on top. */
export const DESIGN_LAB_PREAMBLE = `
    <script>
      (() => {
        class LabSocket extends EventTarget {
          static CONNECTING = 0;
          static OPEN = 1;
          static CLOSING = 2;
          static CLOSED = 3;
          constructor(url) {
            super();
            this.url = String(url);
            this.readyState = 0;
            this.binaryType = 'blob';
            this.onopen = this.onmessage = this.onerror = this.onclose = null;
            setTimeout(() => {
              if (this.readyState === 3) return;
              this.readyState = 3;
              const error = new Event('error');
              this.onerror?.(error);
              this.dispatchEvent(error);
              const closed = new CloseEvent('close', { code: 1006 });
              this.onclose?.(closed);
              this.dispatchEvent(closed);
            }, 0);
          }
          send() {}
          close() { this.readyState = 3; }
        }
        window.WebSocket = LabSocket;
        // iOS Safari applies :active only under a touchstart listener, so a
        // press shows on a phone as it would in a page that listens.
        document.addEventListener('touchstart', () => {}, { passive: true });
        const realFetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input), location.href);
          if (url.origin === location.origin && /^\\/(statusz|readyz|healthz|api\\/)/.test(url.pathname)) {
            return Promise.resolve(new Response('', { status: 404 }));
          }
          return realFetch(input, init);
        };
      })();
    </script>`;

export function installDesignLab(app: express.Express, options: DesignLabOptions) {
  const keyed = (req: express.Request, res: express.Response) => {
    if (options.relayKey && req.query.key !== options.relayKey) {
      res.sendStatus(401);
      return false;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    return true;
  };
  const localeOf = (req: express.Request) => (req.query.lang === 'en' ? 'en' : 'zh-Hant');
  const variantDir = async (name: unknown) => {
    if (!options.variantsDir || typeof name !== 'string' || !VARIANT_NAME.test(name)) return null;
    const dir = path.join(options.variantsDir, name);
    try { return (await stat(dir)).isDirectory() ? dir : null; } catch { return null; }
  };
  const variants = async () => {
    if (!options.variantsDir) return [];
    try {
      const entries = await readdir(options.variantsDir, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory() && VARIANT_NAME.test(entry.name)).map((entry) => entry.name).sort();
    } catch {
      return [];
    }
  };

  const telemetryNames = async () => {
    if (!options.variantsDir) return [];
    try {
      return (await readdir(path.join(options.variantsDir, '_telemetry')))
        .filter((file) => /^[a-z0-9][a-z0-9-]{0,39}\.json$/.test(file)).map((file) => file.slice(0, -5)).sort();
    } catch {
      return [];
    }
  };

  app.get('/design-lab', async (req, res) => {
    if (!keyed(req, res)) return;
    res.type('html').send(galleryHtml(
      localeOf(req), typeof req.query.key === 'string' ? req.query.key : null, await variants(), await telemetryNames(),
    ));
  });

  app.get('/design-lab/telemetry/:name', async (req, res, next) => {
    if (!keyed(req, res)) return;
    const name = req.params.name;
    if (!options.variantsDir || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) {
      res.sendStatus(404);
      return;
    }
    try {
      res.type('application/json').send(await readFile(path.join(options.variantsDir, '_telemetry', `${name}.json`), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') res.sendStatus(404);
      else next(error);
    }
  });

  app.get('/design-lab/frame', async (req, res, next) => {
    if (!keyed(req, res)) return;
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!STATES.has(state)) {
      res.sendStatus(404);
      return;
    }
    const variant = req.query.variant === undefined ? null : req.query.variant;
    if (variant !== null && !(await variantDir(variant))) {
      res.sendStatus(404);
      return;
    }
    try {
      let index = await readFile(path.join(options.publicDir, 'index.html'), 'utf8');
      let modules: string[] = [];
      if (typeof variant === 'string') {
        const dir = await variantDir(variant);
        modules = dir ? (await readdir(dir)).filter((file) => file.endsWith('.js') && VARIANT_FILE.test(file)).sort() : [];
        index = withVariantStyles(index, variant);
      }
      // The builder drops the page's scripts but not its modulepreloads, which
      // would fetch all of the page's modules for a frame that runs a few: the
      // driver imports only what it paints with. Lab only; the room keeps them.
      const frame = withoutModulePreloads(buildLiveVisualFixture(index, {
        bootstrapSrc: '/design-lab/bootstrap.js',
        locale: localeOf(req),
        preamble: DESIGN_LAB_PREAMBLE,
      }));
      // After the builder, which drops every script the page carried.
      res.type('html').send(typeof variant === 'string' ? withVariantModules(frame, variant, modules) : frame);
    } catch (error) {
      next(error);
    }
  });

  // A variant's stylesheets and modules, or the page's own where the variant
  // has none. Only top-level CSS and JS, and fixture-free: no key needed.
  app.get('/design-lab/v/:variant/*file', async (req, res, next) => {
    const dir = await variantDir(req.params.variant);
    const file = Array.isArray(req.params.file) ? req.params.file.join('/') : String(req.params.file);
    if (!dir || !VARIANT_FILE.test(file)) {
      res.sendStatus(404);
      return;
    }
    try {
      let body: string;
      try {
        body = await readFile(path.join(dir, file), 'utf8');
      } catch {
        body = await readFile(path.join(options.publicDir, file), 'utf8');
      }
      res.setHeader('Cache-Control', 'no-store');
      if (file.endsWith('.js')) res.type('application/javascript').send(body);
      else res.type('text/css').send(withVariantImports(body, req.params.variant as string));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') res.sendStatus(404);
      else next(error);
    }
  });

  app.get('/design-lab/bootstrap.js', (req, res) => {
    if (!keyed(req, res)) return;
    res.type('application/javascript');
    res.sendFile(options.bootstrapPath);
  });
}

function galleryHtml(locale: 'zh-Hant' | 'en', key: string | null, variantNames: string[] = [], telemetry: string[] = []) {
  const zh = locale === 'zh-Hant';
  const query = (extra: Record<string, string>) => {
    const params = new URLSearchParams(extra);
    if (!zh) params.set('lang', 'en');
    if (key) params.set('key', key);
    return params.toString();
  };
  const languageLink = (lang: 'zh-Hant' | 'en', label: string) => {
    const params = new URLSearchParams();
    if (lang === 'en') params.set('lang', 'en');
    if (key) params.set('key', key);
    const href = `/design-lab${params.size ? `?${params}` : ''}`;
    return lang === locale
      ? `<strong>${label}</strong>`
      : `<a href="${escapeHtml(href)}" data-lab-lang="${lang}">${label}</a>`;
  };
  const states = DESIGN_LAB_STATES.map(({ state, zh: zhLabel, en }) => ({ state, label: zh ? zhLabel : en }));
  const options = states.map(({ state, label }) => `<option value="${state}">${escapeHtml(label)}</option>`).join('');
  const links = states.map(({ state, label }) =>
    `<li><a href="${escapeHtml(`/design-lab/frame?${query({ state })}`)}">${escapeHtml(label)}</a> <code>${state}</code></li>`).join('');
  const L = zh
    ? { variant: '版本', live: '正式版', flip: '切換', state: '狀態', prev: '上一個', next: '下一個', width: '寬度', content: '內容', fit: '裝置', desktop: '桌面',
        default: '一般', long: '長名稱', crowd: '很多人', check: '檢查', gray: '灰階', blur: '模糊', all: '全部', open: '單獨開啟',
        intro: '正式 Live 頁面的 DOM 與 CSS，各自注入一個固定狀態（與 CI 截圖同一份）。不連線到房間。原則見 docs/DESIGN.md。' }
    : { variant: 'Version', live: 'Live', flip: 'Flip', state: 'State', prev: 'Previous', next: 'Next', width: 'Width', content: 'Content', fit: 'Device', desktop: 'Desktop',
        default: 'Default', long: 'Long names', crowd: 'Crowd', check: 'Check', gray: 'Grayscale', blur: 'Blur', all: 'All', open: 'Open',
        intro: 'The production Live page, its DOM and CSS, each frame driven into one fixed state (the same driver CI screenshots). Frames never reach the room. Principles: docs/DESIGN.md.' };
  // `<` cannot close the script element from inside JSON.
  const labData = JSON.stringify({ locale, key, states, variants: variantNames, telemetry }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${zh ? 'zh-Hant' : 'en'}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <meta name="robots" content="noindex" />
    <title>Relay Design Lab</title>
    <link rel="stylesheet" href="/style.css" />
    <link rel="stylesheet" href="/design-lab/lab.css" />
  </head>
  <body data-lab-view="one">
    <header class="lab-bar" aria-label="Design Lab">
      <div class="lab-bar-states">
        <button id="lab-prev" type="button" aria-label="${L.prev}">‹</button>
        <select id="lab-state" aria-label="${L.state}">${options}</select>
        <button id="lab-next" type="button" aria-label="${L.next}">›</button>
      </div>
      <div class="lab-bar-tools">
        <label>${L.width}
          <select id="lab-width">
            <option value="fit">${L.fit}</option><option value="360">360</option><option value="390">390</option>
            <option value="430">430</option><option value="1280">${L.desktop} 1280</option>
          </select>
        </label>
        <label>${L.content}
          <select id="lab-content">
            <option value="default">${L.default}</option><option value="long">${L.long}</option><option value="crowd">${L.crowd}</option>
          </select>
        </label>
        ${variantNames.length ? `<label>${L.variant}
          <select id="lab-variant"><option value="">${L.live}</option>${variantNames.map((name) => `<option value="${name}">${name}</option>`).join('')}</select>
        </label>
        <button id="lab-flip" type="button" hidden>${L.flip}</button>` : ''}
        <button type="button" data-lab-toggle="check" aria-pressed="false">${L.check}</button>
        <button type="button" data-lab-toggle="gray" aria-pressed="false">${L.gray}</button>
        <button type="button" data-lab-toggle="blur" aria-pressed="false">${L.blur}</button>
        <button id="lab-view" type="button">${L.all}</button>
        <a id="lab-open" href="${escapeHtml(`/design-lab/frame?${query({ state: states[0].state })}`)}">${L.open}</a>
        <nav class="lab-bar-lang">${languageLink('zh-Hant', '中')}${languageLink('en', 'EN')}</nav>
      </div>
    </header>
    <main class="lab-main">
      <div id="lab-stage" class="lab-stage">
        <noscript><p>${L.intro}</p><ul>${links}</ul></noscript>
      </div>
      <aside id="lab-results" class="lab-results" aria-live="polite" hidden></aside>
    </main>
    <script id="lab-data" type="application/json">${labData}</script>
    <script type="module" src="/design-lab/lab.js"></script>
  </body>
</html>
`;
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
