/**
 * A per-socket token bucket for text messages.
 *
 * Every text message costs one token. A page sends a few per second (status
 * refreshes, telemetry at 4/s, clock pings every 5 s), so the defaults leave
 * room for a burst after a stall or a reconnect many times over. A script that
 * sends status requests as fast as it can (tens of thousands per second)
 * kept the event loop busy building replies and the listeners got no audio;
 * once the bucket is empty the socket is closed instead.
 */
export const SOCKET_MESSAGE_BURST = 200;
export const SOCKET_MESSAGES_PER_SECOND = 100;

export class SocketMessageBudget {
  #tokens: number;
  #refilledAtMs: number;

  constructor(
    nowMs: number,
    readonly burst = SOCKET_MESSAGE_BURST,
    readonly perSecond = SOCKET_MESSAGES_PER_SECOND,
  ) {
    this.#tokens = burst;
    this.#refilledAtMs = nowMs;
  }

  /** Spends one token; false once the socket has used up its budget. */
  take(nowMs: number) {
    const elapsedMs = Math.max(0, nowMs - this.#refilledAtMs);
    this.#refilledAtMs = nowMs;
    this.#tokens = Math.min(this.burst, this.#tokens + (elapsedMs * this.perSecond) / 1000);
    if (this.#tokens < 1) return false;
    this.#tokens -= 1;
    return true;
  }
}
