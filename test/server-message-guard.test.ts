import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAudioUplinkHealth } from '../src/audio-uplink-health.js';
import { startRelay, RelayClient, sleep } from './helpers/harness.js';

/**
 * `{"toString":1}` is valid JSON, and `Number()` of it throws ("Cannot
 * convert object to primitive value"). One such field in any message used to
 * end the Relay: the room dropped and the Take being recorded was lost.
 */
const HOSTILE = { toString: 1 };

test('an uplink health report whose version is an object is not a report', () => {
  assert.equal(parseAudioUplinkHealth({ version: HOSTILE }), null);
  assert.equal(parseAudioUplinkHealth({ version: { valueOf: 1 } }), null);
  assert.equal(parseAudioUplinkHealth({ version: '1' }), null);
});

test('a message whose handling throws is dropped, and the Relay keeps serving', async () => {
  const relay = await startRelay();
  const clients: RelayClient[] = [];
  try {
    // No authentication: the first message a bare socket can send.
    const stranger = await RelayClient.connect(relay);
    clients.push(stranger);
    stranger.send({ type: 'audio-uplink-health', version: HOSTILE });

    // The Mic owner's own command, past the owner check.
    const singer = await RelayClient.connectAs(relay, 'singer', 'Singer');
    clients.push(singer);
    singer.send({ type: 'register', role: 'publisher', sampleRate: 48_000 });
    await singer.waitForType('registered');
    singer.sendPcm(Buffer.from(new Int16Array(960).fill(5_000).buffer));
    singer.send({ type: 'set-mix', micGainDb: HOSTILE });
    singer.send({ type: 'set-mix', micGainDb: { valueOf: 1 } });
    await sleep(300);

    const statusz = await fetch(relay.httpUrl('/statusz'));
    assert.equal(statusz.status, 200, 'the Relay is still up');
    assert.equal((await statusz.json()).source.micConnected, true, 'and the room kept its Mic');

    // The same sockets still work.
    singer.send({ type: 'set-mix', micGainDb: 12 });
    const mix = await singer.waitFor((message) => message.type === 'mix-settings' && message.micGainDb === 12);
    assert.equal(mix.micGainDb, 12);

    const log = relay.stderr();
    assert.doesNotMatch(log, /Cannot convert object to primitive value\n\s+at /, 'no uncaught exception');
    // The stranger's report is simply not a report now; the two set-mix
    // throw inside their handler and are caught there, logged once in 10 s.
    assert.equal(log.match(/\[message-error\]/g)?.length, 1);
    assert.match(log, /\[message-error\] \{"type":"set-mix","participant":\{[^}]*"nickname":"Singer"\},"role":"publisher","error":"Cannot convert object to primitive value","suppressed":0\}/);
  } finally {
    for (const client of clients) client.close();
    await relay.stop();
  }
});
