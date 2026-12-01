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
    return lang === locale ? `<strong>${label}</strong>` : `<a href="${escapeHtml(href)}">${label}</a>`;
  };
  const frames = DESIGN_LAB_STATES.map(({ state, zh: zhLabel, en }) => {
    const src = `/design-lab/frame?${query({ state })}`;
    return `
      <section class="state" id="${state}">
        <h2>${zh ? zhLabel : en} <code>${state}</code> <a href="${escapeHtml(src)}">${zh ? '單獨開啟' : 'Open'}</a></h2>
        <iframe src="${escapeHtml(src)}" title="${zh ? zhLabel : en}" loading="lazy"></iframe>
      </section>`;
  }).join('');
  return `<!doctype html>
<html lang="${zh ? 'zh-Hant' : 'en'}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <meta name="robots" content="noindex" />
    <title>Relay Design Lab</title>
    <link rel="stylesheet" href="/style.css" />
    <style>
      body { margin: 0; background: var(--bg); color: var(--text); }
      .lab { padding: 24px 16px 48px; }
      .lab > header { max-width: 820px; margin-bottom: 28px; }
      .lab h1 { margin: 0 0 6px; font-size: 20px; }
      .lab header p { margin: 0 0 10px; color: var(--muted); font-size: 13px; line-height: 1.55; }
      .lab header nav { display: flex; gap: 14px; font-size: 13px; }
      .lab a { color: var(--muted); }
      .states { display: flex; flex-wrap: wrap; gap: 40px 32px; }
      .state { width: 390px; max-width: 100%; }
      .state h2 { display: flex; align-items: baseline; gap: 10px; margin: 0 0 10px; font-size: 13px; font-weight: 620; }
      .state code { color: var(--dim); font-size: 11px; }
      .state h2 a { margin-left: auto; font-weight: 400; font-size: 12px; }
      .state iframe { display: block; width: 100%; height: 844px; border: 0; border-top: 1px solid var(--line); }
    </style>
  </head>
  <body>
    <main class="lab">
      <header>
        <h1>Design Lab</h1>
        <p>${zh
          ? '正式 Live 頁面的 DOM 與 CSS，各自注入一個固定狀態（與 CI 截圖同一份）。不連線到房間，狀態查詢一律 404。原則見 DESIGN.md。'
          : 'The production Live page, its DOM and CSS, each frame driven into one fixed state (the same driver CI screenshots). Frames never reach the room; status reads return 404. Principles: DESIGN.md.'}</p>
        <nav>${languageLink('zh-Hant', '中文')}${languageLink('en', 'EN')}</nav>
      </header>
      <div class="states">${frames}
      </div>
    </main>
  </body>
</html>
`;
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
