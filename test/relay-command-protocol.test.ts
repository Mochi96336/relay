import assert from 'node:assert/strict';
import test from 'node:test';

import { createRelayCommandProtocol } from '../src/relay-command-protocol.js';

test('command protocol selects the extracted low-risk control-plane messages and preserves payload identity', () => {
  const socket = { id: 'socket-a' };
  const seen: Array<{ handler: string; socket: typeof socket; payload: Record<string, unknown> }> = [];
  const protocol = createRelayCommandProtocol<typeof socket>({
    startTake: (nextSocket, payload) => seen.push({ handler: 'start-take', socket: nextSocket, payload }),
    stopTake: (nextSocket, payload) => seen.push({ handler: 'stop-take', socket: nextSocket, payload }),
    releaseMic: (nextSocket, payload) => seen.push({ handler: 'release-mic', socket: nextSocket, payload }),
    roomSongCommand: (nextSocket, payload) => seen.push({ handler: 'room-song-command', socket: nextSocket, payload }),
    roomSongCommandFailed: (nextSocket, payload) => seen.push({ handler: 'room-song-command-failed', socket: nextSocket, payload }),
    songHandoffReady: (nextSocket, payload) => seen.push({ handler: 'song-handoff-ready', socket: nextSocket, payload }),
    songHandoffFailed: (nextSocket, payload) => seen.push({ handler: 'song-handoff-failed', socket: nextSocket, payload }),
    songHandoffStalled: (nextSocket, payload) => seen.push({ handler: 'song-handoff-stalled', socket: nextSocket, payload }),
    participantRename: (nextSocket, payload) => seen.push({ handler: 'rename', socket: nextSocket, payload }),
    rejectMicReservation: (nextSocket, payload) => seen.push({ handler: 'mic-reservation', socket: nextSocket, payload }),
    playbackMicIntent: (nextSocket, payload) => seen.push({ handler: 'playback-intent', socket: nextSocket, payload }),
    playbackHello: (nextSocket, payload) => seen.push({ handler: 'playback-hello', socket: nextSocket, payload }),
    youtubeTelemetry: (nextSocket, payload) => seen.push({ handler: 'youtube-telemetry', socket: nextSocket, payload }),
    setVocalFineTune: (nextSocket, payload) => seen.push({ handler: 'set-vocal-fine-tune', socket: nextSocket, payload }),
    setMix: (nextSocket, payload) => seen.push({ handler: 'set-mix', socket: nextSocket, payload }),
    setLocalFile: (nextSocket, payload) => seen.push({ handler: 'set-local-file', socket: nextSocket, payload }),
    startTimingCalibration: (nextSocket, payload) => seen.push({ handler: 'start-timing-calibration', socket: nextSocket, payload }),
    audioUplinkHealth: (nextSocket, payload) => seen.push({ handler: 'audio-uplink-health', socket: nextSocket, payload }),
    micPresenceTelemetry: (nextSocket, payload) => seen.push({ handler: 'mic-presence-telemetry', socket: nextSocket, payload }),
    micEnded: (nextSocket, payload) => seen.push({ handler: 'mic-ended', socket: nextSocket, payload }),
    micSilent: (nextSocket, payload) => seen.push({ handler: 'mic-silent', socket: nextSocket, payload }),
  });

  const startTake = { type: 'start-take' };
  const stopTake = { type: 'stop-take', takeId: 'take-a' };
  const releaseMic = { type: 'release-mic' };
  const roomSongCommand = { type: 'room-song-command', commandId: 'command-a' };
  const roomSongCommandFailed = { type: 'room-song-command-failed', commandId: 'command-a' };
  const songHandoffReady = { type: 'song-handoff-ready', handoffId: 'handoff-a' };
  const songHandoffFailed = { type: 'song-handoff-failed', handoffId: 'handoff-a' };
  const songHandoffStalled = { type: 'song-handoff-stalled', handoffId: 'handoff-a', blocker: 'state-3' };
  const rename = { type: 'participant-rename', nickname: 'Mochi' };
  const acquire = { type: 'acquire-mic' };
  const forceAcquire = { type: 'force-acquire-mic' };
  const intent = { type: 'playback-mic-intent' };
  const hello = { type: 'playback-hello', playbackTransportId: 'playback-tab-a', playbackGeneration: 2 };
  const telemetry = { type: 'youtube-telemetry', playbackTransportId: 'playback-tab-a', playbackGeneration: 2 };
  const fineTune = { type: 'set-vocal-fine-tune', valueMs: 12 };
  const mix = { type: 'set-mix', micGainDb: 6 };
  const localFile = { type: 'set-local-file', title: 'My Song' };
  const startCalibration = { type: 'start-timing-calibration' };
  const uplinkHealth = { type: 'audio-uplink-health', version: 1 };
  const micPresence = { type: 'mic-presence-telemetry', captureGeneration: 7 };
  const micEnded = { type: 'mic-ended', reason: 'input-ended' };
  const micSilent = { type: 'mic-silent', repair: 'graph' };

  assert.equal(protocol.dispatch(socket, startTake), true);
  assert.equal(protocol.dispatch(socket, stopTake), true);
  assert.equal(protocol.dispatch(socket, releaseMic), true);
  assert.equal(protocol.dispatch(socket, roomSongCommand), true);
  assert.equal(protocol.dispatch(socket, roomSongCommandFailed), true);
  assert.equal(protocol.dispatch(socket, songHandoffReady), true);
  assert.equal(protocol.dispatch(socket, songHandoffFailed), true);
  assert.equal(protocol.dispatch(socket, rename), true);
  assert.equal(protocol.dispatch(socket, acquire), true);
  assert.equal(protocol.dispatch(socket, forceAcquire), true);
  assert.equal(protocol.dispatch(socket, intent), true);
  assert.equal(protocol.dispatch(socket, hello), true);
  assert.equal(protocol.dispatch(socket, telemetry), true);
  assert.equal(protocol.dispatch(socket, fineTune), true);
  assert.equal(protocol.dispatch(socket, mix), true);
  assert.equal(protocol.dispatch(socket, localFile), true);
  assert.equal(protocol.dispatch(socket, startCalibration), true);
  assert.equal(protocol.dispatch(socket, uplinkHealth), true);
  assert.equal(protocol.dispatch(socket, micPresence), true);
  assert.equal(protocol.dispatch(socket, songHandoffStalled), true);
  assert.equal(protocol.dispatch(socket, micEnded), true);
  assert.equal(protocol.dispatch(socket, micSilent), true);

  assert.deepEqual(seen.map((entry) => entry.handler), [
    'start-take',
    'stop-take',
    'release-mic',
    'room-song-command',
    'room-song-command-failed',
    'song-handoff-ready',
    'song-handoff-failed',
    'rename',
    'mic-reservation',
    'mic-reservation',
    'playback-intent',
    'playback-hello',
    'youtube-telemetry',
    'set-vocal-fine-tune',
    'set-mix',
    'set-local-file',
    'start-timing-calibration',
    'audio-uplink-health',
    'mic-presence-telemetry',
    'song-handoff-stalled',
    'mic-ended',
    'mic-silent',
  ]);
  assert.equal(seen[0]?.socket, socket);
  assert.equal(seen[0]?.payload, startTake);
  assert.equal(seen[1]?.payload, stopTake);
  assert.equal(seen[2]?.payload, releaseMic);
  assert.equal(seen[3]?.payload, roomSongCommand);
  assert.equal(seen[4]?.payload, roomSongCommandFailed);
  assert.equal(seen[5]?.payload, songHandoffReady);
  assert.equal(seen[6]?.payload, songHandoffFailed);
  assert.equal(seen[7]?.payload, rename);
  assert.equal(seen[8]?.payload, acquire);
  assert.equal(seen[9]?.payload, forceAcquire);
  assert.equal(seen[10]?.payload, intent);
  assert.equal(seen[11]?.payload, hello);
  assert.equal(seen[12]?.payload, telemetry);
  assert.equal(seen[13]?.payload, fineTune);
  assert.equal(seen[14]?.payload, mix);
  assert.equal(seen[15]?.payload, localFile);
  assert.equal(seen[16]?.payload, startCalibration);
  assert.equal(seen[17]?.payload, uplinkHealth);
  assert.equal(seen[18]?.payload, micPresence);
  assert.equal(seen[19]?.payload, songHandoffStalled);
  assert.equal(seen[20]?.payload, micEnded);
  assert.equal(seen[21]?.payload, micSilent);
});

test('command protocol leaves unextracted messages and malformed envelopes to later routing', () => {
  let calls = 0;
  const protocol = createRelayCommandProtocol<object>({
    startTake: () => { calls += 1; },
    stopTake: () => { calls += 1; },
    releaseMic: () => { calls += 1; },
    roomSongCommand: () => { calls += 1; },
    roomSongCommandFailed: () => { calls += 1; },
    songHandoffReady: () => { calls += 1; },
    songHandoffFailed: () => { calls += 1; },
    songHandoffStalled: () => { calls += 1; },
    participantRename: () => { calls += 1; },
    rejectMicReservation: () => { calls += 1; },
    playbackMicIntent: () => { calls += 1; },
    playbackHello: () => { calls += 1; },
    youtubeTelemetry: () => { calls += 1; },
    setVocalFineTune: () => { calls += 1; },
    setMix: () => { calls += 1; },
    setLocalFile: () => { calls += 1; },
    startTimingCalibration: () => { calls += 1; },
    audioUplinkHealth: () => { calls += 1; },
    micPresenceTelemetry: () => { calls += 1; },
    micEnded: () => { calls += 1; },
    micSilent: () => { calls += 1; },
  });

  assert.equal(protocol.dispatch({}, { type: 'robot-source-hello' }), false);
  assert.equal(protocol.dispatch({}, {}), false);
  assert.equal(calls, 0);
});
