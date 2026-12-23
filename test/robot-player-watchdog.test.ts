import assert from 'node:assert/strict';
import test from 'node:test';

// Browser-only runtime module; the exported policy functions are intentionally
// exercised in Node without installing its DOM watcher.
import {
  decideRobotPlayerRecovery,
  firstPageReloadDue,
  playerErrorCodeFromState,
  playerLoadedFromMirrorState,
  reloadBudgetAvailable,
  trimReloadHistory,
} from '../public/robot-player-watchdog.js';

test('robot player recovery waits through transient failures and reloads persistent ones', () => {
  const healthy = {
    hasTimeline: true,
    phonePlaying: true,
    playerError: false,
    playerLoaded: true,
    errorAgeMs: 0,
    notReadyAgeMs: 0,
    stalledForMs: 2_000,
  };
  assert.equal(decideRobotPlayerRecovery(healthy), null);
  assert.equal(decideRobotPlayerRecovery({ ...healthy, playerError: true, errorAgeMs: 4_999 }), null);
  assert.equal(
    decideRobotPlayerRecovery({ ...healthy, playerError: true, errorAgeMs: 5_000 }),
    'youtube-player-error',
  );
  assert.equal(
    decideRobotPlayerRecovery({ ...healthy, playerLoaded: false, notReadyAgeMs: 15_000 }),
    'youtube-player-not-ready',
  );
  assert.equal(
    decideRobotPlayerRecovery({ ...healthy, stalledForMs: 12_000 }),
    'youtube-player-stalled',
  );
});

test('a video the player cannot play is not reloaded over and over', () => {
  // Region-restricted: the Robot host's Chromium reports 150.
  const unplayable = {
    hasTimeline: true,
    phonePlaying: true,
    playerError: true,
    playerErrorCode: 150,
    playerLoaded: true,
    errorAgeMs: 60_000,
    notReadyAgeMs: 0,
    stalledForMs: 60_000,
  };
  assert.equal(decideRobotPlayerRecovery(unplayable), null);
  for (const code of [2, 100, 101]) {
    assert.equal(decideRobotPlayerRecovery({ ...unplayable, playerErrorCode: code }), null, `code ${code}`);
  }
  // A player failure is still worth a reload.
  assert.equal(
    decideRobotPlayerRecovery({ ...unplayable, playerErrorCode: 5 }),
    'youtube-player-error',
  );

  assert.equal(playerErrorCodeFromState('YouTube source error 150'), 150);
  assert.equal(playerErrorCodeFromState('Source armed'), null);
});

test('robot player loading state is not confused by UI suffixes', () => {
  assert.equal(playerLoadedFromMirrorState('not loaded'), false);
  assert.equal(playerLoadedFromMirrorState('waiting'), false);
  assert.equal(playerLoadedFromMirrorState('waiting · muted until enabled'), false);
  assert.equal(playerLoadedFromMirrorState('cued · muted until enabled'), true);
  assert.equal(playerLoadedFromMirrorState('playing · following'), true);
});

test('robot player watchdog caps reload loops', () => {
  const now = 1_000_000;
  const history = [now - 60_000, now - 30_000, now - 1_000, now - 400_000];
  assert.deepEqual(trimReloadHistory(history, now), history.slice(0, 3));
  assert.equal(reloadBudgetAvailable(history, now), false);
  assert.equal(reloadBudgetAvailable(history.slice(0, 2), now), true);
});

test('the first page of a new browser is reloaded once, after its player has settled', () => {
  assert.equal(firstPageReloadDue({ done: false, playerAgeMs: 0 }), false);
  assert.equal(firstPageReloadDue({ done: false, playerAgeMs: 4_999 }), false);
  assert.equal(firstPageReloadDue({ done: false, playerAgeMs: 5_000 }), true);
  assert.equal(firstPageReloadDue({ done: true, playerAgeMs: 60_000 }), false);
});
