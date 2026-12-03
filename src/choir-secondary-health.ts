import {
  parseCaptureAppliedSettings,
  parseCaptureLevel,
  type AudioCaptureAppliedSettings,
  type AudioCaptureLevel,
} from './audio-uplink-health.js';

/**
 * What B's page reports of its own Mic (`choir-secondary-health`, every 2 s),
 * as the main Mic's uplink health does: the browser's applied settings, its
 * level, a flat-topped input since the last report, and a narrowband Mic.
 * The room otherwise sees only the audio B sends, never B's device.
 */
export type SecondaryMicHealth = {
  generation: number;
  capture: AudioCaptureAppliedSettings | null;
  captureLevel: AudioCaptureLevel | null;
  inputClipping: boolean;
  narrowbandHz: number | null;
  /** Times B's page reopened its Mic by itself since B's own tap, and why it last did. */
  recoveries: number;
  lastRecoveryReason: string | null;
};

/** A report older than this (three missed) says nothing about B now. */
export const SECONDARY_HEALTH_FRESH_MS = 6_000;

/** A report from B's page, or null when any field is malformed. */
export function parseSecondaryMicHealth(payload: Record<string, unknown>): SecondaryMicHealth | null {
  const { generation, captureClippingRecent, captureNarrowbandHz } = payload;
  // Added with B's own recovery; an older page sends neither.
  const recoveries = payload.recoveries === undefined ? 0 : payload.recoveries;
  const lastRecoveryReason = payload.lastRecoveryReason === undefined || payload.lastRecoveryReason === null
    ? null : payload.lastRecoveryReason;
  const capture = payload.capture === undefined ? null : parseCaptureAppliedSettings(payload.capture);
  const captureLevel = payload.captureLevel === undefined ? null : parseCaptureLevel(payload.captureLevel);
  const narrowbandHz = captureNarrowbandHz === undefined || captureNarrowbandHz === null
    ? null
    : typeof captureNarrowbandHz === 'number' && Number.isInteger(captureNarrowbandHz)
      && captureNarrowbandHz >= 1_000 && captureNarrowbandHz <= 24_000
      ? captureNarrowbandHz
      : undefined;
  if (
    typeof generation !== 'number' || !Number.isInteger(generation) || generation < 0 || generation > 0xffff_ffff
    || capture === undefined
    || captureLevel === undefined
    || typeof captureClippingRecent !== 'boolean'
    || narrowbandHz === undefined
    || typeof recoveries !== 'number' || !Number.isSafeInteger(recoveries) || recoveries < 0
    || (lastRecoveryReason !== null && (typeof lastRecoveryReason !== 'string' || lastRecoveryReason.length > 80))
  ) return null;
  return {
    generation, capture, captureLevel, inputClipping: captureClippingRecent, narrowbandHz,
    recoveries, lastRecoveryReason,
  };
}
