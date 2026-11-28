import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

/**
 * A YouTube video's loudness, as YouTube itself measured it, before it plays.
 *
 * The watch page carries `trackAbsoluteLoudnessLkfs` (the video's BS.1770
 * loudness) beside `loudnessTargetLkfs` (-14). The player turns a louder
 * video down to the target and leaves a quieter one as it is, so what the
 * Robot plays is min(absolute, target). Measured on 2026-11-29 against the
 * mono song the Relay captures, that prediction plus a fixed offset was
 * within 1.1 dB on three songs from -19.1 to -9.5 LKFS.
 *
 * Not an official API: a page that no longer carries the field reads as null
 * and the balance simply starts without a prediction. Results are cached per
 * video in memory and on disk, misses included, so a song is fetched once.
 */

export const YOUTUBE_LOUDNESS_TARGET_LKFS = -14;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const FETCH_TIMEOUT_MS = 8_000;
/** A miss is retried after this long: a page can fail transiently. */
const MISS_RETRY_MS = 24 * 60 * 60 * 1000;
/**
 * The cache is rewritten whole, synchronously, on the mixer's thread, once per
 * newly seen video. Capped so that write stays small; the oldest go first.
 */
export const YOUTUBE_LOUDNESS_MAX_ENTRIES = 2_000;
const SLOW_WRITE_MS = 5;

type CacheEntry = { lkfs: number | null; fetchedAtMs: number };

export type YoutubeLoudnessOptions = {
  cacheFile: string | null;
  fetch?: typeof fetch;
  nowMs?: () => number;
  log?: (event: Record<string, unknown>) => void;
};

/** What the Robot actually plays: YouTube turns a louder video down to its target, never a quieter one up. */
export function playedLoudnessLkfs(absoluteLkfs: number) {
  return Math.min(absoluteLkfs, YOUTUBE_LOUDNESS_TARGET_LKFS);
}

export function parseYoutubeLoudness(html: string) {
  const match = /"trackAbsoluteLoudnessLkfs":(-?\d+(?:\.\d+)?)/.exec(html);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value < 0 && value > -70 ? value : null;
}

export class YoutubeLoudness {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly pending = new Map<string, Promise<number | null>>();

  constructor(private readonly options: YoutubeLoudnessOptions) {
    if (!options.cacheFile) return;
    try {
      const stored = JSON.parse(readFileSync(options.cacheFile, 'utf8')) as Record<string, CacheEntry>;
      for (const [videoId, entry] of Object.entries(stored)) {
        if (VIDEO_ID.test(videoId) && entry && typeof entry.fetchedAtMs === 'number') this.cache.set(videoId, entry);
      }
    } catch {}
  }

  private now() {
    return (this.options.nowMs ?? Date.now)();
  }

  /** The cached absolute loudness, without fetching; undefined when not known yet. */
  known(videoId: string): number | null | undefined {
    const entry = this.cache.get(videoId);
    if (!entry) return undefined;
    if (entry.lkfs === null && this.now() - entry.fetchedAtMs > MISS_RETRY_MS) return undefined;
    return entry.lkfs;
  }

  /** Absolute loudness of a video, fetched once; null when YouTube did not say. */
  lookup(videoId: string): Promise<number | null> {
    if (!VIDEO_ID.test(videoId)) return Promise.resolve(null);
    const known = this.known(videoId);
    if (known !== undefined) return Promise.resolve(known);
    const inFlight = this.pending.get(videoId);
    if (inFlight) return inFlight;
    const request = this.fetchLoudness(videoId).finally(() => this.pending.delete(videoId));
    this.pending.set(videoId, request);
    return request;
  }

  private async fetchLoudness(videoId: string) {
    let lkfs: number | null = null;
    try {
      const response = await (this.options.fetch ?? fetch)(`https://www.youtube.com/watch?v=${videoId}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          'Accept-Language': 'en-US',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (response.ok) lkfs = parseYoutubeLoudness(await response.text());
    } catch (error) {
      this.options.log?.({ event: 'fetch-failed', videoId, error: error instanceof Error ? error.message : String(error) });
    }
    const previous = this.cache.get(videoId);
    this.cache.delete(videoId);
    this.cache.set(videoId, { lkfs, fetchedAtMs: this.now() });
    while (this.cache.size > YOUTUBE_LOUDNESS_MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
    // A retried miss that missed again changes nothing worth a write.
    if (previous && previous.lkfs === lkfs && lkfs === null) return lkfs;
    this.persist();
    return lkfs;
  }

  private persist() {
    const file = this.options.cacheFile;
    if (!file) return;
    const startedAt = performance.now();
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.part`, `${JSON.stringify(Object.fromEntries(this.cache))}\n`);
      renameSync(`${file}.part`, file);
    } catch (error) {
      this.options.log?.({ event: 'cache-write-failed', error: error instanceof Error ? error.message : String(error) });
    }
    const ms = performance.now() - startedAt;
    if (ms > SLOW_WRITE_MS) this.options.log?.({ event: 'cache-write-slow', ms: Math.round(ms), entries: this.cache.size });
  }
}
