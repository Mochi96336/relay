function operationalNoteKey(phase) {
  if (phase === 'interrupted') return 'roomSound.recovering';
  if (phase === 'reconnecting') return 'roomSound.reconnecting';
  if (phase === 'connecting') return 'roomSound.connecting';
  if (phase === 'buffering') return 'roomSound.buffering';
  if (phase === 'retry' || phase === 'start-failed') return 'roomSound.retry';
  if (phase === 'mic-failed-resume') return 'roomSound.micFailedResume';
  if (phase === 'first-interaction') return 'roomSound.enableHint';
  return null;
}

export function roomSoundControlPresentation(detail = {}) {
  const forced = Boolean(detail.forcedReason);
  const muted = detail.muted === true;
  const phase = String(detail.phase ?? '');
  const retry = phase === 'retry' || phase === 'start-failed';
  // Not playing yet because the browser holds it back: shown as off, and
  // pressing it starts sound. So is sound playing at volume 0: nothing is
  // heard, and pressing it brings a level back (listen.js).
  const silentByVolume = detail.volumePercent !== undefined && Number(detail.volumePercent) === 0;
  const off = muted || forced || silentByVolume || String(detail.state ?? '') === 'ready';

  return {
    labelKey: 'roomSound.label',
    scopeKey: 'roomSound.scope',
    volumeLabelKey: 'roomSound.volume',
    volumeAriaLabelKey: 'roomSound.volumeAria',
    toggleAriaLabelKey: retry
      ? 'roomSound.retry'
      : off
        ? 'roomSound.turnOnAria'
        : 'roomSound.muteAria',
    // Paused for this phone's Mic, its own song or a Take's review: the room's
    // sound is set aside, not switched off, and the song or the Take may well
    // be playing here. The speaker shows no waves and no cross.
    iconState: retry ? 'retry' : forced ? 'paused' : off ? 'muted' : 'audible',
  };
}

export function roomSoundStableNote(detail = {}) {
  const state = String(detail.state ?? 'ready');
  if (state === 'mic-muted') return 'roomSound.pausedForMic';
  if (state === 'playback-muted') return 'roomSound.pausedForBacking';
  if (state === 'review-muted') return 'roomSound.pausedForRecording';
  if (state === 'muted') return 'roomSound.muted';
  if (state === 'ready') return 'roomSound.enableHint';
  return null;
}

export function roomSoundActionNote(detail = {}) {
  const state = String(detail.state ?? 'ready');
  const phase = String(detail.phase ?? '');

  if (state === 'mic-muted') {
    if (phase === 'mic-starting') return 'roomSound.micStarting';
    if (phase === 'handoff-starting') return 'roomSound.micTakeover';
    return null;
  }
  if (state === 'playback-muted' || state === 'review-muted' || phase === 'first-interaction') return null;
  return operationalNoteKey(phase);
}

export function roomSoundPresentation(detail = {}) {
  const state = String(detail.state ?? 'ready');
  const phase = String(detail.phase ?? '');

  if (state === 'mic-muted') {
    return { toggleKey: 'roomSound.paused', noteKey: 'roomSound.pausedForMic' };
  }
  if (state === 'playback-muted') {
    return { toggleKey: 'roomSound.paused', noteKey: 'roomSound.pausedForBacking' };
  }
  if (state === 'review-muted') {
    return { toggleKey: 'roomSound.paused', noteKey: 'roomSound.pausedForRecording' };
  }
  if (state === 'muted') {
    return {
      toggleKey: 'roomSound.turnOn',
      noteKey: operationalNoteKey(phase) ?? 'roomSound.muted',
    };
  }
  return {
    toggleKey: 'roomSound.mute',
    noteKey: operationalNoteKey(phase) ?? (state === 'ready' ? 'roomSound.enableHint' : null),
  };
}

/**
 * The room is making sound this device does not play: its song is moving
 * (YouTube PLAYING 1 or BUFFERING 3) or someone holds a live Mic.
 */
export function roomIsAudible({ songState = null, roomMicLive = false } = {}) {
  const state = Number(songState);
  return roomMicLive === true || state === 1 || state === 3;
}

/**
 * The song stage's call to start sound, or null. It shows only while the
 * browser holds this device's sound back (`ready`: Listen wants to play but
 * its audio has not started, before the first press or after a failed one)
 * and the room has something to hear. A device muted by choice, paused for
 * its own Mic or the song, or in a quiet room is not asked.
 */
export function roomSoundGateKey(detail = {}, room = {}) {
  if (String(detail.state ?? '') !== 'ready') return null;
  // Before the song stage has its first room state it cannot say whether a
  // song card will stand there, and a hint shown under the Mic would jump to
  // the card a moment later. Wait, and show it once, in its place.
  if (room.stageKnown === false) return null;
  if (!roomIsAudible(room)) return null;
  const phase = String(detail.phase ?? '');
  return phase === 'retry' || phase === 'start-failed' ? 'roomSound.retry' : 'roomSound.gate';
}
