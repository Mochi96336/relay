export type ListenClock = { state: string; seconds: number };

export type MicSilenceReport = {
  overMs: number;
  micClockMs: number;
  /** null: this page has no Listen. */
  listen: { state: string; clockMs: number | null } | null;
};

export class MicSilenceEvidence {
  reset(): void;
  observe(
    snapshot: { nowMs: number; contextTime: number; sampleCursor: number },
    readListenClock: () => ListenClock | null,
  ): void;
  report(
    snapshot: { nowMs: number; contextTime: number },
    readListenClock: () => ListenClock | null,
  ): MicSilenceReport | null;
}
