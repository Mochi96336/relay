export const HTML5_PLAYER_ERROR: 5;
export const RETRY_DELAYS_MS: number[];
export const MAX_RETRIES: number;
export const RECOVERED_AFTER_MS: number;

export class RobotPlayerRetry {
  get failed(): boolean;
  noteError(code: unknown, nowMs: number): void;
  noteState(state: number, nowMs: number): void;
  reset(): void;
  take(nowMs: number): boolean;
}
