import assert from 'node:assert/strict';
import test from 'node:test';

import { encodeAudioPacket } from '../src/audio-packet.js';
import { RelayClient, sleep, startRelay, statusz } from './helpers/harness.js';
import { uplinkHealthReport } from './support/uplink-health.js';

const RATE = 48_000;
const CHUNK = 960;
const GENERATION = 11;

/** A second of quiet, then singing 12 dB past full scale at a +24 dB Mic gain. */
function packet(sequence: number) {
  const peak = sequence < 50 ? 1 : 8_200;
  const pcm = Buffer.alloc(CHUNK * 2);
  for (let i = 0; i < CHUNK; i += 1) {
    pcm.writeInt16LE(Math.round(peak * Math.sin((2 * Math.PI * 220 * (sequence * CHUNK + i)) / RATE)), i * 2);
  }
  return encodeAudioPacket({
    source: 'mic', generation: GENERATION, sequence, firstSampleIndex: sequence * CHUNK, pcm,
  });
}

test('a voice sung too hot shows how far it was turned down, while it lasts and after the Mic is put down', async () => {
  const server = await startRelay({ RELAY_AUTO_CALIBRATE: '0', RELAY_VOICE_COMPRESSOR: '1' });
  try {
    const singer = await RelayClient.connectAs(server, 'adjusted-singer', 'Adjusted');
    singer.send({
      type: 'register', role: 'publisher', sampleRate: RATE, captureGeneration: GENERATION, audioPacketVersion: 2,
    });
    await singer.waitForType('registered');
    const startedAt = Date.now();
    for (let sequence = 0; sequence < 7.5 * 50; sequence += 1) {
      singer.sendBinary(packet(sequence));
      // A Mic counts as live only while its page reports, once a second.
      if (sequence % 50 === 0) {
        singer.send({ type: 'audio-uplink-health', ...uplinkHealthReport(GENERATION, sequence * CHUNK, { inputGapActive: false }) });
      }
      while (Date.now() < startedAt + (sequence + 1) * 20) await sleep(2);
    }

    const { current } = (await statusz(server)).audio.adjustments;
    assert.equal(current.withSong, false);
    assert.ok(current.nowDb.voiceTrim < -6, `turned down now (${current.nowDb.voiceTrim})`);
    assert.equal(current.nowDb.song, null, 'no song, no song gain');
    assert.ok(current.ranges.voiceTrim.lowDb <= current.nowDb.voiceTrim);

    singer.send({ type: 'release-mic' });
    await singer.waitForType('mic-revoked');
    const after = (await statusz(server)).audio.adjustments;
    assert.equal(after.current, null, 'nobody sings now');
    assert.equal(after.recent.length, 1);
    assert.ok(after.recent[0].ranges.voiceTrim.usualDb < -6);

    const line = server.stdout().split('\n').find((text) => text.startsWith('[sound-adjustments]'));
    assert.ok(line, 'and the journal keeps it');
    const journaled = JSON.parse(line.slice('[sound-adjustments] '.length));
    assert.deepEqual(journaled.ranges, after.recent[0].ranges);
    assert.equal(journaled.participant.nickname, 'Adjusted');
    assert.match(server.stdout(), /\[mix-loudness\].*"limiter":\{"deepestDb":-?[\d.]+,"heavyMs":\d+\}/);
    singer.close();
  } finally {
    await server.stop();
  }
});
