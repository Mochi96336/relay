import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { formatDuration } from '../public/time-format.js';

/** recording-ui.js on fake nodes, with this phone's clock at `clock.now`. */
async function recordingUi() {
  const source = (await readFile(new URL('../public/recording-ui.js', import.meta.url), 'utf8'))
    .replace(/^import[^\n]*\n/gm, '');
  const node = () => ({ hidden: false, disabled: false, textContent: '', dataset: {} as Record<string, string> });
  const nodes: Record<string, any> = {
    '.take-strip': node(),
    '#start-recording': node(),
    '#stop-recording': node(),
    '#recording-status': node(),
  };
  const listeners = new Map<string, Array<(event: any) => void>>();
  const clock = { now: 0 };
  const window: any = {
    addEventListener: (type: string, fn: (event: any) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    dispatchEvent() { return true; },
  };
  vm.runInNewContext(source, {
    window,
    document: { querySelector: (selector: string) => nodes[selector] ?? null, body: { dataset: {} } },
    formatDuration,
    Date: { now: () => clock.now },
    Event: class { constructor(public type: string) {} },
    setTimeout() { return 0; },
    clearTimeout() {},
    queueMicrotask() {},
  });
  const emit = (type: string, detail: unknown) => { for (const fn of listeners.get(type) ?? []) fn({ detail }); };
  return { nodes, clock, emit, status: () => nodes['#recording-status'].textContent as string };
}

function state(extra: Record<string, unknown> = {}) {
  return {
    lifecycle: 'recording',
    take: { takeId: 't1', startedAtMs: 100_000 },
    authorityFresh: true,
    commandChannelFresh: true,
    canStop: true,
    snapshotObservedAt: 0,
    serverClockOffsetMs: 0,
    ...extra,
  };
}

test('elapsed time is counted on Relay\'s clock, not this phone\'s', async () => {
  const ui = await recordingUi();
  ui.emit('relay-take-status', { lifecycle: 'recording' });
  // This phone runs 60 s fast: its 166 s is Relay's 106 s, 6 s into the Take.
  ui.clock.now = 166_000;
  ui.emit('relay-recording-state', state({ serverClockOffsetMs: -60_000 }));
  assert.equal(ui.status(), `● ${formatDuration(6_000)}`);
});

test('losing the Take status holds the time shown; it never steps back', async () => {
  const ui = await recordingUi();
  ui.emit('relay-take-status', { lifecycle: 'recording' });
  ui.clock.now = 104_000;
  ui.emit('relay-recording-state', state({ snapshotObservedAt: 101_000 }));
  assert.equal(ui.status(), `● ${formatDuration(4_000)}`);
  ui.emit('relay-recording-state', state({ authorityFresh: false, snapshotObservedAt: 101_000 }));
  assert.match(ui.status(), new RegExp(`^● ${formatDuration(4_000)} · `), 'held at 0:04, not the last status\'s 0:01');
});

test('a pressed Stop hides Stop and says the Take is being saved', async () => {
  const ui = await recordingUi();
  ui.emit('relay-take-status', { lifecycle: 'recording' });
  ui.clock.now = 104_000;
  ui.emit('relay-recording-state', state({ canStop: false, stopPending: true }));
  assert.equal(ui.nodes['#stop-recording'].hidden, true);
  assert.equal(ui.nodes['#stop-recording'].disabled, true);
  assert.equal(ui.status(), 'recording.finishing');
});
