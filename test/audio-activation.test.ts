import assert from 'node:assert/strict';
import test from 'node:test';

import { AUDIO_ACTIVATION_EVENTS, grantsAudioActivation } from '../public/audio-activation.js';

test('a phone tap starts audio when the finger lifts, a mouse when its button goes down', () => {
  assert.deepEqual([...AUDIO_ACTIVATION_EVENTS], ['keydown', 'pointerdown', 'pointerup', 'touchend']);
  const unknown = null;
  assert.equal(grantsAudioActivation({ type: 'pointerdown', pointerType: 'touch' }, unknown), false,
    'a finger touching down grants nothing: the phone needed a second tap');
  assert.equal(grantsAudioActivation({ type: 'pointerup', pointerType: 'touch' }, unknown), true);
  assert.equal(grantsAudioActivation({ type: 'pointerup', pointerType: 'pen' }, unknown), true);
  assert.equal(grantsAudioActivation({ type: 'touchend' }, unknown), true);
  assert.equal(grantsAudioActivation({ type: 'pointerdown', pointerType: 'mouse' }, unknown), true);
  assert.equal(grantsAudioActivation({ type: 'pointerup', pointerType: 'mouse' }, unknown), false,
    'the mouse press was already counted when it went down');
  assert.equal(grantsAudioActivation({ type: 'keydown', key: 'Enter' }, unknown), true);
  assert.equal(grantsAudioActivation({ type: 'keydown', key: 'Escape' }, unknown), false);
  assert.equal(grantsAudioActivation({ type: 'click' }, unknown), false);
});

test("the browser's own activation report has the last word where it exists", () => {
  assert.equal(grantsAudioActivation({ type: 'pointerup', pointerType: 'touch' }, { isActive: false }), false);
  assert.equal(grantsAudioActivation({ type: 'touchend' }, { isActive: true }), true);
  assert.equal(grantsAudioActivation({ type: 'pointerdown', pointerType: 'touch' }, { isActive: true }), false,
    'never a type the browser does not count');
});
