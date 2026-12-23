import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import {
  HISTORY_MS,
  PlayerErrorTrigger,
  RobotPlayerHistory,
  redactText,
  redactUrl,
} from '../src/robot-player-recorder.js';

const MEDIA = 'https://rr3---sn-abc.googlevideo.com/videoplayback?itag=251&range=0-99&ip=203.0.113.9&sig=SECRET&pot=TOKEN&id=o-XYZ';

function request(history: RobotPlayerHistory, id: string, url: string, now: number) {
  history.observe('s', 'Network.requestWillBeSent', { requestId: id, type: 'Fetch', request: { method: 'GET', url } }, now);
}

describe('robot player recorder', () => {
  test('a media URL keeps what describes the stream and loses what identifies the viewer', () => {
    assert.deepEqual(redactUrl(MEDIA), {
      host: 'rr3---sn-abc.googlevideo.com',
      path: '/videoplayback',
      parameters: { itag: '251', range: '0-99' },
    });
    assert.equal(redactUrl('https://r1.googlevideo.com/videoplayback/ip/203.0.113.9/sig/SECRET').path, '/videoplayback');
    assert.doesNotMatch(JSON.stringify(redactUrl('http://localhost:3100/source.html?key=K#infra=SECRET')), /SECRET|key/);
    assert.equal(redactText(`failed to fetch ${MEDIA} (403)`), 'failed to fetch (url) (403)');
  });

  test('a refused media request and a blocked one are both in the record', () => {
    const history = new RobotPlayerHistory();
    request(history, 'media', MEDIA, 1_000);
    history.observe('s', 'Network.responseReceived', { requestId: 'media', response: { status: 403, protocol: 'h3' } }, 1_050);
    history.observe('s', 'Network.loadingFinished', { requestId: 'media', encodedDataLength: 321 }, 1_060);
    request(history, 'ad', 'https://googleads.g.doubleclick.net/pagead/id', 1_100);
    history.observe('s', 'Network.loadingFailed', {
      requestId: 'ad', errorText: 'net::ERR_BLOCKED_BY_CLIENT', canceled: false,
    }, 1_110);
    request(history, 'image', 'https://i.ytimg.com/vi/abc/default.jpg', 1_200);
    history.observe('s', 'Network.loadingFinished', { requestId: 'image', encodedDataLength: 9 }, 1_210);

    const { requests } = history.snapshot(2_000);
    assert.equal(requests.length, 2);
    assert.equal(requests[0]!.status, 403);
    assert.equal(requests[0]!.bytes, 321);
    assert.equal(requests[1]!.error, 'net::ERR_BLOCKED_BY_CLIENT');
    assert.doesNotMatch(JSON.stringify(requests), /SECRET|TOKEN|203\.0/);
  });

  test('decoder details outlive the history, and page addresses are left out', () => {
    const history = new RobotPlayerHistory();
    history.observe('s', 'Media.playerPropertiesChanged', {
      playerId: 'p', properties: [
        { name: 'kVideoDecoderName', value: 'Dav1dVideoDecoder' },
        { name: 'kFrameUrl', value: 'https://www.youtube.com/embed/x' },
      ],
    }, 0);
    history.observe('s', 'Media.playerErrorsRaised', { playerId: 'p', errors: [{ code: 3 }] }, 10);
    const late = history.snapshot(HISTORY_MS * 5);
    assert.deepEqual(late.mediaPlayers, { 's:p': { kVideoDecoderName: 'Dav1dVideoDecoder' } });
    assert.equal(late.mediaEvents.length, 0);
    assert.equal(history.snapshot(20).mediaEvents[0]!.kind, 'error');
  });

  test('memory stays bounded however long the Robot runs', () => {
    const history = new RobotPlayerHistory();
    for (let index = 0; index < 5_000; index += 1) {
      request(history, `r${index}`, MEDIA, index);
      history.sample({ index }, index);
    }
    const { requests, samples } = history.snapshot(5_000);
    assert.ok(requests.length <= 1_500);
    assert.equal(samples.at(-1)!.index, 4_999);
    assert.ok(samples.length <= 400);
    assert.equal(history.snapshot(HISTORY_MS * 10).requests.length, 0);
  });

  test('each failure is recorded once, and an unplayable video is not a failure', () => {
    const trigger = new PlayerErrorTrigger();
    assert.equal(trigger.see(null), null);
    assert.equal(trigger.see('5@1000'), 5);
    assert.equal(trigger.see('5@1000'), null);
    assert.equal(trigger.see('5@9000'), 5);
    assert.equal(trigger.see('150@9500'), null);
  });
});
