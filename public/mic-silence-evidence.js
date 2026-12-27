/**
 * How far the audio clocks moved while the Mic delivered nothing, for Relay's
 * journal: Safari plays the Mic's and Listen's contexts through one output, and
 * both clocks standing still means that this output has stopped.
 */
export class MicSilenceEvidence {
  constructor() { this.reset(); }

  reset() {
    this.sampleCursor = null;
    this.base = null;
  }

  /** `readListenClock` is asked only while the Mic is silent. */
  observe({ nowMs, contextTime, sampleCursor }, readListenClock) {
    if (sampleCursor !== this.sampleCursor || contextTime < (this.base?.contextTime ?? 0)) {
      this.sampleCursor = sampleCursor;
      this.base = null;
    } else {
      this.base ??= { nowMs, contextTime, listen: readListenClock() };
    }
  }

  report({ nowMs, contextTime }, readListenClock) {
    if (!this.base) return null;
    const listen = readListenClock();
    const moved = (to, from) => Math.max(0, Math.round((to - from) * 1_000));
    return {
      overMs: Math.round(nowMs - this.base.nowMs),
      micClockMs: moved(contextTime, this.base.contextTime),
      listen: listen && {
        state: listen.state,
        clockMs: this.base.listen ? moved(listen.seconds, this.base.listen.seconds) : null,
      },
    };
  }
}
