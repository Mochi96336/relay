import assert from 'node:assert/strict';
import test from 'node:test';
import { micRecoveryPhone, type PhoneContext } from './support/mic-recovery-phone.js';

// Each case breaks the Mic of a simulated phone and runs the page's own
// recovery code against it. A journal line is `<ms> <what the page did>`.
const voice: PhoneContext = { capture: () => 'voice' };
const silent: PhoneContext = { capture: () => 'nothing' };
const steps = (journal: string[]) => journal.map((line) => line.slice(line.indexOf(' ') + 1));
const at = (journal: string[], step: string) => {
  const line = journal.find((entry) => entry.endsWith(` ${step}`));
  assert.ok(line, `${step} in ${JSON.stringify(journal)}`);
  return Number.parseInt(line, 10);
};

test('a Mic silent from the start gets a new graph, a new AudioContext, then Retry Mic', async () => {
  const repaired = await micRecoveryPhone({ contexts: [silent, voice] });
  await repaired.run(12_000);
  assert.deepEqual(steps(repaired.journal), ['pcm-stall', 'context-silent', 'recovered']);
  assert.ok(at(repaired.journal, 'recovered') < 4_000);
  assert.deepEqual(repaired.contexts.map(({ state }) => state), ['closed', 'running']);

  const dead = await micRecoveryPhone({ contexts: [silent] });
  await dead.run(12_000);
  assert.deepEqual(steps(dead.journal), ['pcm-stall', 'context-silent', 'ended: pcm-stall-repeated']);
  assert.equal(dead.session.active, false);
});

// Only one repair runs at a time. One claimed while the slow-clock repair ran
// was never made, and with its claim left open no other was either.
test('a Mic that goes silent during another repair is still repaired when that one fails', async () => {
  const phone = await micRecoveryPhone({
    contexts: [
      { clockRate: 0.6, capture: (_graphMs, _graph, nowMs) => (nowMs < 7_500 ? 'voice' : 'nothing') },
      { starts: false, capture: () => 'voice' },
      voice,
    ],
  });
  await phone.run(20_000);
  assert.deepEqual(steps(phone.journal), ['recovered', 'pcm-stall', 'context-silent', 'recovered']);
  assert.equal(phone.contexts.length, 3, 'the slow-clock repair had made one that never started');
});

test('a slow Mic whose replacement does not start is kept, behind another app as well', async () => {
  for (const hidden of [false, true]) {
    const phone = await micRecoveryPhone({ contexts: [{ clockRate: 0.6, capture: () => 'voice' }, { ...voice, starts: false }] });
    phone.background(hidden, { playsOn: true });
    await phone.run(12_000);
    assert.equal(phone.session.recovering, true);
    await phone.run(2_000);
    assert.equal(phone.session.recovering, false, 'three seconds and no more');
    assert.deepEqual(phone.contexts.map(({ state }) => state), ['running', 'closed']);
  }
});

test('a Mic that falls silent again after every repair ends in Retry Mic, not in a loop', async () => {
  for (const [name, capture] of [
    ['one chunk from every context', (ms, graph) => (graph === 0 && ms < 40 ? 'voice' : 'nothing')],
    ['one chunk from every graph', (ms) => (ms < 40 ? 'voice' : 'nothing')],
  ] as Array<[string, PhoneContext['capture']]>) {
    const phone = await micRecoveryPhone({ contexts: [{ capture }] });
    await phone.run(35_000);
    assert.equal(steps(phone.journal).at(-1), 'ended: pcm-stall-repeated', name);
    assert.equal(phone.contexts.length, 2, `${name}: one replacement`);
  }

  // Silent again only much later, a capture is worth the same repairs again.
  const later = await micRecoveryPhone({ contexts: [{ capture: (ms) => (ms < 8_000 ? 'voice' : 'nothing') }] });
  await later.run(30_000);
  assert.deepEqual(steps(later.journal), ['recovered', 'pcm-stall', 'recovered', 'pcm-stall', 'recovered', 'pcm-stall', 'recovered']);
  assert.equal(later.contexts.length, 1);
});

test('a voice that comes back while Listen leaves the output keeps its AudioContext', async () => {
  const phone = await micRecoveryPhone({
    listenLeavesAfterMs: 400,
    contexts: [
      // Back 20 ms after the claim; silent again, for good, at eight seconds.
      { capture: (_graphMs, graph, nowMs) => (graph === 1 && nowMs >= 3_020 && nowMs < 8_000 ? 'voice' : 'nothing') },
      voice,
    ],
  });
  await phone.run(7_000);
  assert.deepEqual(steps(phone.journal), ['pcm-stall', 'recovered']);
  assert.deepEqual(phone.contexts.map(({ state }) => state), ['running']);

  await phone.run(6_000);
  assert.deepEqual(steps(phone.journal).slice(2), ['context-silent', 'recovered'],
    'the replacement it did not need is still there for the next silence');
});

test('a call, a mute or another app during the replacement does not end the Mic', async () => {
  for (const what of ['call', 'background', 'mute'] as const) {
    // At 3,100 ms the page waits for Listen; at 3,450 the old context is closed
    // and the new one loads its worklet.
    for (const startsAtMs of [3_100, 3_450]) {
      const phone = await micRecoveryPhone({
        listenLeavesAfterMs: 400, workletLoadsAfterMs: 200, contexts: [silent, voice],
      });
      await phone.run(startsAtMs);
      phone[what](true);
      await phone.run(8_000);
      assert.equal(phone.session.active, true, `${what} at ${startsAtMs}`);
      phone[what](false);
      await phone.run(4_000);
      assert.deepEqual(steps(phone.journal), ['pcm-stall', 'context-silent', 'recovered'], `${what} at ${startsAtMs}`);
    }
  }

  // Back from the call, a context that still will not start gets three seconds.
  const dead = await micRecoveryPhone({
    workletLoadsAfterMs: 200, contexts: [silent, { ...voice, starts: false }],
  });
  await dead.run(3_100);
  dead.call(true);
  await dead.run(8_000);
  dead.call(false);
  await dead.run(2_500);
  assert.equal(dead.session.active, true);
  await dead.run(1_000);
  assert.equal(steps(dead.journal).at(-1), 'ended: context-rebuild-failed');
});

test('a worklet that stops while it pads a missing input gets a new AudioContext', async () => {
  const phone = await micRecoveryPhone({
    contexts: [
      { capture: (ms, graph) => (graph === 1 && ms >= 200 && ms < 2_500 ? 'padding' : 'nothing') },
      voice,
    ],
  });
  // Muted from before the first padding, so nothing counts as the voice's return.
  await phone.run(1_600);
  phone.mute(true, { playsOn: true });
  await phone.run(2_300);
  phone.mute(false, { playsOn: true });
  await phone.run(6_000);
  assert.deepEqual(steps(phone.journal), ['pcm-stall', 'context-silent', 'recovered']);
});

// What an iPhone does when another app stops the output that Safari's contexts
// share: they keep saying "running", and no clock moves.
test('a Mic on a stopped output gets its new AudioContext at once', async () => {
  const stopped: PhoneContext = { clockRate: 0, capture: () => 'nothing' };
  const phone = await micRecoveryPhone({ contexts: [stopped, voice], listenLeavesAfterMs: 100, listenClockRate: 0 });
  await phone.run(6_000);
  assert.deepEqual(steps(phone.journal), ['context-clock-stopped', 'recovered']);
  assert.ok(at(phone.journal, 'recovered') < 2_000, 'half the time of the way over a new graph');
  assert.deepEqual(phone.contexts.map(({ state }) => state), ['closed', 'running']);
  assert.deepEqual(phone.silences, [
    { repair: 'context', overMs: 1_000, micClockMs: 0, listen: { state: 'running', clockMs: 0 } },
  ]);

  const dead = await micRecoveryPhone({ contexts: [stopped] });
  await dead.run(12_000);
  assert.deepEqual(steps(dead.journal), ['context-clock-stopped', 'ended: pcm-stall-repeated'], 'one new context, not one after another');
  assert.deepEqual(dead.silences.map(({ repair }) => repair), ['context', 'retry']);

  // The output stops in the middle of a song.
  const midway = await micRecoveryPhone({
    contexts: [{ capture: (ms) => (ms < 6_000 ? 'voice' : 'nothing') }, voice],
  });
  await midway.run(6_000);
  midway.contexts[0]!.clockRate = 0;
  await midway.run(3_000);
  assert.deepEqual(steps(midway.journal), ['recovered', 'context-clock-stopped', 'recovered']);
  assert.ok(at(midway.journal, 'context-clock-stopped') <= 8_000);
});

// The clock twitches every time Listen leaves, so the replacement is dropped.
test('a clock that keeps coming back for a moment does not put the repair off for ever', async () => {
  const phone = await micRecoveryPhone({
    listenLeavesAfterMs: 400, contexts: [{ clockRate: 0, capture: () => 'nothing' }, voice],
  });
  for (let ms = 0; ms < 8_000; ms += 10) {
    phone.contexts[0]!.clockRate = phone.session.recovering && ms % 100 === 0 ? 1 : 0;
    await phone.run(10);
  }
  assert.deepEqual(steps(phone.journal), ['pcm-stall', 'context-silent', 'recovered']);
  assert.ok(at(phone.journal, 'recovered') < 5_000);
});

test('once the voice has held, a stopped clock is worth a direct replacement again', async () => {
  const phone = await micRecoveryPhone({
    listenLeavesAfterMs: 400,
    contexts: [{ clockRate: 0, capture: (_graphMs, _graph, nowMs) => (nowMs > 1_600 && nowMs < 14_000 ? 'voice' : 'nothing') }, voice],
  });
  for (const [clockRate, ms] of [[0, 1_600], [1, 12_400], [0, 3_000]] as const) {
    phone.contexts[0]!.clockRate = clockRate;
    await phone.run(ms);
  }
  assert.deepEqual(steps(phone.journal), ['recovered', 'context-clock-stopped', 'recovered']);
  assert.deepEqual(phone.silences.map(({ repair }) => repair), ['context', 'context'], 'the first one was dropped');
});

// Padding returns first: the replacement is dropped, and the gap report that
// follows must still lead to a repair (#885).
test('a clock that comes back with padding only is still repaired', async () => {
  const phone = await micRecoveryPhone({
    listenLeavesAfterMs: 400,
    contexts: [
      {
        capture: (_graphMs, graph, nowMs) => {
          if (nowMs <= 1_000) return 'voice';
          if (graph > 0) return 'nothing';
          return nowMs <= 2_000 || (nowMs > 3_500 && nowMs <= 4_000) ? 'padding' : 'nothing';
        },
      },
      voice,
    ],
  });
  for (const [clockRate, ms] of [[1, 2_000], [0, 1_500], [1, 500], [0, 6_000]] as const) {
    phone.contexts[0]!.clockRate = clockRate;
    await phone.run(ms);
  }
  assert.deepEqual(steps(phone.journal), ['recovered', 'input-gap', 'context-silent', 'recovered']);
  assert.equal(phone.contexts.length, 2);
});

test('Relay is told what both audio clocks did before each repair', async () => {
  const phone = await micRecoveryPhone({ contexts: [silent, voice], listenClockRate: null });
  await phone.run(6_000);
  assert.deepEqual(phone.silences, [
    { repair: 'graph', overMs: 1_000, micClockMs: 1_000, listen: null },
    { repair: 'context', overMs: 1_000, micClockMs: 1_000, listen: null },
  ]);

  const healthy = await micRecoveryPhone({ contexts: [voice] });
  await healthy.run(3_000);
  assert.deepEqual(healthy.silences, []);
});

test('a clock that moves keeps the new graph as the first step', async () => {
  for (const clockRate of [1, 0.4]) {
    const phone = await micRecoveryPhone({ contexts: [{ clockRate, capture: () => 'nothing' }] });
    await phone.run(1_600);
    assert.deepEqual(steps(phone.journal), ['pcm-stall'], `clock at ${clockRate}`);
  }
});
