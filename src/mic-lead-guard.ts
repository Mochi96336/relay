/**
 * How far past the room clock a singer's placed PCM may reach.
 *
 * A real capture arrives at or behind the room clock: a backlog after a
 * stall lands where it belongs, behind it. Only a sender running faster than
 * real time gets ahead, and the Mic timelines are trimmed only behind the
 * read head, so its PCM stayed in memory until real time caught up with it:
 * a Mic owner sending at 180x real time grew the Relay by ~20 MB a second
 * until the Pi ran out of memory, while the room heard nothing wrong.
 *
 * The limit is there to bound memory, not to judge timing: at 48 kHz a
 * minute is ~5.8 MB a voice. It is that generous so a first packet that
 * arrived late (anchoring the capture behind its real position) is never
 * cut, and so the server tests can still feed several 8 s windows at once.
 */
export const MIC_MAX_LEAD_MS = 60_000;
const LOG_INTERVAL_MS = 10_000;

export type MicLeadVoice = 'mic' | 'secondary';

type Log = (fields: Record<string, unknown>) => void;

export class MicLeadGuard {
  readonly #maxLeadSamples: number;
  readonly #sampleRate: number;
  readonly #log: Log;
  #loggedAtMs = Number.NEGATIVE_INFINITY;
  #droppedSinceLog = 0;

  constructor(
    sampleRate: number,
    maxLeadMs = MIC_MAX_LEAD_MS,
    log: Log = (fields) => console.warn('[mic-lead]', JSON.stringify(fields)),
  ) {
    this.#sampleRate = sampleRate;
    this.#maxLeadSamples = Math.round((maxLeadMs * sampleRate) / 1000);
    this.#log = log;
  }

  /**
   * Whether a voice may place another packet: false once what it has placed
   * already reaches past the room clock by more than the limit. A refusal is
   * logged at most every 10 s, with how many were refused since.
   */
  admits(voice: MicLeadVoice, timelineEndSample: number, roomSample: number, nowMs: number) {
    const leadSamples = timelineEndSample - roomSample;
    if (leadSamples <= this.#maxLeadSamples) return true;
    this.#droppedSinceLog += 1;
    if (nowMs - this.#loggedAtMs >= LOG_INTERVAL_MS) {
      this.#loggedAtMs = nowMs;
      this.#log({
        voice,
        leadMs: Math.round((leadSamples * 1000) / this.#sampleRate),
        dropped: this.#droppedSinceLog,
      });
      this.#droppedSinceLog = 0;
    }
    return false;
  }
}
