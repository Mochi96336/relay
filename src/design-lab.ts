import { readFile } from 'node:fs/promises';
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
};

export const DESIGN_LAB_STATES = [
  { state: 'listener', zh: '聽眾：歌曲播放中', en: 'Listener, song playing' },
  { state: 'sound-held', zh: '聲音被瀏覽器擋住', en: 'Sound held back' },
  { state: 'lyrics', zh: '歌詞開著（捲到中間）', en: 'Lyrics open, scrolled' },
  { state: 'change-song', zh: '換歌中（Mic 空著）', en: 'Changing the song, Mic free' },
  { state: 'duet-invite', zh: '開放副 Mic', en: 'Second Mic open' },
  { state: 'duet', zh: '雙人合唱中', en: 'Duet in progress' },
  { state: 'empty', zh: '空房間', en: 'Empty room' },
  { state: 'singer', zh: '自己在唱', en: 'Singing' },
  { state: 'recording', zh: '錄音中', en: 'Recording' },
  { state: 'recording-blocked', zh: '無法開始錄音', en: 'Recording blocked' },
  { state: 'takeover', zh: '接手 Mic', en: 'Taking over the Mic' },
  { state: 'reconnecting', zh: '重新連線中', en: 'Reconnecting' },
  { state: 'system-issue', zh: '系統問題', en: 'System issue' },
  { state: 'people', zh: '人員選單', en: 'People menu' },
  { state: 'more', zh: '更多選單', en: 'More menu' },
  { state: 'system', zh: 'System 面板', en: 'System panel' },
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

  app.get('/design-lab', (req, res) => {
    if (!keyed(req, res)) return;
    res.type('html').send(galleryHtml(localeOf(req), typeof req.query.key === 'string' ? req.query.key : null));
  });

  app.get('/design-lab/frame', async (req, res, next) => {
    if (!keyed(req, res)) return;
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!STATES.has(state)) {
      res.sendStatus(404);
      return;
    }
    try {
      const index = await readFile(path.join(options.publicDir, 'index.html'), 'utf8');
      res.type('html').send(buildLiveVisualFixture(index, {
        bootstrapSrc: '/design-lab/bootstrap.js',
        locale: localeOf(req),
        preamble: DESIGN_LAB_PREAMBLE,
      }));
    } catch (error) {
      next(error);
    }
  });

  app.get('/design-lab/bootstrap.js', (req, res) => {
    if (!keyed(req, res)) return;
    res.type('application/javascript');
    res.sendFile(options.bootstrapPath);
  });
}

function galleryHtml(locale: 'zh-Hant' | 'en', key: string | null) {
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
    ? { state: '狀態', prev: '上一個', next: '下一個', width: '寬度', content: '內容', fit: '裝置', desktop: '桌面',
        default: '一般', long: '長名稱', crowd: '很多人', check: '檢查', gray: '灰階', blur: '模糊', all: '全部', open: '單獨開啟',
        intro: '正式 Live 頁面的 DOM 與 CSS，各自注入一個固定狀態（與 CI 截圖同一份）。不連線到房間。原則見 DESIGN.md。' }
    : { state: 'State', prev: 'Previous', next: 'Next', width: 'Width', content: 'Content', fit: 'Device', desktop: 'Desktop',
        default: 'Default', long: 'Long names', crowd: 'Crowd', check: 'Check', gray: 'Grayscale', blur: 'Blur', all: 'All', open: 'Open',
        intro: 'The production Live page, its DOM and CSS, each frame driven into one fixed state (the same driver CI screenshots). Frames never reach the room. Principles: DESIGN.md.' };
  // `<` cannot close the script element from inside JSON.
  const labData = JSON.stringify({ locale, key, states }).replace(/</g, '\\u003c');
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
