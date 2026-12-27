import assert from 'node:assert/strict';
import test from 'node:test';

import { MicSilenceEvidence, type ListenClock } from '../public/mic-silence-evidence.js';

const at = (nowMs: number, contextTime: number, sampleCursor: number) => ({ nowMs, contextTime, sampleCursor });

test('both clocks are measured from the first look that finds the Mic silent', () => {
  const evidence = new MicSilenceEvidence();
  let reads = 0;
  let listen: ListenClock | null = { state: 'running', seconds: 40 };
  const read = () => { reads += 1; return listen; };

  evidence.observe(at(250, 1.25, 12_000), read);
  evidence.observe(at(500, 1.5, 24_000), read);
  assert.equal(evidence.report(at(500, 1.5, 24_000), read), null, 'a Mic that sends is not silent');
  assert.equal(reads, 0, 'a working Mic costs Listen nothing');

  evidence.observe(at(750, 1.75, 24_000), read);
  listen = { state: 'running', seconds: 40.1 };
  evidence.observe(at(1_000, 1.75, 24_000), read);
  assert.deepEqual(evidence.report(at(1_250, 1.8, 24_000), read),
    { overMs: 500, micClockMs: 50, listen: { state: 'running', clockMs: 100 } });

  // Sent again: an old silence says nothing about the next one.
  evidence.observe(at(1_500, 2, 36_000), read);
  assert.equal(evidence.report(at(1_500, 2, 36_000), read), null);
});

test('a new AudioContext starts its own measurement', () => {
  const evidence = new MicSilenceEvidence();
  const none = () => null;
  evidence.observe(at(0, 9, 0), none);
  evidence.observe(at(250, 9, 0), none);
  evidence.observe(at(500, 0.1, 0), none);
  evidence.observe(at(750, 0.35, 0), none);
  assert.deepEqual(evidence.report(at(1_000, 0.6, 0), none), { overMs: 250, micClockMs: 250, listen: null });
});

test('a Listen that appears during the silence has no distance yet', () => {
  const evidence = new MicSilenceEvidence();
  evidence.observe(at(0, 1, 0), () => null);
  evidence.observe(at(250, 1, 0), () => null);
  assert.deepEqual(evidence.report(at(500, 1, 0), () => ({ state: 'suspended', seconds: 3 })),
    { overMs: 250, micClockMs: 0, listen: { state: 'suspended', clockMs: null } });
});
