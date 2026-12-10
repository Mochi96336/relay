import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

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

/** The meter as index.html paints it: an svg holding the waveform path. With a size, it is laid out at that size. */
function fakeMeter(size?: { width: number; height: number }) {
  const meter = new FakeSvgNode() as FakeSvgNode & {
    querySelector(selector: string): FakeSvgNode | null;
    getBoundingClientRect?: () => { width: number; height: number };
  };
  const svg = new FakeSvgNode() as FakeSvgNode & { querySelector(selector: string): FakeSvgNode | null };
  const wave = new FakeSvgNode();
  const baseline = new FakeSvgNode();
  meter.querySelector = (selector: string) => (selector === 'svg' ? svg : selector === '.voice-presence-wave' ? wave : null);
  svg.querySelector = (selector: string) => (selector === '.voice-presence-baseline' ? baseline : null);
  if (size) meter.getBoundingClientRect = () => size;
  return { meter, wave, svg, baseline };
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

async function loadPresence(fakeWindow: FakeWindow, meter: unknown, elements: Record<string, unknown> = {}) {
  const body = { dataset: {} as Record<string, string> };
  const globals = globalThis as any;
  const previous = { window: globals.window, document: globals.document };
  globals.window = fakeWindow;
  globals.document = {
    body,
    querySelector: (selector: string) => (selector === '#mic-input-meter' ? meter : elements[selector] ?? null),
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

test('the band is drawn at its own size: a wider band shows more of the past, at the same ripple spacing', async () => {
  // Upper-edge tops of the path, as x positions in the band's own pixels.
  const tops = (wave: FakeSvgNode, centerY: number) => {
    const d = wave.attributes.get('d') ?? '';
    const points = [...d.matchAll(/(?:M|Q -?[\d.]+ -?[\d.]+) (-?[\d.]+) (-?[\d.]+)/g)]
      .map((match) => ({ x: Number(match[1]), y: Number(match[2]) }))
      .filter((point) => point.y < centerY - 0.5);
    // Same hysteresis as the ripple count above: a top is where a real rise turns.
    const out: number[] = [];
    let rising: boolean | null = null;
    let anchor = points[0];
    for (const point of points.slice(1)) {
      if (Math.abs(point.y - anchor.y) < 0.15) continue;
      const nowRising = point.y < anchor.y;
      if (rising === true && !nowRising) out.push(anchor.x);
      rising = nowRising;
      anchor = point;
    }
    return out;
  };
  const spacing = (xs: number[]) => {
    const gaps = xs.slice(1).map((x, i) => x - xs[i]).sort((p, q) => p - q);
    return gaps[Math.floor(gaps.length / 2)];
  };
  const bands: Record<string, { xs: number[]; viewBox?: string; baseline?: string; right: number; points: number }> = {};
  for (const width of [350, 480, 2560]) {
    const fakeWindow = new FakeWindow();
    const { meter, wave, svg, baseline } = fakeMeter({ width, height: 68 });
    fakeWindow.relayProductAuthority = authority('live', 'owner-a');
    const page = await loadPresence(fakeWindow, meter);
    try {
      sing(fakeWindow, 'owner-a', 1, { f0Hz: 523.3, pitchConfidence: 0.95 });
      // Enough voice to fill even a computer's band: the wave is drawn only where there is sound.
      for (let i = 0; i < 160; i += 1) fakeWindow.emit('relay-room-mic-presence', presenceFrame('owner-a', 1, { rmsDbfs: -20, f0Hz: 523.3, pitchConfidence: 0.95 }));
      const xs = [...(wave.attributes.get('d') ?? '').matchAll(/(?:M|L|Q -?[\d.]+ -?[\d.]+) (-?[\d.]+) -?[\d.]+/g)].map((m) => Number(m[1]));
      bands[width] = { xs: tops(wave, 34), viewBox: svg.attributes.get('viewBox'), baseline: baseline.attributes.get('d'), right: Math.max(...xs), points: xs.length };
    } finally {
      page.restore();
    }
  }
  assert.equal(bands[350].viewBox, '0 0 350 68');
  assert.equal(bands[480].viewBox, '0 0 480 68', 'drawn in the band\'s own pixels, not stretched from 320');
  assert.equal(bands[480].baseline, 'M 0 34 L 480 34');
  assert.ok(bands[480].right > 470, `the band reaches its own edge (${bands[480].right})`);
  assert.ok(bands[480].xs.length > bands[350].xs.length, 'the wider band shows more ripples, not wider ones');
  assert.ok(bands[2560].right > 2550, `a computer's full-width band is drawn to its edge (${bands[2560].right})`);
  assert.ok(Math.abs(spacing(bands[2560].xs) - spacing(bands[350].xs)) <= 1.5, 'and ripples at the same spacing');
  // One slot every 9 px on every band: the drawing's points per pixel do not thin out.
  const density = (width: number) => bands[width].points / width;
  assert.ok(Math.abs(density(2560) / density(350) - 1) < 0.05, `history is not stretched (${density(350)} vs ${density(2560)} points per px)`);
  const narrow = spacing(bands[350].xs);
  const wide = spacing(bands[480].xs);
  assert.ok(Math.abs(wide - narrow) <= 1.5, `one note, one spacing in pixels (${narrow} vs ${wide})`);
});

test('the wave is drawn only where there is sound, so a quiet stretch shows the light alone', async () => {
  const fakeWindow = new FakeWindow();
  const { meter, wave } = fakeMeter({ width: 350, height: 68 });
  fakeWindow.relayProductAuthority = authority('live', 'owner-a');
  const page = await loadPresence(fakeWindow, meter);
  try {
    sing(fakeWindow, 'owner-a', 1);
    // The singer goes quiet: silence enters at the centre, the phrase flows out.
    for (let i = 0; i < 8; i += 1) fakeWindow.emit('relay-room-mic-presence', presenceFrame('owner-a', 1, { rmsDbfs: -90, f0Hz: null, pitchConfidence: 0 }));
    const d = wave.attributes.get('d') ?? '';
    const xs = [...d.matchAll(/(?:M|L|Q -?[\d.]+ -?[\d.]+) (-?[\d.]+) -?[\d.]+/g)].map((m) => Number(m[1]));
    assert.ok(xs.length > 0, 'the phrase is still on screen');
    const nearest = Math.min(...xs.map((x) => Math.abs(x - 175)));
    // A flat outline through the centre was a second line over the light: put
    // down, it hid the light withdrawing.
    assert.ok(nearest > 40, `nothing of the wave lies on the quiet centre (${nearest.toFixed(1)} px from it)`);
    assert.equal((d.match(/M /g) ?? []).length, 2, 'one shape on each side of the quiet centre');
  } finally {
    page.restore();
  }
});

test('putting the Mic down takes a phone\'s band of time on any screen, and only the light\'s once the band is quiet', async () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  try {
    for (const width of [350, 2560]) {
      const fakeWindow = new FakeWindow();
      const { meter } = fakeMeter({ width, height: 68 });
      fakeWindow.relayProductAuthority = authority('live', 'owner-a');
      const page = await loadPresence(fakeWindow, meter);
      try {
        sing(fakeWindow, 'owner-a', 1);
        fakeWindow.emit('relay-product-authority', authority('free', null));
        assert.equal(meter.dataset.phase, 'draining');
        mock.timers.tick(19 * 80);
        assert.equal(meter.dataset.phase, 'draining', `${width} px: the last phrase is still flowing out`);
        mock.timers.tick(80);
        assert.equal(meter.dataset.phase, 'free', `${width} px: free after 20 slots (1.6 s), not one per 9 px`);
      } finally {
        page.restore();
      }
    }
    // A fresh page: node's mocked setInterval keeps firing an interval that
    // cleared itself in its own callback, so the drains above are not reused.
    const fakeWindow = new FakeWindow();
    const { meter } = fakeMeter({ width: 2560, height: 68 });
    fakeWindow.relayProductAuthority = authority('live', 'owner-a');
    const page = await loadPresence(fakeWindow, meter);
    try {
      fakeWindow.emit('relay-product-authority', authority('free', null));
      assert.equal(meter.dataset.phase, 'draining');
      mock.timers.tick(5 * 80);
      assert.equal(meter.dataset.phase, 'draining', 'the light withdraws (420 ms) before Take Mic opens');
      mock.timers.tick(80);
      assert.equal(meter.dataset.phase, 'free', 'a quiet band frees the Mic as soon as the light is in');
    } finally {
      page.restore();
    }
  } finally {
    mock.timers.reset();
  }
});

test('a press on the draining band takes the Mic, without waiting for Take Mic to show', async () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const fakeWindow = new FakeWindow();
  const { meter } = fakeMeter();
  const pressed: Listener[] = [];
  (meter as any).closest = (selector: string) => (selector === '.voice-input-evidence'
    ? { addEventListener: (type: string, listener: Listener) => { if (type === 'click') pressed.push(listener); } }
    : null);
  let takes = 0;
  const takeButton = {
    dataset: {} as Record<string, string>,
    hidden: false,
    disabled: false,
    addEventListener() {},
    click() { takes += 1; },
  };
  fakeWindow.relayProductAuthority = authority('live', 'owner-a');
  const page = await loadPresence(fakeWindow, meter, { '#start-publisher': takeButton });
  const press = () => pressed.forEach((listener) => listener({ type: 'click' }));
  try {
    sing(fakeWindow, 'owner-a', 1);
    page.body.dataset.takeLine = 'on';
    press();
    assert.equal(takes, 0, 'a live band is not a Take Mic');

    fakeWindow.emit('relay-product-authority', authority('free', null));
    assert.equal(meter.dataset.phase, 'draining');
    page.body.dataset.takeLine = 'off';
    press();
    assert.equal(takes, 0, 'nothing to take while the room does not offer the Mic');

    page.body.dataset.takeLine = 'on';
    press();
    assert.equal(takes, 1, 'the room is free: the draining band presses Take Mic');
  } finally {
    page.restore();
    mock.timers.reset();
  }
});

test('a Mic put down before it went live frees the band, however quick the hands', async () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const fakeWindow = new FakeWindow();
  fakeWindow.relayParticipantId = 'me';
  const { meter } = fakeMeter();
  fakeWindow.relayProductAuthority = authority('free', null);
  const page = await loadPresence(fakeWindow, meter);
  try {
    // The room starts the Mic and it is put down before it is live.
    fakeWindow.emit('relay-product-authority', authority('starting', 'me'));
    assert.equal(meter.dataset.phase, 'starting');
    fakeWindow.emit('relay-product-authority', authority('free', null));
    assert.equal(meter.dataset.phase, 'free', 'the Mic is free: the band gives Take Mic its place back');
    assert.equal(page.body.dataset.micLine, 'free');

    // Live, put down, taken again while the band drains: the drain no longer
    // ends on the free line under a starting Mic.
    fakeWindow.emit('relay-product-authority', authority('live', 'me'));
    sing(fakeWindow, 'me', 1);
    fakeWindow.emit('relay-product-authority', authority('free', null));
    assert.equal(meter.dataset.phase, 'draining');
    fakeWindow.emit('relay-product-authority', authority('starting', 'me'));
    mock.timers.tick(2_000);
    assert.equal(meter.dataset.phase, 'starting');
    fakeWindow.emit('relay-product-authority', authority('free', null));
    assert.equal(meter.dataset.phase, 'free');
  } finally {
    page.restore();
    mock.timers.reset();
  }
});
