import type { TakeStartBlockReason } from './take-start-policy.js';

export type TakeReadinessEntry = {
  canStart: boolean;
  reason: TakeStartBlockReason | null;
  /** What the room answered before, and for how long; null on the first line. */
  previousReason: TakeStartBlockReason | null;
  previousMs: number | null;
};

/**
 * Every change of whether the room can record, and why not. The Record button
 * is disabled while it cannot, so a press that was impossible reaches no one:
 * on 2026-12-12 three of 21 songs were recorded, and the journal could not say
 * whether nobody wanted the others or nobody could.
 */
export class TakeReadinessJournal {
  private last: { reason: TakeStartBlockReason | null; atMs: number } | null = null;

  note(reason: TakeStartBlockReason | null, nowMs: number): TakeReadinessEntry | null {
    const last = this.last;
    if (last && last.reason === reason) return null;
    this.last = { reason, atMs: nowMs };
    return {
      canStart: reason === null,
      reason,
      previousReason: last?.reason ?? null,
      previousMs: last ? Math.round(nowMs - last.atMs) : null,
    };
  }
}
