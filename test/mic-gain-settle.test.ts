import assert from 'node:assert/strict';
import test from 'node:test';

// The slider holds off confirmations while the hand is on it; once the hand
// leaves, a confirmation that arrived meanwhile is drawn.

class FakeElement extends EventTarget {
  value = '';
  disabled = false;
}

const micGain = new FakeElement();
micGain.value = '12';
const micGainValue = new FakeElement();
const doc = { activeElement: null as unknown, querySelector: (selector: string) => (selector === '#mic-gain' ? micGain : micGainValue) };
let now = 0;
const timers: { at: number; run: () => void }[] = [];
Object.assign(globalThis, {
  document: doc,
  window: new EventTarget(),
  performance: { now: () => now },
  setTimeout: (run: () => void, ms = 0) => { const timer = { at: now + ms, run }; timers.push(timer); return timer; },
  clearTimeout: (timer: unknown) => { const i = timers.indexOf(timer as never); if (i >= 0) timers.splice(i, 1); },
  localStorage: { getItem: () => null, setItem() {} },
});
function advance(ms: number) {
  now += ms;
  for (;;) {
    const due = timers.filter((timer) => timer.at <= now).sort((a, b) => a.at - b.at)[0];
    if (!due) return;
    timers.splice(timers.indexOf(due), 1);
    due.run();
  }
}

// The page module has no declarations; a path in a variable keeps tsc from
// resolving it.
const page = '../public/mix-controls.js';
const { acceptMixSettings, listenForSingerInput } = await import(page);
listenForSingerInput({ onMix() {} });

test('a confirmation that came while the slider had focus is drawn after leaving it', () => {
  acceptMixSettings({ micGainDb: 12 });
  assert.equal(micGain.value, '12');
  doc.activeElement = micGain;
  micGain.dispatchEvent(new Event('focus'));
  acceptMixSettings({ micGainDb: 28 });
  assert.equal(micGain.value, '12', 'not under the hand');
  advance(3000);
  assert.equal(micGain.value, '12', 'still focused');

  doc.activeElement = null;
  micGain.dispatchEvent(new Event('blur'));
  advance(10);
  assert.equal(micGain.value, '28');
  assert.equal(micGainValue.value, '+28 dB');
});

test('after a drag, the hold runs out before the confirmed value is drawn', () => {
  acceptMixSettings({ micGainDb: 20 });
  doc.activeElement = micGain;
  micGain.value = '30';
  micGain.dispatchEvent(new Event('input'));
  acceptMixSettings({ micGainDb: 25 });
  doc.activeElement = null;
  micGain.dispatchEvent(new Event('blur'));
  advance(1500);
  assert.equal(micGain.value, '30', 'within two seconds of the hand');
  acceptMixSettings({ micGainDb: 30 });
  advance(1000);
  assert.equal(micGain.value, '30', 'the echo of the drag agrees');
});

test('a value the hand set and the Relay has not confirmed yet is not drawn over', () => {
  acceptMixSettings({ micGainDb: 10 });
  advance(3000);
  doc.activeElement = micGain;
  micGain.value = '35';
  micGain.dispatchEvent(new Event('input'));
  doc.activeElement = null;
  micGain.dispatchEvent(new Event('blur'));
  advance(5000);
  assert.equal(micGain.value, '35', 'a slow echo: the slider keeps the hand');
  acceptMixSettings({ micGainDb: 35 });
  advance(10);
  assert.equal(micGain.value, '35');
});
