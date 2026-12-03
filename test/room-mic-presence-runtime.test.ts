import assert from 'node:assert/strict';
import test from 'node:test';

type Listener = (event: { type: string; detail?: any; currentTarget?: any }) => void;

class FakeWindow {
  relayProductAuthority: any = null;
  relayParticipantId: string | null = null;
  private listeners = new Map<string, Listener[]>();

  addEventListener(type: string, listener: Listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatchEvent(event: { type: string; detail?: any }) {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return true;
  }

  emit(type: string, detail: any) {
    this.dispatchEvent({ type, detail });
  }
}

class FakeSvgNode {
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: FakeSvgNode[] = [];

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  insertBefore(node: FakeSvgNode) {
    this.children.unshift(node);
  }
}

/** The meter as index.html paints it: an svg holding the waveform path. */
function fakeMeter() {
  const meter = new FakeSvgNode() as FakeSvgNode & { querySelector(selector: string): FakeSvgNode | null };
  const svg = new FakeSvgNode();
  const wave = new FakeSvgNode();
  meter.querySelector = (selector: string) => (selector === 'svg' ? svg : selector === '.voice-presence-wave' ? wave : null);
  return { meter, wave, svg };
}

function authority(state: string, ownerId: string | null, authorityFresh = true) {
  return { authorityFresh, lastKnownSnapshot: { room: { mic: { state, ownerId } } } };
}

function presenceFrame(ownerId: string, generation: number, extra: Record<string, unknown> = {}) {
  return {
    active: true,
    ownerId,
    captureGeneration: generation,
    rmsDbfs: -24,
    spectrumBands: [0.2, 0.3, 0.4, 0.3, 0.2],
    f0Hz: 220,
    pitchConfidence: 0.9,
    ...extra,
  };
}

async function loadPresence(fakeWindow: FakeWindow, meter: unknown) {
  const body = { dataset: {} as Record<string, string> };
  const globals = globalThis as any;
  const previous = { window: globals.window, document: globals.document };
  globals.window = fakeWindow;
  globals.document = {
    body,
    querySelector: (selector: string) => (selector === '#mic-input-meter' ? meter : null),
    createElementNS: () => new FakeSvgNode(),
  };
  const moduleUrl = new URL('../public/mic-presence.js', import.meta.url);
  moduleUrl.searchParams.set('runtime-test', `${Date.now()}-${Math.random()}`);
  await import(moduleUrl.href);
  return {
    body,
    restore() {
      globals.window = previous.window;
      globals.document = previous.document;
    },
  };
}

/** A quiet room, then a voice well above it, so the band has something to draw. */
function sing(fakeWindow: FakeWindow, ownerId: string, generation: number, extra: Record<string, unknown> = {}) {
  for (let i = 0; i < 6; i += 1) fakeWindow.emit('relay-room-mic-presence', presenceFrame(ownerId, generation, { rmsDbfs: -60, f0Hz: null, pitchConfidence: 0 }));
  for (let i = 0; i < 24; i += 1) fakeWindow.emit('relay-room-mic-presence', presenceFrame(ownerId, generation, { rmsDbfs: -20, ...extra }));
}

const drawn = (wave: FakeSvgNode) => (wave.attributes.get('d') ?? '') !== '';

test('only the authoritative owner draws; a late frame from a superseded owner is ignored', async () => {
  const fakeWindow = new FakeWindow();
  const { meter, wave } = fakeMeter();
  fakeWindow.relayProductAuthority = authority('live', 'owner-a');
  const page = await loadPresence(fakeWindow, meter);
  try {
    assert.equal(meter.dataset.phase, 'live');
    assert.equal(page.body.dataset.roomMic, 'live');
    sing(fakeWindow, 'owner-a', 1);
    assert.ok(drawn(wave), 'the live owner\'s voice draws the band');

    fakeWindow.emit('relay-product-authority', authority('free', null));
    assert.equal(page.body.dataset.roomMic, 'off');
    assert.equal(meter.dataset.phase, 'draining', 'put down: the last phrase flows out');

    fakeWindow.emit('relay-product-authority', authority('live', 'owner-b'));
    const before = wave.attributes.get('d');
    fakeWindow.emit('relay-room-mic-presence', presenceFrame('owner-a', 1, { rmsDbfs: -6 }));
    assert.equal(wave.attributes.get('d'), before, 'a late frame from owner A changes nothing');
  } finally {
    page.restore();
  }
});

test('stale room authority leaves the band as a dim line with no voice', async () => {
  const fakeWindow = new FakeWindow();
  const { meter, wave } = fakeMeter();
  fakeWindow.relayProductAuthority = authority('live', 'owner-a');
  const page = await loadPresence(fakeWindow, meter);
  try {
    sing(fakeWindow, 'owner-a', 1);
    fakeWindow.emit('relay-product-authority', authority('live', 'owner-a', false));
    assert.equal(meter.dataset.phase, 'stopped');
    assert.equal(page.body.dataset.roomMic, 'off');
    fakeWindow.emit('relay-room-mic-presence', presenceFrame('owner-a', 1, { rmsDbfs: -6 }));
    const after = wave.attributes.get('d');
    fakeWindow.emit('relay-room-mic-presence', presenceFrame('owner-a', 1, { rmsDbfs: -6 }));
    assert.equal(wave.attributes.get('d'), after, 'no frame is drawn while the room\'s state is unknown');
  } finally {
    page.restore();
  }
});

test('the holder draws its own capture only while the room confirms it is receiving', async () => {
  const fakeWindow = new FakeWindow();
  fakeWindow.relayParticipantId = 'me';
  const { meter, wave } = fakeMeter();
  fakeWindow.relayProductAuthority = authority('live', 'me');
  const page = await loadPresence(fakeWindow, meter);
  try {
    assert.equal(meter.dataset.owner, 'self');
    // Within the first 1.5 s the room's copy is not yet expected.
    const local = (rmsDbfs: number) => fakeWindow.emit('relay-local-mic-level', {
      active: true, captureGeneration: 1, rmsDbfs, f0Hz: null, pitchConfidence: 0,
    });
    local(-60);
    await new Promise((resolve) => setTimeout(resolve, 90));
    local(-15);
    assert.ok(drawn(wave), 'this phone sees its own voice at once');

    // The room's copy of its own voice only confirms; it is never drawn twice.
    const before = wave.attributes.get('d');
    fakeWindow.emit('relay-room-mic-presence', presenceFrame('me', 1, { rmsDbfs: -6 }));
    assert.equal(wave.attributes.get('d'), before);
  } finally {
    page.restore();
  }
});

test('a higher note draws denser ripples along the band; an unpitched one draws none', async () => {
  const fakeWindow = new FakeWindow();
  const { meter, wave } = fakeMeter();
  fakeWindow.relayProductAuthority = authority('live', 'owner-a');
  const page = await loadPresence(fakeWindow, meter);
  // Ripples on the band's upper edge: local tops of the path's points above the centre line.
  const ripples = () => {
    const d = wave.attributes.get('d') ?? '';
    const ys = [...d.matchAll(/(?:M|Q -?[\d.]+ -?[\d.]+) (-?[\d.]+) (-?[\d.]+)/g)]
      .map((match) => Number(match[2]))
      .filter((y) => y < 27.5);
    let tops = 0;
    let rising: boolean | null = null;
    let anchor = ys[0];
    for (const y of ys.slice(1)) {
      if (Math.abs(y - anchor) < 0.15) continue;
      const nowRising = y < anchor;
      if (rising === true && !nowRising) tops += 1;
      rising = nowRising;
      anchor = y;
    }
    return tops;
  };
  try {
    sing(fakeWindow, 'owner-a', 1, { f0Hz: null, pitchConfidence: 0 });
    const flat = ripples();
    sing(fakeWindow, 'owner-a', 1, { f0Hz: 130.8, pitchConfidence: 0.95 });
    const low = ripples();
    sing(fakeWindow, 'owner-a', 1, { f0Hz: 523.3, pitchConfidence: 0.95 });
    const high = ripples();
    assert.ok(flat <= 2, `no pitch: a smooth edge (${flat})`);
    assert.ok(low > flat, `a low note ripples (${low})`);
    assert.ok(high > low * 2, `a high note ripples much more densely (${high} vs ${low})`);
  } finally {
    page.restore();
  }
});
