type Capture = { context: AudioContext | null; sessionEpoch: number; generation: number };
/** Longest wait for the AudioContext before a request is failed instead of played. */
export const PROBE_RESUME_DEADLINE_MS: number;
type ControlResult = { sent: boolean; reason?: string | null };

/** Owns probe preparation and nodes, never publisher/capture authority. */
export class CalibrationProbePlayback {
  constructor(options: {
    getCapture: () => Capture;
    isCurrentCapture: (sessionEpoch: number, generation: number) => boolean;
    isControlOpen: () => boolean;
    sendControl: (message: Record<string, unknown>) => ControlResult;
    onDisconnected: () => void;
    nowMs?: () => number;
    timingDiagnostics?: (context: AudioContext, receivedAtMs: number, scheduledContextSeconds: number, scheduledAtMs: number) => unknown;
    /** Where the page's sound goes, for the server's journal. */
    outputLabel?: () => string | null;
    warn?: (...args: unknown[]) => void;
  });
  play(requestId: number, leadMs: number): Promise<void>;
  cancelPending(): void;
  retireRequest(requestId: number): void;
  retire(): void;
}
