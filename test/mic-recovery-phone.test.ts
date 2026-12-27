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

test('the journal says a clock has stopped only when it has', async () => {
  for (const [clockRate, reason] of [[1, 'pcm-stall'], [0.4, 'pcm-stall'], [0, 'pcm-stall-clock-stopped']] as const) {
    const phone = await micRecoveryPhone({ contexts: [{ clockRate, capture: () => 'nothing' }] });
    await phone.run(1_600);
    assert.deepEqual(steps(phone.journal), [reason], `clock at ${clockRate}`);
  }
});
