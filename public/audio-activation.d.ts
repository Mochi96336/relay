export declare const AUDIO_ACTIVATION_EVENTS: readonly string[];
export declare const SAME_PRESS_MS: number;
export declare function grantsAudioActivation(
  event: { type?: string; key?: string; pointerType?: string } | null | undefined,
  userActivation?: { isActive?: boolean } | null,
): boolean;
