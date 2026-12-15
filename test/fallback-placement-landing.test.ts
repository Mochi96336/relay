import assert from 'node:assert/strict';
import test from 'node:test';

import { AudioSession } from '../src/audio-session.js';
import { FallbackPlacement } from '../src/sample-song-fallback.js';

const RATE = 48_000;
const FRAME = 960;

/** A held note from the start, so the placement waits its full quiet budget, with candidates every 250 ms. */
function secondsUntilHeard(candidates: readonly number[]) {
  const session = new AudioSession({ sampleRate: RATE, frameMs: 20, prebufferMs: 400, backingGain: 0.65, retentionMs: 5_000 });
  session.setMicExpected(true);
  session.setBackingExpected(true);
  session.start(0);
  const placement = new FallbackPlacement(20);
  let first = 0;
  for (let ms = 0; ms < 12_000; ms += 20, first += FRAME) {
    const pcm = Buffer.alloc(FRAME * 2);
    for (let i = 0; i < FRAME; i += 1) pcm.writeInt16LE(Math.round(8_000 * Math.sin(2 * Math.PI * 220 * (first + i) / RATE)), i * 2);
    session.ingestMic({ generation: 1, firstSampleIndex: first, pcm }, RATE, ms);
    session.ingestBacking({ generation: 1, firstSampleIndex: first, pcm }, RATE, ms);
    if (ms >= 2_000 && ms % 260 === 0) {
      const decision = placement.decide(candidates[Math.floor(ms / 260) % candidates.length]!,
        session.alignment.networkCompensationMs, 'song', ms, session.heardNetworkCompensationMs);
      if (decision.kind === 'place') session.setAlignment({ networkCompensationMs: decision.ms });
      else if (decision.kind === 'walk') session.slewNetworkCompensationTo(decision.ms);
      else if (decision.kind === 'hold') session.freezeFallbackAtHeard();
    }
    session.drain(() => {}, ms, 1);
    if (Math.abs((session.heardMicAdvanceMs ?? 0) - candidates[0]!) < 45) return (ms - 2_000) / 1_000;
  }
  return Infinity;
}

test('an estimate that wavers by 24 ms places the voice as soon as a steady one', () => {
  const steady = secondsUntilHeard([-270]);
  const wavering = secondsUntilHeard([-270, -294, -291]);
  assert.ok(steady > 2.5 && steady < 4, `${steady} s steady`);
  assert.ok(wavering < 4, `${wavering} s wavering`);
});
