export const DEFAULT_PCM_STALL_MS: number;
export const DEFAULT_GIVE_UP_MS: number;
export const DEFAULT_HOLD_MS: number;
export const DEFAULT_HIDDEN_DISCONTINUITY_MS: number;

export type MicCaptureSnapshot = {
  nowMs: number;
  visible?: boolean;
  contextState?: string;
  contextTime: number;
  sampleCursor: number;
  inputMuted?: boolean;
};

export type MicCaptureRecoveryDecision = {
  resume: boolean;
  rebuild: boolean;
  recovered: boolean;
  contextAdvanced?: boolean;
  sampleAdvanced?: boolean;
  stalledForMs?: number;
  /** Why the graph or the AudioContext is replaced, for Relay's journal. */
  reason?: 'pcm-stall' | 'input-gap' | 'context-silent' | 'context-clock-stopped' | null;
  /** A rebuilt graph fell silent too, or the clock stood still: the AudioContext has to go. */
  replaceContext?: boolean;
  /** The replacement context stayed silent as well, for longer. */
  exhausted?: boolean;
};

export type MicCaptureInputGapDecision = {
  rebuild: boolean;
  recovered: boolean;
  reason: 'input-gap' | null;
};

export class MicCaptureRecoveryWatchdog {
  constructor(options?: {
    stallAfterMs?: number;
    giveUpAfterMs?: number;
    holdAfterMs?: number;
    hiddenDiscontinuityMs?: number;
    busy?: () => boolean;
  });
  reset(): void;
  start(snapshot: MicCaptureSnapshot, reason?: string): void;
  stop(): void;
  beginRecovery(snapshot: MicCaptureSnapshot, reason?: string): void;
  noteHidden(snapshot: MicCaptureSnapshot): void;
  noteForeground(snapshot: MicCaptureSnapshot): { discontinuity: boolean; rebuild: boolean };
  noteProcessorError(snapshot: MicCaptureSnapshot): {
    rebuild: boolean;
    inFlight: boolean;
    exhausted: boolean;
    reason: 'processor-error' | null;
  };
  noteGraphRebuilt(snapshot: MicCaptureSnapshot): void;
  confirmContextReplacement(snapshot: MicCaptureSnapshot): boolean;
  noteInputGap(
    snapshot: MicCaptureSnapshot,
    options?: { recovered?: boolean },
  ): MicCaptureInputGapDecision;
  status(): {
    active: boolean;
    recovering: boolean;
    recoveryReason: string | null;
    rebuildRequested: boolean;
    rebuildBudgetSpent: boolean;
    inputGapActive: boolean;
  };
  observe(
    snapshot: MicCaptureSnapshot,
    options?: { freshPcm?: boolean; mayRebuild?: boolean },
  ): MicCaptureRecoveryDecision;
}
