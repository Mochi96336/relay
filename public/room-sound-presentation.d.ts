export interface RoomSoundPresentationState {
  state?: string;
  phase?: string;
  forcedReason?: unknown;
  muted?: boolean;
  /** Listen's volume, 0-100; at 0 the sound reads as off. */
  volumePercent?: number;
}

export interface RoomSoundPresentationCopy {
  toggleKey: string;
  noteKey: string | null;
}

export interface RoomSoundControlPresentationCopy {
  labelKey: string;
  scopeKey: string;
  volumeLabelKey: string;
  volumeAriaLabelKey: string;
  toggleAriaLabelKey: string;
  iconState: 'audible' | 'muted' | 'retry';
}

export function roomSoundControlPresentation(
  detail?: RoomSoundPresentationState,
): RoomSoundControlPresentationCopy;

export function roomSoundStableNote(
  detail?: RoomSoundPresentationState,
): string | null;

export function roomSoundActionNote(
  detail?: RoomSoundPresentationState,
): string | null;

export function roomSoundPresentation(
  detail?: RoomSoundPresentationState,
): RoomSoundPresentationCopy;

export interface RoomAudibility {
  songState?: number | null;
  roomMicLive?: boolean;
  /** False until the song stage has its first room state: where a hint belongs is not known yet. */
  stageKnown?: boolean;
}

export function roomIsAudible(room?: RoomAudibility): boolean;

export function roomSoundGateKey(
  detail?: RoomSoundPresentationState,
  room?: RoomAudibility,
): 'roomSound.gate' | 'roomSound.retry' | null;
