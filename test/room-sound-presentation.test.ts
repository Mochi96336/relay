import assert from 'node:assert/strict';
import test from 'node:test';
import {
  roomSoundActionNote,
  roomSoundPresentation,
  roomSoundStableNote,
} from '../public/room-sound-presentation.js';

test('Room sound preserves start failure instead of collapsing it into user mute', () => {
  assert.deepEqual(
    roomSoundPresentation({ state: 'muted', phase: 'start-failed' }),
    {
      toggleKey: 'roomSound.turnOn',
      noteKey: 'roomSound.retry',
    },
  );
});

test('Room sound reports transport recovery even when playback state is otherwise audible', () => {
  assert.equal(
    roomSoundPresentation({ state: 'audible', phase: 'reconnecting' }).noteKey,
    'roomSound.reconnecting',
  );
  assert.equal(
    roomSoundPresentation({ state: 'audible', phase: 'buffering' }).noteKey,
    'roomSound.buffering',
  );
  assert.equal(
    roomSoundPresentation({ state: 'audible', phase: 'playing' }).noteKey,
    null,
  );
});

test('forced Room sound reasons remain dominant over transient phases', () => {
  assert.deepEqual(
    roomSoundPresentation({ state: 'mic-muted', phase: 'reconnecting' }),
    { toggleKey: 'roomSound.paused', noteKey: 'roomSound.pausedForMic' },
  );
  assert.deepEqual(
    roomSoundPresentation({ state: 'playback-muted', phase: 'buffering' }),
    { toggleKey: 'roomSound.paused', noteKey: 'roomSound.pausedForBacking' },
  );
  assert.deepEqual(
    roomSoundPresentation({ state: 'review-muted', phase: 'take-review' }),
    { toggleKey: 'roomSound.paused', noteKey: 'roomSound.pausedForRecording' },
  );
});

test('ready Room sound still asks for the browser interaction needed to start audio', () => {
  assert.deepEqual(
    roomSoundPresentation({ state: 'ready', phase: 'first-interaction' }),
    { toggleKey: 'roomSound.mute', noteKey: 'roomSound.enableHint' },
  );
});

test('stable Room sound reason and transient action feedback stay separate', () => {
  assert.equal(
    roomSoundStableNote({ state: 'muted', phase: 'start-failed' }),
    'roomSound.muted',
  );
  assert.equal(
    roomSoundActionNote({ state: 'muted', phase: 'start-failed' }),
    'roomSound.retry',
  );

  assert.equal(
    roomSoundStableNote({ state: 'mic-muted', phase: 'handoff-starting' }),
    'roomSound.pausedForMic',
  );
  assert.equal(
    roomSoundActionNote({ state: 'mic-muted', phase: 'handoff-starting' }),
    'roomSound.micTakeover',
  );

  assert.equal(roomSoundStableNote({ state: 'audible', phase: 'buffering' }), null);
  assert.equal(
    roomSoundActionNote({ state: 'audible', phase: 'buffering' }),
    'roomSound.buffering',
  );
  assert.equal(roomSoundActionNote({ state: 'audible', phase: 'playing' }), null);
});

test('the song stage asks for a tap only while the browser holds sound back and the room plays', async () => {
  const { roomSoundGateKey } = await import('../public/room-sound-presentation.js');
  const playing = { songState: 1, roomMicLive: false };
  assert.equal(roomSoundGateKey({ state: 'ready', phase: 'first-interaction' }, playing), 'roomSound.gate');
  assert.equal(roomSoundGateKey({ state: 'ready' }, { songState: 3 }), 'roomSound.gate', 'a buffering song is playing');
  assert.equal(roomSoundGateKey({ state: 'ready' }, { songState: 2, roomMicLive: true }), 'roomSound.gate',
    'someone singing with the song paused');
  assert.equal(roomSoundGateKey({ state: 'ready', phase: 'retry' }, playing), 'roomSound.retry');
  assert.equal(roomSoundGateKey({ state: 'ready' }, { songState: 2 }), null, 'a quiet room asks nothing');
  assert.equal(roomSoundGateKey({ state: 'ready' }, {}), null);
  assert.equal(roomSoundGateKey({ state: 'ready' }, { roomMicLive: true, stageKnown: false }), null,
    'before the song stage knows whether a card stands there, no hint that would then move to it');
  assert.equal(roomSoundGateKey({ state: 'ready' }, { roomMicLive: true, stageKnown: true }), 'roomSound.gate');
  for (const state of ['audible', 'muted', 'mic-muted', 'playback-muted', 'review-muted']) {
    assert.equal(roomSoundGateKey({ state }, playing), null, state);
  }
});

test('sound the browser holds back shows as off, and its button turns sound on', async () => {
  const { roomSoundControlPresentation } = await import('../public/room-sound-presentation.js');
  const held = roomSoundControlPresentation({ state: 'ready', phase: 'first-interaction', muted: false, forcedReason: null });
  assert.equal(held.iconState, 'muted');
  assert.equal(held.toggleAriaLabelKey, 'roomSound.turnOnAria');
  const playing = roomSoundControlPresentation({ state: 'audible', muted: false, forcedReason: null });
  assert.equal(playing.iconState, 'audible');
  assert.equal(playing.toggleAriaLabelKey, 'roomSound.muteAria');
});

test('Room sound set aside for this phone\'s Mic, song or Take is paused, never shown as muted', async () => {
  const { roomSoundControlPresentation } = await import('../public/room-sound-presentation.js');
  for (const [state, forcedReason] of [['mic-muted', 'mic'], ['playback-muted', 'playback'], ['review-muted', 'review']]) {
    const paused = roomSoundControlPresentation({ state, muted: true, forcedReason });
    assert.equal(paused.iconState, 'paused', `${state}: the song or the Take may be playing here`);
  }
  assert.equal(roomSoundControlPresentation({ state: 'muted', muted: true, forcedReason: null }).iconState, 'muted',
    'switched off by this phone: the cross');
});

test('sound playing at volume 0 shows as off, and its button turns a level back on', async () => {
  const { roomSoundControlPresentation } = await import('../public/room-sound-presentation.js');
  const silent = roomSoundControlPresentation({ state: 'audible', muted: false, forcedReason: null, volumePercent: 0 });
  assert.equal(silent.iconState, 'muted', 'no waves when nothing can be heard');
  assert.equal(silent.toggleAriaLabelKey, 'roomSound.turnOnAria');
  const quiet = roomSoundControlPresentation({ state: 'audible', muted: false, forcedReason: null, volumePercent: 1 });
  assert.equal(quiet.iconState, 'audible');
  assert.equal(roomSoundControlPresentation({ state: 'mic-muted', muted: true, forcedReason: 'mic', volumePercent: 0 }).iconState, 'paused',
    'set aside for the Mic still reads as paused');

  const { readFile } = await import('node:fs/promises');
  const listen = await readFile(new URL('../public/listen.js', import.meta.url), 'utf8');
  const press = listen.slice(listen.indexOf("toggle.addEventListener('click'"), listen.indexOf("gainControl.addEventListener('input'"));
  assert.match(press, /const silentByVolume = !userMuted && !heldBack && volumePercent\(\) === 0;/);
  assert.match(press, /userMuted = retryShown \|\| heldBack \|\| silentByVolume \? false : !userMuted;/,
    'pressing the off-looking button at 0% never mutes');
  assert.match(press, /if \(!userMuted && volumePercent\(\) === 0\) \{\s*gainControl\.value = String\(lastAudiblePercent\);\s*storeNumber\(LISTEN_VOLUME_KEY, volumePercent\(\)\);/);
  assert.ok(press.indexOf('gainControl.value = String(lastAudiblePercent)') < press.indexOf('reconcile()'),
    'the level is back before reconcile sets the gain');
  const input = listen.slice(listen.indexOf("gainControl.addEventListener('input'"));
  assert.match(input, /if \(volumePercent\(\) > 0\) lastAudiblePercent = volumePercent\(\);/);
  assert.match(listen, /let lastAudiblePercent = storedVolume > 0 \? storedVolume : 100;/);
});
