import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';

import express from 'express';
import { installDesignLab } from './design-lab.js';
import { SongLyricsRetryLater, type SongLyrics } from './song-lyrics.js';
import { TakeShapeCache } from './take-shape.js';
import { takeTrackPath } from './take-stems.js';

const TAKE_ARTIFACT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RelayHttpReadiness = {
  ready: boolean;
};

export type RelayHttpServerOptions = {
  publicDir: string;
  /** The page build (relay-build.ts) written into the served index.html, read per request. */
  build: string | (() => string);
  takeDir: string;
  relayKey: string | null;
  remoteStatus: () => unknown;
  observationStatusV1: () => unknown;
  readiness: () => RelayHttpReadiness;
  micOpusTrial?: boolean;
  songLyrics?: { currentVideoId: () => string | null; lookup: (videoId: string) => Promise<SongLyrics | null> };
  /** Where a Mic may open its socket without the tunnel (direct-socket.ts), read per request. */
  directSocketUrl?: () => string | null;
  /** Serve the Design Lab (design-lab.ts) with this state driver; off when absent. */
  designLab?: { bootstrapPath: string; variantsDir?: string | null };
};

/**
 * Owns Relay's physical HTTP surface only. The caller remains authoritative
 * for remote status, observation status and readiness semantics; this adapter
 * evaluates those callbacks lazily for each request.
 */
export function createRelayHttpServer(options: RelayHttpServerOptions): Server {
  const app = express();
  app.disable('x-powered-by');
  const takeShapes = new TakeShapeCache();
  app.get('/mic-codec-config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ opus: options.micOpusTrial === true, bitrate: 128_000 });
  });
  app.get('/mic-opus.wasm', (_req, res) => {
    res.type('application/wasm');
    res.sendFile(path.resolve(options.publicDir, '../node_modules/@evan/opus/wasm/opus.wasm'));
  });

  app.get('/api/song-lyrics', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (options.relayKey && req.query.key !== options.relayKey) {
      res.sendStatus(401);
      return;
    }
    const service = options.songLyrics;
    const videoId = req.query.videoId;
    if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      res.sendStatus(400);
      return;
    }
    if (!service) {
      res.sendStatus(404);
      return;
    }
    if (videoId !== service.currentVideoId()) {
      res.sendStatus(409);
      return;
    }
    try {
      const result = await service.lookup(videoId);
      if (videoId !== service.currentVideoId()) {
        res.sendStatus(409);
        return;
      }
      res.json({ videoId, lyrics: result });
    } catch (error) {
      if (error instanceof SongLyricsRetryLater) res.setHeader('Retry-After', error.retryAfterSeconds);
      res.sendStatus(503);
    }
  });

  const sendTakeWav = (req: express.Request, res: express.Response, filePath: (takeId: string) => string) => {
    if (options.relayKey && req.query.key !== options.relayKey) {
      res.sendStatus(401);
      return;
    }
    const takeId = String(req.params.takeId ?? '');
    if (!TAKE_ARTIFACT_ID_PATTERN.test(takeId)) {
      res.sendStatus(404);
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.type('audio/wav');
    // A Take retention removed (or never finished) is simply not there: 404,
    // not express's default handler and an ENOENT stack in the journal.
    res.sendFile(filePath(takeId), (error) => {
      if (!error) return;
      if (res.headersSent) {
        res.end();
        return;
      }
      res.removeHeader('Content-Type');
      res.sendStatus((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500);
    });
  };
  app.get('/takes/:takeId.wav', (req, res) => {
    sendTakeWav(req, res, (takeId) => path.join(options.takeDir, takeId + '.wav'));
  });
  // Its voice and its music apart, while their stems are kept (take-stems.ts).
  for (const track of ['voice', 'music'] as const) {
    app.get(`/takes/:takeId/${track}.wav`, (req, res) => {
      sendTakeWav(req, res, (takeId) => takeTrackPath(options.takeDir, takeId, track));
    });
  }

  // The recording's shape for the review waveform, read from its WAV.
  app.get('/takes/:takeId/shape', async (req, res) => {
    if (options.relayKey && req.query.key !== options.relayKey) {
      res.sendStatus(401);
      return;
    }
    const takeId = String(req.params.takeId ?? '');
    if (!TAKE_ARTIFACT_ID_PATTERN.test(takeId)) {
      res.sendStatus(404);
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const rmsDb = await takeShapes.get(path.join(options.takeDir, takeId + '.wav'));
      res.json({ rmsDb });
    } catch (error) {
      res.sendStatus((error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 404 : 422);
    }
  });

  // Browser and server policy can share pure modules without making src depend
  // on browser-static public/. The production public directory is always the
  // repository's public/ directory, so the shared layer is its explicit sibling.
  // The page carries the build it was served with, so a page left open across
  // a Relay update can tell it is out of date (#487). Ahead of express.static,
  // which would otherwise serve index.html for `/` unchanged.
  app.get(['/', '/index.html'], async (_req, res, next) => {
    try {
      const html = await readFile(path.join(options.publicDir, 'index.html'), 'utf8');
      res.setHeader('Cache-Control', 'no-cache');
      const build = typeof options.build === 'function' ? options.build() : options.build;
      const directSocketUrl = options.directSocketUrl?.() ?? null;
      const meta = [`<meta name="relay-build" content="${build}" />`];
      if (directSocketUrl) meta.push(`<meta name="relay-direct-socket" content="${escapeAttribute(directSocketUrl)}" />`);
      res.type('html').send(html.replace('<head>', `<head>\n    ${meta.join('\n    ')}`));
    } catch (error) {
      next(error);
    }
  });
  if (options.designLab) {
    installDesignLab(app, {
      publicDir: options.publicDir,
      bootstrapPath: options.designLab.bootstrapPath,
      variantsDir: options.designLab.variantsDir ?? null,
      relayKey: options.relayKey,
    });
  }
  // The page's code is never kept by the browser. Safari reuses a cached
  // script or stylesheet without revalidating it when the page loads it late
  // (a dynamic import(), or one it preloaded), whatever max-age says: an
  // iPhone ran the band's old mic-presence.js beside the new stylesheet. A
  // whole page of code is ~400 kB compressed; each load fetches it fresh.
  const staticOptions = {
    setHeaders: (res: express.Response, filePath: string) => {
      if (/\.(?:m?js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-store');
    },
  };
  app.use('/shared', express.static(path.resolve(options.publicDir, '../shared'), staticOptions));
  app.use(express.static(options.publicDir, staticOptions));
  // Live status must never be served from a cache. Behind Cloudflare a
  // response without Cache-Control can be held at the edge, and the System
  // panel then showed a Mic that had long since connected as absent.
  const noStore: express.RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  app.get('/healthz', noStore, (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/statusz', noStore, (_req, res) => {
    res.json(options.remoteStatus());
  });
  app.get('/api/status/v1', noStore, (_req, res) => {
    res.json(options.observationStatusV1());
  });
  app.get('/readyz', noStore, (_req, res) => {
    const readiness = options.readiness();
    res.status(readiness.ready ? 200 : 503).json(readiness);
  });

  return createServer(app);
}

function escapeAttribute(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
