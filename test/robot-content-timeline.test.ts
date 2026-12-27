import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { RobotContentTimelineMapper } from '../src/robot-content-timeline.js';
import type { CalibrationContext } from '../src/calibration-session.js';

const RATE = 48_000;
const context: CalibrationContext = {
  sessionGeneration: 1,
  micGeneration: 2,
  backingGeneration: 3,
  sourceGeneration: 4,
};

describe('RobotContentTimelineMapper', () => {
  test('a player-offset update moves the mapping within its reference frame', () => {
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 2_000 });
    mapper.notePlayerOffset(500, context, 0);
    mapper.notePlayerOffset(460, context, 100);

    assert.equal(mapper.liveLagMs(750, context, 100), 710);
    assert.equal(mapper.mapBackingStart(RATE, context, 100), RATE - (RATE * 40) / 1_000);
  });

  test('after a reset nothing is mapped until a fresh delta starts a new frame', () => {
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 2_000 });
    mapper.notePlayerOffset(450, context, 0);
    mapper.reset();
    assert.equal(mapper.mapBackingStart(RATE, context, 10), null);
    assert.equal(mapper.liveLagMs(750, context, 10), null);

    mapper.notePlayerOffset(0, context, 20);
    assert.equal(mapper.mapBackingStart(RATE, context, 20), RATE, 'the 450 ms before the reset are forgotten');
    assert.equal(mapper.liveLagMs(250, context, 20), 250);
  });

  test('requires concrete mapping evidence and the same calibration context', () => {
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 2_000 });
    assert.equal(mapper.mapBackingStart(0, context, 0), null);
    mapper.notePlayerOffset(500, context, 10);

    const changed = { ...context, backingGeneration: 9 };
    assert.equal(mapper.mapBackingStart(0, changed, 20), null);
    assert.equal(mapper.liveLagMs(750, changed, 20), null);
  });

  test('a mapping without a fresh player report stops answering', () => {
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 1_000 });
    mapper.notePlayerOffset(120, context, 200);
    assert.equal(mapper.isReady(context, 1_200), true);
    assert.equal(mapper.isReady(context, 1_201), false);
    assert.equal(mapper.liveLagMs(400, context, 1_201), null);
  });

  test('a media-time delta becomes a wall-time shift through the room playback rate', () => {
    // Capture sample positions advance in real time; the Robot subtracts two
    // media positions. At 2x a 400 ms player delta is only 200 ms of audio.
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 2_000 });
    mapper.notePlayerOffset(100, context, 0, 2);
    mapper.notePlayerOffset(500, context, 10, 2);

    assert.equal(mapper.liveLagMs(750, context, 10), 750 + 200);
    assert.equal(mapper.mapBackingStart(RATE, context, 10), RATE + (RATE * 200) / 1_000);
  });

  test('half speed stretches the same delta over twice the real time', () => {
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 2_000 });
    mapper.notePlayerOffset(100, context, 0, 0.5);
    mapper.notePlayerOffset(500, context, 10, 0.5);

    assert.equal(mapper.liveLagMs(750, context, 10), 750 + 800);
    assert.equal(mapper.mapBackingStart(RATE, context, 10), RATE + (RATE * 800) / 1_000);
  });

  test('an unstated rate keeps the historical 1x behaviour exactly', () => {
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 2_000 });
    mapper.notePlayerOffset(100, context, 0);
    mapper.notePlayerOffset(500, context, 10);

    assert.equal(mapper.playbackRate, 1);
    assert.equal(mapper.liveLagMs(750, context, 10), 750 + 400);
  });

  test('the rate belongs to the mapping, so a changed rate is a discontinuity', () => {
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 2_000 });

    // Nothing mapped yet: any rate is compatible with no mapping.
    assert.equal(mapper.matchesPlaybackRate(2), true);

    mapper.notePlayerOffset(100, context, 0, 1);
    assert.equal(mapper.matchesPlaybackRate(1), true);
    assert.equal(mapper.matchesPlaybackRate(2), false);
    assert.equal(mapper.matchesPlaybackRate(0.5), false);

    // Every delta already folded into the reference frame was converted at the
    // bound rate, so a later report cannot silently re-scale the mapping.
    mapper.notePlayerOffset(500, context, 10, 2);
    assert.equal(mapper.playbackRate, 1);
    assert.equal(mapper.liveLagMs(750, context, 10), 750 + 400);

    // Only a fresh mapping adopts the new rate.
    mapper.reset();
    mapper.notePlayerOffset(100, context, 20, 2);
    assert.equal(mapper.playbackRate, 2);
    assert.equal(mapper.matchesPlaybackRate(2), true);
  });

  test('a nonsense rate never reaches the mapping arithmetic', () => {
    const mapper = new RobotContentTimelineMapper({ sampleRate: RATE, freshForMs: 2_000 });
    mapper.notePlayerOffset(100, context, 0, 0);
    mapper.notePlayerOffset(500, context, 10, 0);

    assert.equal(mapper.playbackRate, 1);
    assert.equal(mapper.liveLagMs(750, context, 10), 750 + 400);
    assert.equal(mapper.matchesPlaybackRate(Number.NaN), true, 'an unreadable report is not a discontinuity');
  });
});
