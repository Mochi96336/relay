import assert from 'node:assert/strict';
import test from 'node:test';

import { RelayClient, sleep, startRelay } from './helpers/harness.js';
import {
  functionCode,
  readSourceContract,
} from './support/source-contract.js';

const source = readSourceContract('public/source.js');

test('an unarmed Source preview cannot announce or chase authoritative seek discontinuities', () => {
  const applyTimeline = functionCode(source, 'applyTimeline');

  const loadBranch = applyTimeline.indexOf('if (loadedVideoId !== timeline.videoId) {');
  const loadCue = applyTimeline.indexOf('player.cueVideoById({', loadBranch);
  const loadAnnouncement = applyTimeline.indexOf(
    "if (armed) send({ type: 'source-seeked' });",
    loadCue,
  );
  assert.ok(loadBranch >= 0, 'Source must distinguish a newly loaded video');
  assert.ok(loadCue > loadBranch, 'the preview load must happen inside the new-video branch');
  assert.ok(loadAnnouncement > loadCue, 'only an armed real load may announce a destructive seek');

  const seekDecision = applyTimeline.indexOf('const shouldSeek = armed');
  const finiteError = applyTimeline.indexOf('&& Number.isFinite(errorSeconds)', seekDecision);
  const followerBranch = applyTimeline.indexOf('if (shouldSeek) {', finiteError);
  const followerAnnouncement = applyTimeline.indexOf("send({ type: 'source-seeked' });", followerBranch);

  assert.ok(seekDecision >= 0, 'Source follower seeks must begin from armed authority');
  assert.ok(finiteError > seekDecision, 'follower seek authority must require a finite timeline error');
  assert.ok(followerBranch > finiteError, 'the concrete seek must remain behind the authority decision');
  assert.ok(followerAnnouncement > followerBranch, 'the production follower must report the seek it makes');
});

async function freshCalibrationStatus(client: RelayClient) {
  const from = client.messages.length;
  client.send({ type: 'timing-calibration-status-request' });
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const status = client.messages.slice(from).find((message) => message.type === 'timing-calibration-status');
    if (status) return status;
    await sleep(10);
  }
  throw new Error('Timed out waiting for fresh timing-calibration-status.');
}

test('superseded Robot seek cannot erase the active Robot delta', async () => {
  const relay = await startRelay({
    RELAY_AUTO_CALIBRATE: '0',
    RELAY_CALIBRATION_PROBE: '0',
  });
  try {
    const observer = await RelayClient.connectMonitor(relay);

    const first = await RelayClient.connectInfrastructure(relay);
    first.send({ type: 'robot-source-hello' });
    const second = await RelayClient.connectInfrastructure(relay);
    second.send({ type: 'robot-source-hello' });
    await first.waitForType('robot-source-replaced');

    second.send({ type: 'robot-player-offset', offsetMs: 35 });
    await sleep(30);
    const before = await freshCalibrationStatus(observer);
    assert.equal(Math.round(before.robotPlayerOffsetMs), 35);

    first.send({ type: 'source-seeked' });
    await sleep(30);
    const afterStale = await freshCalibrationStatus(observer);
    assert.equal(
      Math.round(afterStale.robotPlayerOffsetMs),
      35,
      'a superseded Robot page must not clear timing evidence owned by the active source',
    );

    second.send({ type: 'source-seeked' });
    await sleep(30);
    const afterActive = await freshCalibrationStatus(observer);
    assert.equal(afterActive.robotPlayerOffsetMs, null, 'the active Robot seek remains a real discontinuity');

    observer.close();
    first.close();
    second.close();
  } finally {
    await relay.stop();
  }
});
