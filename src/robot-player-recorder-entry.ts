import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

import WebSocket from 'ws';

import { AFTER_ERROR_MS, PlayerErrorTrigger, RobotPlayerHistory } from './robot-player-recorder.js';

/**
 * Watches the Robot's Chromium over its loopback DevTools port and writes one
 * file per player failure. Started by `scripts/robot-source.sh` when
 * RELAY_ROBOT_PLAYER_RECORDER=1. Nothing depends on it: if it stops, the
 * backing route carries on.
 */

const port = Number(process.env.RELAY_ROBOT_DEVTOOLS_PORT);
const profileDirectory = process.env.RELAY_ROBOT_PROFILE_DIR ?? '';
const outputDirectory = process.env.RELAY_ROBOT_PLAYER_RECORDER_DIR
  || path.join(os.homedir(), '.local', 'state', 'relay', 'robot-player-errors');
const SAMPLE_INTERVAL_MS = 1_000;
const COMMAND_TIMEOUT_MS = 5_000;
const RECONNECT_MS = 2_000;
const MAX_FILES = 50;
const FILE_PATTERN = /^player-error-.*\.json$/;

// `Runtime.enable` is left off on purpose: pages can notice it, and
// `Runtime.evaluate` does not need it. These only read.
const READ_PAGE = `(() => {
  const text = (id) => document.getElementById(id)?.textContent ?? null;
  return {
    errorMark: document.documentElement.dataset.playerError ?? null,
    source: text('source-state'), mirror: text('mirror-state'), timeline: text('mirror-timeline'),
  };
})()`;
const READ_VIDEO = `(() => {
  const video = document.querySelector('video');
  if (!video) return { video: null, webdriver: navigator.webdriver };
  const ranges = [];
  for (let i = 0; i < video.buffered.length; i += 1) ranges.push([video.buffered.start(i), video.buffered.end(i)]);
  const quality = video.getVideoPlaybackQuality();
  return {
    webdriver: navigator.webdriver,
    video: {
      time: video.currentTime, rate: video.playbackRate, paused: video.paused, ended: video.ended,
      seeking: video.seeking, readyState: video.readyState, networkState: video.networkState,
      buffered: ranges, frames: quality.totalVideoFrames, dropped: quality.droppedVideoFrames,
      error: video.error && { code: video.error.code, message: video.error.message },
    },
  };
})()`;

type Params = Record<string, any>;

const history = new RobotPlayerHistory();
const trigger = new PlayerErrorTrigger();
const log = (message: string) => console.error(`[robot-player-recorder] ${message}`);
const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function installedExtensions() {
  const root = path.join(profileDirectory, 'Default', 'Extensions');
  const found: Record<string, string[]> = {};
  try {
    for (const id of await readdir(root)) found[id] = await readdir(path.join(root, id));
  } catch {
    // A profile without extensions has no such directory.
  }
  return found;
}

async function record(code: number, errorSeenAt: number) {
  await delay(AFTER_ERROR_MS);
  const now = Date.now();
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  const name = `player-error-${new Date(errorSeenAt).toISOString().replace(/[:.]/g, '-')}.json`;
  const file = path.join(outputDirectory, name);
  await writeFile(`${file}.tmp`, JSON.stringify({
    version: 1, code, errorSeenAt, writtenAt: now, extensions: await installedExtensions(), ...history.snapshot(now),
  }), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
  const files = (await readdir(outputDirectory)).filter((entry) => FILE_PATTERN.test(entry)).sort();
  for (const old of files.slice(0, -MAX_FILES)) await rm(path.join(outputDirectory, old));
  log(`wrote ${name} for player error ${code}`);
}

async function browserSocketUrl(): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS) });
  const { webSocketDebuggerUrl } = await response.json() as { webSocketDebuggerUrl: string };
  return webSocketDebuggerUrl;
}

/** Follows one browser until its socket closes. */
async function follow(url: string) {
  const socket = new WebSocket(url, { perMessageDeflate: false });
  const pending = new Map<number, (result: Params | null) => void>();
  /** Session id to the frame it belongs to; workers are listened to but not read. */
  const frames = new Map<string, 'page' | 'player'>();
  let nextId = 1;

  const send = (method: string, params: Params = {}, sessionId?: string) => new Promise<Params | null>((resolve) => {
    const id = nextId++;
    const timer = setTimeout(() => settle(null), COMMAND_TIMEOUT_MS);
    const settle = (result: Params | null) => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(result);
    };
    pending.set(id, settle);
    socket.send(JSON.stringify({ id, method, params, sessionId }), (error) => { if (error) settle(null); });
  });
  const attachChildren = (sessionId?: string) => send('Target.setAutoAttach', {
    autoAttach: true, waitForDebuggerOnStart: false, flatten: true,
  }, sessionId);
  const read = async (sessionId: string, expression: string) => {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
    return reply?.result?.value as Params | undefined;
  };

  const attached = (sessionId: string, type: string, targetUrl: string) => {
    // The browser also reports its extensions' own pages; they are not the player.
    if (targetUrl.startsWith('chrome')) return;
    if (type === 'page') frames.set(sessionId, 'page');
    if (type === 'iframe') frames.set(sessionId, 'player');
    void attachChildren(sessionId);
    // Sizes are all that is wanted, so the browser is told to keep no bodies.
    void send('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }, sessionId);
    if (type === 'page' || type === 'iframe') void send('Media.enable', {}, sessionId);
  };

  socket.on('message', (raw) => {
    const message = JSON.parse(String(raw)) as { id?: number; result?: Params; method?: string; params?: Params; sessionId?: string };
    if (message.id !== undefined) {
      pending.get(message.id)?.(message.result ?? null);
      return;
    }
    const params = message.params ?? {};
    if (message.method === 'Target.attachedToTarget') {
      attached(params.sessionId, params.targetInfo.type, params.targetInfo.url);
    } else if (message.method === 'Target.detachedFromTarget') {
      frames.delete(params.sessionId);
    } else if (message.method && message.sessionId) {
      history.observe(message.sessionId, message.method, params, Date.now());
    }
  });

  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  socket.on('error', (error) => log(`DevTools socket: ${error.message}`));
  const closed = new Promise<void>((resolve) => { socket.once('close', () => resolve()); });
  await attachChildren();
  log('watching the Robot player');

  let sampling = false;
  const timer = setInterval(async () => {
    if (sampling) return;
    sampling = true;
    try {
      const reads = await Promise.all([...frames].map(async ([session, frame]) => (
        { frame, session, ...await read(session, frame === 'page' ? READ_PAGE : READ_VIDEO) } as Params
      )));
      const now = Date.now();
      for (const values of reads) {
        history.sample(values, now);
        const code = trigger.see(values.errorMark);
        if (code !== null) {
          log(`player error ${code}; recording`);
          record(code, now).catch((error) => log(`could not write the record: ${error.message}`));
        }
      }
    } finally {
      sampling = false;
    }
  }, SAMPLE_INTERVAL_MS);
  await closed;
  clearInterval(timer);
  for (const settle of [...pending.values()]) settle(null);
}

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  log('RELAY_ROBOT_DEVTOOLS_PORT must be a port number');
  process.exit(1);
}

for (;;) {
  try {
    await follow(await browserSocketUrl());
    log('the browser went away; waiting for it');
  } catch {
    // Chromium takes a few seconds to open the port at boot.
  }
  await delay(RECONNECT_MS);
}
