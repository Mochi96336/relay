import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PROBE_SILENCE_HOLD_MS, ProbeSilenceHold } from '../src/probe-silence-hold.js';

/**
 * 2026-12-04 18:23: a USB microphone sent 12 s of exact zeros after it
 * opened; all three boot-probe attempts ran inside them and failed, and real
 * audio began right after the probe gave up.
 */
test('a Mic probe waits while the capture is exact zeros, but not for ever', () => {
  const hold = new ProbeSilenceHold();
  assert.equal(hold.holds(0), false, 'nothing known yet: no reason to wait');

  hold.noteWindow(true, 1_000);
  assert.equal(hold.holds(1_000), true);
  hold.noteWindow(true, 2_000);
  assert.equal(hold.holds(1_000 + PROBE_SILENCE_HOLD_MS - 1), true, 'counted from the first silent window');
  assert.equal(hold.holds(1_000 + PROBE_SILENCE_HOLD_MS), false, 'a noise-gated headset is not held past the limit');

  hold.noteWindow(false, 20_000);
  assert.equal(hold.holds(20_000), false, 'sound arrived');
  hold.noteWindow(true, 21_000);
  assert.equal(hold.holds(21_000), true, 'a new silent run starts its own wait');
  hold.reset();
  assert.equal(hold.holds(21_000), false, 'a new capture starts unknown');
});

test('the server asks the hold before starting a Mic probe, and resets it with the capture', () => {
  const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
  assert.match(server, /target === 'mic'\s*\? micRuntime\.controlConnected\(\) && micPlayable\(nowMs\) && !probeSilenceHold\.holds\(nowMs\)/);
  assert.match(server, /function resetMicAudibility\(\) \{\s*probeSilenceHold\.reset\(\);/);
  assert.match(server, /probeSilenceHold\.noteWindow\(window\.receivedSamples > 0 && window\.nonZeroReceivedSamples === 0, nowMs\)/);
});
