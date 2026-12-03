/** TypeScript contract for the browser-native, secondary-only capture module. */
export function encodeChoirMicV2(
  pcm: ArrayBuffer,
  generation: number,
  sequence: number,
  firstSampleIndex: number,
): ArrayBuffer;

/** This is NOT the primary/production Mic and does not manage Song authority. */
export class ChoirSecondaryCapture {
  constructor(onFailure?: (reason: string) => void, onTrouble?: ((reason: string) => void) | null);
  epoch: number;
  graph: any;
  context: any;
  /** This capture's statechange listener on `context`, removed on release. */
  contextStateListener: { context: any; listener: () => void } | null;
  /** Whether this capture holds the page's microphone audio claim. */
  claimedAudio: boolean;
  stream: MediaStream | null;
  /** Everything of this capture but, with `keepContext`, its AudioContext and iOS audio claim. */
  release(options: { keepContext: boolean }): void;
  socket: any;
  transport: any;
  rate: number | null;
  generation: number | null;
  cursor: number;
  sequence: number;
  clockWallOriginMs: number | null;
  clockSampleOrigin: number;
  opus: any;
  /** The browser's applied settings for B's track, as readCaptureSettings reports them. */
  captureSettings: Record<string, unknown> | null;
  readonly packetVersion: 2 | 3;
  prepare(): Promise<number | null>;
  /** Reopens B's Mic without a tap after its input stopped or changed; throws when it cannot. */
  reopen(): Promise<number | null>;
  anchorFor(sampledAtPerformanceMs: number): {
    generation: number | null;
    sampleRate: number;
    sampleIndex: number;
    mediaDeltaSeconds: number;
    uncertaintyMs: number;
  } | null;
  /** What B's page reports of its own Mic; null without a running capture. Clipping restarts with each call. */
  healthReport(): {
    generation: number;
    capture: Record<string, unknown> | null;
    captureLevel: { peakDbfs: number; rmsDbfs: number } | null;
    captureClippingRecent: boolean;
    captureNarrowbandHz: number | null;
  } | null;
  /** The input went quiet: ask to reopen it only if it stays muted for 8 s. */
  noteMuted(epoch: number): void;
  clearMuted(): void;
  attach(socket: any, sampleRate: number): boolean;
  onCapture(event: { data: unknown }, graph: any, epoch: number): void;
  sendPacket(packet: ArrayBuffer): boolean;
  sendOpusPacket(packet: ArrayBuffer): boolean;
  stop(): void;
}
