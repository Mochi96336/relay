import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { SongSession } from '../src/song-session.js';
import { telemetry } from './support/song-handoff-telemetry.js';

const A = { participantId: 'participant-a', transportId: 'playback-tab-a', generation: 1 };
const B = { participantId: 'participant-b', transportId: 'playback-tab-b', generation: 1 };

function topLevelFunctionSection(source: string, declaration: string) {
  const start = source.indexOf(declaration);
  assert.ok(start >= 0, `${declaration} is missing`);
  const nextFunction = source.indexOf('\nfunction ', start + declaration.length);
  return source.slice(start, nextFunction >= 0 ? nextFunction : source.length);
}

test('CUED proves only a dormant controller; moving handoffs still require actual PLAYING', () => {
  for (const roomState of [0, 1, 2, 3, 5]) {
    const songs = new SongSession();
    songs.update(telemetry(10, { state: roomState }), A, A.participantId, 0);
    const plan = songs.beginHandoff(B, B.participantId, 100)!;
    const moving = [1, 3].includes(roomState);
    assert.equal(plan.state, moving ? 1 : 5);
    songs.markHandoffReady(B, plan.handoffId, B.participantId, 150);
    const cued = songs.update(telemetry(0, { state: 5, bufferedFraction: 0 }), B, B.participantId, 180);
    assert.equal(cued.handoffCompleted === true, !moving);
    if (moving) {
      assert.equal(songs.update(telemetry(10, { state: 0 }), B, B.participantId, 190).accepted, false);
      assert.equal(songs.update(telemetry(10.2, { state: 1 }), B, B.participantId, 200).handoffCompleted, true);
    } else {
      assert.equal(songs.statusPayload(180).state, roomState);
      assert.equal(songs.statusPayload(180).serverTime, 10);
    }
  }
});

test('post-handoff autoplay recovery CTA persists, localizes, and clears only after actual PLAYING', async () => {
  const source = await readFile(new URL('../public/youtube.js', import.meta.url), 'utf8');
  const i18n = await readFile(new URL('../public/i18n.js', import.meta.url), 'utf8');
  const renderSection = topLevelFunctionSection(source, 'function renderSnapshot');
  const sampleSection = topLevelFunctionSection(source, 'function sampleNow()');
  const stateSection = topLevelFunctionSection(source, 'function handleStateChange');
  const completeSection = topLevelFunctionSection(source, 'function completeRoomSong');
  const localeSection = topLevelFunctionSection(source, 'function rerenderLocale');
  const noteSection = topLevelFunctionSection(source, 'function quietNote');

  assert.match(source, /let autoplayRecoveryRequired = false/);
  assert.doesNotMatch(source, /const AUTOPLAY_RECOVERY_NOTE =/,
    'persistent recovery copy must not bypass the canonical locale table');
  assert.match(i18n, /'song\.handoffAutoplayRecovery': 'Playback moved here, but the browser paused audio\./);
  assert.match(i18n, /'song\.handoffAutoplayRecovery': '播放已移到這台裝置，但瀏覽器暫停了音訊。/,
    'the persistent recovery CTA needs a zh-Hant product translation');
  assert.match(noteSection, /autoplayRecoveryRequired\s*\?\s*t\('song\.handoffAutoplayRecovery'\)/,
    'normal 250 ms telemetry must not overwrite the recovery CTA');
  assert.match(renderSection, /quietNote\(\)/);
  assert.doesNotMatch(renderSection, /noteNode\.textContent/);
  assert.match(completeSection, /autoplayRecoveryRequired = true/);
  assert.match(completeSection, /noteNode\.textContent = t\('song\.handoffAutoplayRecovery'\)/);
  assert.match(sampleSection, /snapshot\.state === 1 && autoplayRecoveryRequired/);
  assert.match(stateSection, /event\.data === 1 && autoplayRecoveryRequired/);
  assert.match(localeSection, /quietNote\(\)/,
    'locale rerender must preserve recovery state while rendering it in the active language');
});

test('outgoing leader waits for direct release instead of generic observer pause', async () => {
  const source = await readFile(new URL('../public/youtube.js', import.meta.url), 'utf8');
  const releaseSection = topLevelFunctionSection(source, 'function releaseRoomSong');
  const viewStart = source.indexOf("window.addEventListener('relay:playback-view'");
  assert.ok(viewStart >= 0);
  const viewEnd = source.indexOf("window.addEventListener('relay:playback-prewarm-intent'", viewStart);
  const viewSection = source.slice(viewStart, viewEnd);

  assert.match(source, /const OUTGOING_RELEASE_FALLBACK_MS = 2_000/,
    'a missing direct release is still bounded damage rather than immortal old audio');
  assert.match(viewSection, /activeOutgoingHandoffId/);
  assert.match(viewSection, /outgoingHandoffId = activeOutgoingHandoffId/);

  const observerIndex = viewSection.indexOf("if (nextRole === 'observer')");
  const releaseBarrierIndex = viewSection.indexOf('if (outgoingHandoffId)', observerIndex);
  const genericPauseIndex = viewSection.indexOf("source: 'observer-quiet'", observerIndex);
  assert.ok(observerIndex >= 0 && releaseBarrierIndex > observerIndex);
  assert.ok(genericPauseIndex > releaseBarrierIndex,
    'promotion status must hit the outgoing release barrier before generic observer pause');

  assert.match(releaseSection, /retireOutgoingReleaseBarrier\(\)/);
  assert.match(releaseSection, /player\.pauseVideo\(\)/,
    'the direct release packet remains the normal audible cutover barrier for the old leader');
});
