/**
 * How long a probe of the Mic may wait for a capture that is sending exact
 * zeros. 2026-12-04 18:23: a USB microphone delivered 12 s of digital silence
 * after it opened, and all three boot-probe attempts ran inside it (no chime
 * could be in a capture of zeros) and the probe gave up just before real
 * audio began. A headset whose own noise gate sends zeros between phrases
 * keeps doing so, so the wait is bounded: after it the probe runs as before.
 */
export const PROBE_SILENCE_HOLD_MS = 15_000;

/** Whether the Mic's capture is digital silence right now, and since when. */
export class ProbeSilenceHold {
  #zerosSinceMs: number | null = null;

  constructor(private readonly maxHoldMs = PROBE_SILENCE_HOLD_MS) {}

  /** One closed audibility window: whether all it received was exact zeros. */
  noteWindow(allZeros: boolean, nowMs: number) {
    if (!allZeros) this.#zerosSinceMs = null;
    else this.#zerosSinceMs ??= nowMs;
  }

  /** A new capture starts unknown. */
  reset() {
    this.#zerosSinceMs = null;
  }

  /** True while a Mic probe should wait for the capture to carry sound. */
  holds(nowMs: number) {
    return this.#zerosSinceMs !== null && nowMs - this.#zerosSinceMs < this.maxHoldMs;
  }
}
