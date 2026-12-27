/**
 * Why a Mic stopped, for the journal. A Mic can stop two ways the room
 * cannot tell apart: its control socket closes (the network, or the page)
 * or the page stops its own capture (the device, the audio context, the
 * encoder) and closes the socket itself. Either way the room holds the Mic
 * for its owner, who sees Retry Mic; without these lines a stop eight
 * seconds into a desktop Mic (2026-12-04) left no trace of which it was.
 */

/** The page's own reason (app.js finishMicrophoneSession), if well formed. */
export function micEndedReason(payload: Record<string, unknown>): string | null {
  const reason = payload.reason;
  return typeof reason === 'string' && /^[a-z0-9-]{1,40}$/.test(reason) ? reason : null;
}

/** What a silent Mic is getting, and how far the audio clocks moved until then. */
export type MicSilentRecord = {
  repair: 'graph' | 'context' | 'retry';
  overMs: number;
  micClockMs: number;
  /** null: the page has no Listen. `clockMs` null: it had none when this began. */
  listen: { state: string; clockMs: number | null } | null;
};

function clockMs(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3_600_000 ? value : null;
}

/** The page's own report of a silent Mic (mic-silence-evidence.js), if well formed. */
export function micSilentRecord(payload: Record<string, unknown>): MicSilentRecord | null {
  const { repair } = payload;
  const overMs = clockMs(payload.overMs);
  const micClockMs = clockMs(payload.micClockMs);
  if ((repair !== 'graph' && repair !== 'context' && repair !== 'retry') || overMs === null || micClockMs === null) return null;
  const listen = payload.listen as Record<string, unknown> | null | undefined;
  const state = listen?.state;
  return {
    repair,
    overMs,
    micClockMs,
    listen: typeof state === 'string' && /^[a-z]{1,16}$/.test(state)
      ? { state, clockMs: clockMs(listen?.clockMs) }
      : null,
  };
}

export type MicControlClosedRecord = {
  event: 'control-closed';
  participant: { id: string; nickname: string | null } | null;
  closeCode: number | null;
  /** The room keeps the Mic for its owner for graceMs. */
  held: boolean;
  graceMs: number | null;
  /** The direct (WebTransport) media session is still open. */
  directMedia: boolean;
};

export function micControlClosedRecord(input: {
  participant: MicControlClosedRecord['participant'];
  closeCode: unknown;
  held: boolean;
  graceMs: number;
  directMedia: boolean;
}): MicControlClosedRecord {
  return {
    event: 'control-closed',
    participant: input.participant,
    closeCode: typeof input.closeCode === 'number' && Number.isFinite(input.closeCode) ? input.closeCode : null,
    held: input.held,
    graceMs: input.held ? input.graceMs : null,
    directMedia: input.directMedia,
  };
}
