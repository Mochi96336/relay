import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { micControlClosedRecord, micEndedReason } from '../src/mic-drop-log.js';

test('a page\'s stop reason is logged only when it is a short reason code', () => {
  assert.equal(micEndedReason({ reason: 'input-ended' }), 'input-ended');
  assert.equal(micEndedReason({ reason: 'context-closed' }), 'context-closed');
  assert.equal(micEndedReason({ reason: 'Input Ended' }), null);
  assert.equal(micEndedReason({ reason: 'x'.repeat(41) }), null);
  assert.equal(micEndedReason({ reason: 7 }), null);
  assert.equal(micEndedReason({}), null);
});

test('a closed Mic control socket says whether the room holds the Mic and for how long', () => {
  const participant = { id: '66d5c29e', nickname: 'Singer' };
  assert.deepEqual(
    micControlClosedRecord({ participant, closeCode: 1006, held: true, graceMs: 5000, directMedia: false }),
    { event: 'control-closed', participant, closeCode: 1006, held: true, graceMs: 5000, directMedia: false },
  );
  assert.deepEqual(
    micControlClosedRecord({ participant: null, closeCode: undefined, held: false, graceMs: 5000, directMedia: true }),
    { event: 'control-closed', participant: null, closeCode: null, held: false, graceMs: null, directMedia: true },
  );
});

test('the server journals each way a Mic stops, and the page sends its reason', () => {
  const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(server, /micTransportChanged = micControlClosed\(socket, code\)/, 'the close code reaches the log');
  assert.match(server, /console\.log\('\[mic-transport\]', JSON\.stringify\(micControlClosedRecord\(/);
  assert.match(server, /event: directMediaStillFlowing \? 'grace-extended' : 'grace-expired'/);
  assert.match(server, /event: 'grace-resumed'/);
  assert.match(server, /console\.log\('\[mic-ended\]'/);
  assert.match(app, /stop: \(\) => stop\(\{ releaseMic, reason \}\)/, 'finishMicrophoneSession hands its reason to stop');
  assert.match(app, /retired\.finish\(\{ releaseMic, reason \}\)/);
});
