import { youtubeErrorMeansUnplayable } from '../shared/robot-player-errors.js';

/**
 * What the Robot's browser was doing around a YouTube player failure.
 *
 * The IFrame API reports error 5 and nothing else, for a refused download and
 * a broken decoder alike. This keeps the last two minutes of the browser's own
 * account in memory, so a failure can be read afterwards. It is the bounded,
 * redacted half; `robot-player-recorder-entry.ts` talks to Chromium.
 */

export const HISTORY_MS = 120_000;
/** Kept after the error too: what the recovery did is half the answer. */
export const AFTER_ERROR_MS = 15_000;
const MAX_REQUESTS = 1_500;
const MAX_MEDIA_EVENTS = 1_500;
const MAX_SAMPLES = 400;
const MAX_MEDIA_PLAYERS = 20;
const MAX_TEXT = 400;

/**
 * Stream parameters that describe the media, not the viewer. Everything else
 * in a media URL (signature, address, session, tokens) is dropped.
 */
const KEPT_PARAMETERS = [
  'itag', 'mime', 'range', 'rn', 'rbuf', 'clen', 'dur', 'sq', 'c', 'cver', 'sabr', 'expire',
];

export type RedactedUrl = { host: string; path: string; parameters?: Record<string, string> };

export function redactUrl(raw: string): RedactedUrl {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { host: '(unparsed)', path: '' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { host: url.protocol, path: '' };
  if (!url.hostname.endsWith('.googlevideo.com')) {
    return { host: url.hostname, path: url.pathname.slice(0, 80) };
  }
  // Some media URLs carry their parameters as path segments.
  const parameters: Record<string, string> = {};
  for (const name of KEPT_PARAMETERS) {
    const value = url.searchParams.get(name);
    if (value !== null) parameters[name] = value.slice(0, 80);
  }
  return { host: url.hostname, path: `/${url.pathname.split('/')[1] ?? ''}`, parameters };
}

export function redactText(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  return text
    .replace(/\b(?:https?|blob|wss?|chrome-extension):[^\s"'<>\\]+/g, '(url)')
    .slice(0, MAX_TEXT);
}

type RequestRecord = {
  at: number;
  lastAt: number;
  method: string;
  url: RedactedUrl;
  type?: string;
  status?: number;
  protocol?: string;
  mimeType?: string;
  bytes: number;
  outcome: 'open' | 'finished' | 'failed';
  error?: string;
  blockedReason?: string;
  canceled?: boolean;
};

type MediaEvent = { at: number; player: string; kind: string; detail: string };
type Sample = { at: number } & Record<string, unknown>;
type Params = Record<string, any>;

function push<T>(list: T[], value: T, max: number) {
  list.push(value);
  if (list.length > max) list.splice(0, list.length - max);
}

export class RobotPlayerHistory {
  readonly #requests = new Map<string, RequestRecord>();
  readonly #mediaProperties = new Map<string, Record<string, string>>();
  #mediaEvents: MediaEvent[] = [];
  #samples: Sample[] = [];

  /** One DevTools event. `session` keeps ids from different frames apart. */
  observe(session: string, method: string, params: Params, now: number) {
    const requestKey = `${session}:${params.requestId}`;
    const request = this.#requests.get(requestKey);
    switch (method) {
      case 'Network.requestWillBeSent':
        this.#requests.set(requestKey, {
          at: now,
          lastAt: now,
          method: String(params.request?.method ?? ''),
          url: redactUrl(String(params.request?.url ?? '')),
          type: params.type,
          bytes: 0,
          outcome: 'open',
        });
        this.#trimRequests(now);
        return;
      case 'Network.responseReceived':
        if (!request) return;
        request.lastAt = now;
        request.status = params.response?.status;
        request.protocol = params.response?.protocol;
        request.mimeType = params.response?.mimeType;
        return;
      case 'Network.dataReceived':
        if (!request) return;
        request.lastAt = now;
        request.bytes += Number(params.encodedDataLength) || Number(params.dataLength) || 0;
        return;
      case 'Network.loadingFinished':
        if (!request) return;
        request.lastAt = now;
        request.bytes = Number(params.encodedDataLength) || request.bytes;
        request.outcome = 'finished';
        return;
      case 'Network.loadingFailed':
        if (!request) return;
        request.lastAt = now;
        request.outcome = 'failed';
        request.error = params.errorText;
        request.blockedReason = params.blockedReason;
        request.canceled = params.canceled;
        return;
      case 'Media.playerPropertiesChanged':
        this.#mediaPropertiesChanged(`${session}:${params.playerId}`, params.properties ?? []);
        return;
      case 'Media.playerEventsAdded':
        this.#media(session, params, 'event', params.events, (event) => event.value, now);
        return;
      case 'Media.playerMessagesLogged':
        this.#media(session, params, 'message', params.messages, (entry) => `${entry.level}: ${entry.message}`, now);
        return;
      case 'Media.playerErrorsRaised':
        this.#media(session, params, 'error', params.errors, (error) => error, now);
        return;
    }
  }

  sample(values: Record<string, unknown>, now: number) {
    push(this.#samples, { at: now, ...values }, MAX_SAMPLES);
  }

  snapshot(now: number, historyMs = HISTORY_MS + AFTER_ERROR_MS) {
    this.#trimRequests(now);
    const since = now - historyMs;
    return {
      samples: this.#samples.filter((sample) => sample.at >= since),
      // Pages load many images and scripts; the ones that explain a stopped
      // song are the media, the player's own API, and whatever went wrong.
      requests: [...this.#requests.values()].filter((request) => request.lastAt >= since && (
        request.url.host.endsWith('.googlevideo.com')
        || request.url.path.startsWith('/youtubei/')
        || request.outcome === 'failed'
        || (request.status ?? 0) >= 400
      )),
      mediaEvents: this.#mediaEvents.filter((event) => event.at >= since),
      mediaPlayers: Object.fromEntries(this.#mediaProperties),
    };
  }

  #media(
    session: string,
    params: Params,
    kind: string,
    entries: Params[] | undefined,
    detail: (entry: Params) => unknown,
    now: number,
  ) {
    for (const entry of entries ?? []) {
      push(this.#mediaEvents, {
        at: now, player: `${session}:${params.playerId}`, kind, detail: redactText(detail(entry)),
      }, MAX_MEDIA_EVENTS);
    }
  }

  /** Codec and decoder names arrive once, when a player starts, so they are kept apart from the history. */
  #mediaPropertiesChanged(player: string, properties: Array<{ name: string; value: string }>) {
    const kept = this.#mediaProperties.get(player) ?? {};
    for (const { name, value } of properties) {
      if (/url|title/i.test(name)) continue;
      kept[name] = redactText(value);
    }
    this.#mediaProperties.delete(player);
    this.#mediaProperties.set(player, kept);
    for (const oldest of this.#mediaProperties.keys()) {
      if (this.#mediaProperties.size <= MAX_MEDIA_PLAYERS) break;
      this.#mediaProperties.delete(oldest);
    }
  }

  #trimRequests(now: number) {
    const since = now - HISTORY_MS - AFTER_ERROR_MS;
    for (const [key, request] of this.#requests) {
      if (request.lastAt < since || this.#requests.size > MAX_REQUESTS) this.#requests.delete(key);
    }
  }
}

/**
 * Decides when a failure is worth a file. The page marks each player error with
 * its code and time (`5@1766500000000`), so an error that a retry clears
 * between two looks is still seen, and one that stands is recorded once.
 */
export class PlayerErrorTrigger {
  #lastMark: string | null = null;

  /** The code to record, or null. */
  see(mark: unknown): number | null {
    if (typeof mark !== 'string' || mark === this.#lastMark) return null;
    const match = /^(\d+)@\d+$/.exec(mark);
    if (!match) return null;
    this.#lastMark = mark;
    const code = Number(match[1]);
    return youtubeErrorMeansUnplayable(code) ? null : code;
  }
}
