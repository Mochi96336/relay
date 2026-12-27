import assert from 'node:assert/strict';
import test from 'node:test';

import { createRelayInfrastructureEventProtocol } from '../src/relay-infrastructure-event-protocol.js';

test('infrastructure event protocol selects observations and preserves payload identity', () => {
  const socket = { id: 'infra-a' };
  const seen: Array<{ handler: string; socket: typeof socket; payload: Record<string, unknown> }> = [];
  const protocol = createRelayInfrastructureEventProtocol<typeof socket>({
    robotPlayerOffset: (nextSocket, payload) => seen.push({ handler: 'robot-player-offset', socket: nextSocket, payload }),
    robotPlayerStatus: (nextSocket, payload) => seen.push({ handler: 'robot-player-status', socket: nextSocket, payload }),
    calibrationProbe: (nextSocket, payload) => seen.push({ handler: String(payload.type), socket: nextSocket, payload }),
    sourceSeeked: (nextSocket, payload) => seen.push({ handler: 'source-seeked', socket: nextSocket, payload }),
  });

  const offset = { type: 'robot-player-offset', offsetMs: -42 };
  const probePlayed = { type: 'calibration-probe-played', target: 'mic', requestId: 7, generation: 3 };
  const probeFailed = { type: 'calibration-probe-failed', target: 'backing', requestId: 8, reason: 'playback-failed' };
  const seeked = { type: 'source-seeked' };
  const playerStatus = { type: 'robot-player-status', videoId: 'nqooEdrsPoo', errorCode: 150 };

  assert.equal(protocol.dispatch(socket, offset), true);
  assert.equal(protocol.dispatch(socket, probePlayed), true);
  assert.equal(protocol.dispatch(socket, probeFailed), true);
  assert.equal(protocol.dispatch(socket, seeked), true);
  assert.equal(protocol.dispatch(socket, playerStatus), true);
  assert.deepEqual(seen.map((entry) => entry.handler), [
    'robot-player-offset',
    'calibration-probe-played',
    'calibration-probe-failed',
    'source-seeked',
    'robot-player-status',
  ]);
  assert.equal(seen[0]?.socket, socket);
  assert.equal(seen[0]?.payload, offset);
  assert.equal(seen[1]?.payload, probePlayed);
  assert.equal(seen[2]?.payload, probeFailed);
  assert.equal(seen[3]?.payload, seeked);
  assert.equal(seen[4]?.payload, playerStatus);
});

test('infrastructure event protocol leaves authentication, registration, lifecycle, and malformed messages to later routing', () => {
  let calls = 0;
  const protocol = createRelayInfrastructureEventProtocol<object>({
    robotPlayerOffset: () => { calls += 1; },
    robotPlayerStatus: () => { calls += 1; },
    calibrationProbe: () => { calls += 1; },
    sourceSeeked: () => { calls += 1; },
  });

  assert.equal(protocol.dispatch({}, { type: 'infrastructure-authenticate' }), false);
  assert.equal(protocol.dispatch({}, { type: 'register', role: 'backing' }), false);
  assert.equal(protocol.dispatch({}, { type: 'robot-source-hello' }), false);
  assert.equal(protocol.dispatch({}, {}), false);
  assert.equal(calls, 0);
});
