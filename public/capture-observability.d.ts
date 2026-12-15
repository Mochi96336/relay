export type CaptureAppliedSettings = {
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  audioSessionType: string | null;
  inputLabel: string | null;
  device: string | null;
};

export type CaptureClippingSnapshot = {
  railSamples: number;
  maxConsecutiveRailSamples: number;
  windowMaxConsecutiveRailSamples?: number;
};

export type CaptureLevelSnapshot = {
  peakDbfs: number;
  rmsDbfs: number;
};

export function readCaptureSettings(
  stream: {
    getAudioTracks?: () => Array<{ label?: unknown; getSettings?: () => Record<string, unknown> }>;
  } | null | undefined,
  navigatorLike?: {
    audioSession?: { type?: unknown };
    userAgent?: unknown;
    maxTouchPoints?: unknown;
  } | null,
): CaptureAppliedSettings | null;

export function describeCaptureDevice(
  navigatorLike?: { userAgent?: unknown; maxTouchPoints?: unknown } | null,
): string | null;

export function captureLevelSnapshot(
  level: { peakDbfs?: unknown; rmsDbfs?: unknown } | null | undefined,
): CaptureLevelSnapshot | null;


export function enforceUnprocessedCapture(
  stream: {
    getAudioTracks?: () => Array<{
      getSettings?: () => Record<string, unknown>;
      getCapabilities?: () => Record<string, unknown>;
      getConstraints?: () => Record<string, unknown>;
      applyConstraints?: (constraints: Record<string, unknown>) => Promise<void>;
    }>;
  } | null | undefined,
): Promise<boolean>;

export function captureVoiceProcessingActive(
  settings: CaptureAppliedSettings | null | undefined,
): boolean;

export function captureClippingSnapshot(
  level: {
    railSamples?: unknown;
    maxConsecutiveRailSamples?: unknown;
    windowMaxConsecutiveRailSamples?: unknown;
  } | null | undefined,
): CaptureClippingSnapshot | null;

export function captureInputClippingDetected(
  clipping: CaptureClippingSnapshot | null | undefined,
): boolean;

export function captureRecentInputClippingDetected(
  clipping: CaptureClippingSnapshot | null | undefined,
): boolean;

/** The default audio output's name; null when the browser does not tell. */
export function readDefaultOutputLabel(mediaDevices?: Pick<MediaDevices, 'enumerateDevices'>): Promise<string | null>;
