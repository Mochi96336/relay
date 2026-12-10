import assert from 'node:assert/strict';
import test from 'node:test';
import { RobotPlayerErrorReport, UNPLAYABLE_STEADY_MS } from '../src/robot-player-error-report.js';

function fakeTimers() {
  let nextId = 0;
  const pending = new Map<number, { at: number; callback: () => void }>();
  let now = 0;
  return {
    timers: {
      setTimeout: (callback: () => void, ms: number) => { nextId += 1; pending.set(nextId, { at: now + ms, callback }); return nextId; },
      clearTimeout: (handle: unknown) => { pending.delete(handle as number); },
    },
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...pending]) {
        if (timer.at <= now) { pending.delete(id); timer.callback(); }
      }
    },
  };
}

const VIDEO = 'paecvB1-uPE';

test('an unplayable error is told only once it has stood; anything else at once', () => {
  const clock = fakeTimers();
  const told: unknown[] = [];
  const report = new RobotPlayerErrorReport((error) => told.push(error), clock.timers);

  // 11-28 02:37: a player fault, the reload says 2 for a moment, then clear.
  report.note({ videoId: VIDEO, code: 5 });
  assert.deepEqual(told, [{ videoId: VIDEO, code: 5 }], 'a fault that is not "unplayable" at once');
  report.note({ videoId: VIDEO, code: 2 });
  clock.advance(900);
  report.note(null);
  clock.advance(UNPLAYABLE_STEADY_MS);
  assert.deepEqual(told, [{ videoId: VIDEO, code: 5 }, null], 'the moment of 2 never reached the room');

  // A video that really cannot be played keeps saying so.
  report.note({ videoId: VIDEO, code: 150 });
  clock.advance(UNPLAYABLE_STEADY_MS - 1);
  report.note({ videoId: VIDEO, code: 150 });
  assert.equal(told.length, 2, 'repeating it does not restart or skip the wait');
  clock.advance(1);
  assert.deepEqual(told.at(-1), { videoId: VIDEO, code: 150 });
  assert.deepEqual(report.current, { videoId: VIDEO, code: 150 });

  // Clearing is told at once.
  report.note(null);
  assert.equal(told.at(-1), null);

  // Back to what the room already has while one is held: nothing to tell.
  report.note({ videoId: VIDEO, code: 101 });
  report.note(null);
  clock.advance(UNPLAYABLE_STEADY_MS);
  assert.equal(told.length, 4);
});
