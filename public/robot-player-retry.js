/**
 * When to load the song again after YouTube's HTML5 player error (5).
 *
 * The player does not come back from it by itself, and seeking or playing it
 * does nothing. The watchdog's page reload does, but only 5 s later and three
 * times in five minutes: on 2026-12-24 it ran out, and the room had no song
 * for up to two and a half minutes at a time, in three recordings. Loading the
 * video again in the page costs none of that budget, so it goes first.
 */
export const HTML5_PLAYER_ERROR = 5;
/** The first is early enough to finish before the watchdog reloads the page. */
export const RETRY_DELAYS_MS = [1_000, 8_000, 15_000, 30_000];
/** Then the page stops asking until the song changes or plays again. */
export const MAX_RETRIES = 10;
/** Playing this long means the last failure is over, not merely interrupted. */
export const RECOVERED_AFTER_MS = 5_000;

export class RobotPlayerRetry {
  #retries = 0;
  #failedAtMs = null;
  #playingSinceMs = null;

  /** Whether the player is dead: nothing asked of it will be answered. */
  get failed() {
    return this.#failedAtMs !== null;
  }

  noteError(code, nowMs) {
    if (this.#playingSinceMs !== null && nowMs - this.#playingSinceMs >= RECOVERED_AFTER_MS) this.#retries = 0;
    this.#playingSinceMs = null;
    // Any other error is about the video, and loading it again changes nothing.
    this.#failedAtMs = Number(code) === HTML5_PLAYER_ERROR ? nowMs : null;
  }

  /** Any player state but "unstarted" says the player is answering again. */
  noteState(state, nowMs) {
    if (state === -1) return;
    this.#failedAtMs = null;
    if (state !== 1) this.#playingSinceMs = null;
    else this.#playingSinceMs ??= nowMs;
  }

  /** Another song was loaded: its failures are its own. */
  reset() {
    this.#retries = 0;
    this.#failedAtMs = null;
    this.#playingSinceMs = null;
  }

  /** True once per attempt, when it is time to load the song again. */
  take(nowMs) {
    if (this.#failedAtMs === null || this.#retries >= MAX_RETRIES) return false;
    const delay = RETRY_DELAYS_MS[Math.min(this.#retries, RETRY_DELAYS_MS.length - 1)];
    if (nowMs - this.#failedAtMs < delay) return false;
    this.#retries += 1;
    // A load that is never answered is tried again after the next delay.
    this.#failedAtMs = nowMs;
    return true;
  }
}
