/**
 * How long one Mic probe may wait for a pause in the singer's voice.
 *
 * The probe's chime is heard by the same Mic as the singer, who usually talks
 * while taking it. In the journal from 2026-11-13 to 12-12, 82% of the chimes
 * sent into a quiet Mic were found and 42% of the ones sent into a voice. Three
 * failures end calibration for that singer, and all three often went out in the
 * first 12 s, with pauses right after them.
 *
 * The wait is bounded because a loud room or a noisy Mic has no pause to offer.
 */
export const PROBE_VOICE_HOLD_MS = 6_000;

/** The Mic's own level, before any gain, below which nobody is speaking into it. */
const PAUSE_DBFS = -55;

/** How much of the newest Mic audio has to be quiet. */
export const PROBE_PAUSE_MS = 400;

export function rmsDbfs(samples: Int16Array) {
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  return samples.length === 0 || energy === 0 ? -Infinity : 10 * Math.log10(energy / samples.length / 32_768 ** 2);
}

/** Delays a Mic probe that is otherwise ready until the singer pauses. */
export class ProbeVoiceHold {
  #sinceMs: number | null = null;

  constructor(private readonly maxHoldMs = PROBE_VOICE_HOLD_MS) {}

  /** Ask only once a probe could go out: the first refusal starts its wait. */
  holds(recent: () => Int16Array, nowMs: number) {
    if (this.maxHoldMs === 0) return false;
    this.#sinceMs ??= nowMs;
    return nowMs - this.#sinceMs < this.maxHoldMs && rmsDbfs(recent()) > PAUSE_DBFS;
  }

  /** How long the probe now going out has waited. */
  waitedMs(nowMs: number) {
    return this.#sinceMs === null ? 0 : nowMs - this.#sinceMs;
  }

  /** A probe went out, or the capture changed: the next one waits afresh. */
  reset() {
    this.#sinceMs = null;
  }
}
