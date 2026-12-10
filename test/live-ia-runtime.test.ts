import assert from 'node:assert/strict';
import test from 'node:test';

type Listener = (event: any) => void;

let focused: FakeTarget | null = null;

class FakeTarget {
  open = false;
  hidden = false;
  inert = false;
  tagName = 'DIV';
  dataset: Record<string, string> = {};
  children: FakeTarget[] = [];
  parentElement: FakeTarget | null = null;
  scopedSummary: FakeTarget | null = null;
  private listeners = new Map<string, Listener[]>();

  addEventListener(type: string, listener: Listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: Listener) {
    const listeners = this.listeners.get(type) ?? [];
    this.listeners.set(type, listeners.filter((candidate) => candidate !== listener));
  }

  dispatch(type: string, detail: Record<string, unknown> = {}) {
    const event = { type, target: detail.target ?? this, detail, key: detail.key, preventDefault() {} };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  click() {
    this.dispatch('click');
  }

  append(...nodes: FakeTarget[]) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
    return this;
  }

  contains(node: unknown): boolean {
    return node === this || this.children.some((child) => child.contains(node));
  }

  /** A real browser refuses focus inside inert content or a closed details. */
  focus() {
    for (let node: FakeTarget | null = this; node; node = node.parentElement) {
      if (node.inert) return;
      const closedDetails = node.parentElement && node.parentElement.scopedSummary
        && node !== node.parentElement.scopedSummary && !node.parentElement.open;
      if (closedDetails) return;
    }
    focused = this;
  }

  removeAttribute() {}
  querySelector(selector: string): FakeTarget | null {
    return selector === ':scope > summary' ? this.scopedSummary : null;
  }
  querySelectorAll(_selector: string): FakeTarget[] { return []; }
}

class FakeDocument extends FakeTarget {
  body = { dataset: {} as Record<string, string> };
  nodes = new Map<string, FakeTarget>();

  override querySelector(selector: string): FakeTarget | null {
    return this.nodes.get(selector) ?? null;
  }
}

class FakeWindow extends FakeTarget {
  dispatchEvent(event: Event) {
    this.dispatch(event.type, (event as CustomEvent).detail);
    return true;
  }
}

async function withLiveIa(setup: (document: FakeDocument) => void, run: (window: FakeWindow, document: FakeDocument) => Promise<void> | void) {
  const document = new FakeDocument();
  const window = new FakeWindow();
  setup(document);
  const globals = globalThis as any;
  const previous = {
    document: globals.document,
    window: globals.window,
    requestAnimationFrame: globals.requestAnimationFrame,
  };
  globals.document = document;
  globals.window = window;
  globals.requestAnimationFrame = (callback: (timestamp: number) => void) => {
    callback(0);
    return 1;
  };
  try {
    const moduleUrl = new URL('../public/live-ia.js', import.meta.url);
    moduleUrl.searchParams.set('runtime-test', `${Date.now()}-${Math.random()}`);
    await import(moduleUrl.href);
    await run(window, document);
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    globals.document = previous.document;
    globals.window = previous.window;
    globals.requestAnimationFrame = previous.requestAnimationFrame;
  }
}

/** The Live page as live-ia.js sees it: a header with People and More, the stage, and System. */
function livePage(document: FakeDocument) {
  const shell = new FakeTarget();
  const header = new FakeTarget();
  const peopleMenu = new FakeTarget();
  const peopleSummary = new FakeTarget();
  const moreMenu = new FakeTarget();
  const moreSummary = new FakeTarget();
  const openSystem = new FakeTarget();
  const stage = new FakeTarget();
  const systemPanel = new FakeTarget();
  const closeSystem = new FakeTarget();
  peopleMenu.scopedSummary = peopleSummary;
  peopleMenu.append(peopleSummary);
  moreMenu.scopedSummary = moreSummary;
  moreMenu.append(moreSummary, openSystem);
  header.append(peopleMenu, moreMenu);
  systemPanel.append(closeSystem);
  shell.append(header, stage, systemPanel);
  for (const [selector, node] of Object.entries({
    '.people-menu': peopleMenu,
    '#room-more': moreMenu,
    '#open-system': openSystem,
    '#close-system': closeSystem,
    '#system-panel': systemPanel,
  })) document.nodes.set(selector, node);
  return { header, peopleMenu, moreMenu, moreSummary, openSystem, stage, systemPanel, closeSystem };
}

test('System holds the page inert while open, and Done gives focus back to More', async () => {
  let page!: ReturnType<typeof livePage>;
  await withLiveIa((document) => { page = livePage(document); }, () => {
    page.moreMenu.open = true;
    page.openSystem.click();
    assert.equal(page.systemPanel.open, true);
    assert.equal(page.moreMenu.open, false);
    assert.equal(focused, page.closeSystem);
    assert.equal(page.header.inert, true, 'Shift+Tab cannot leave the sheet for the page under it');
    assert.equal(page.stage.inert, true);
    assert.equal(page.systemPanel.inert, false);

    page.closeSystem.click();
    assert.equal(page.systemPanel.open, false);
    assert.equal(page.header.inert, false);
    assert.equal(page.stage.inert, false);
    assert.equal(focused, page.moreSummary, 'System\'s own button is inside the closed menu');
  });
});

test('a press outside an open header menu closes it; a press inside does not', async () => {
  let page!: ReturnType<typeof livePage>;
  await withLiveIa((document) => { page = livePage(document); }, (_window, document) => {
    page.moreMenu.open = true;
    document.dispatch('pointerdown', { target: page.openSystem });
    assert.equal(page.moreMenu.open, true);
    document.dispatch('pointerdown', { target: page.stage });
    assert.equal(page.moreMenu.open, false);

    page.peopleMenu.open = true;
    document.dispatch('pointerdown', { target: page.stage });
    assert.equal(page.peopleMenu.open, false);
  });
});

test('System click opens the secondary sheet at runtime', async () => {
  const document = new FakeDocument();
  const window = new FakeWindow();
  const openSystem = new FakeTarget();
  const closeSystem = new FakeTarget();
  const systemPanel = new FakeTarget();
  const moreMenu = new FakeTarget();
  moreMenu.open = true;

  document.nodes.set('#open-system', openSystem);
  document.nodes.set('#close-system', closeSystem);
  document.nodes.set('#system-panel', systemPanel);
  document.nodes.set('#room-more', moreMenu);
  const micControl = new FakeTarget();
  document.nodes.set('#mic-live-control', micControl);

  const globals = globalThis as any;
  const previous = {
    document: globals.document,
    window: globals.window,
    requestAnimationFrame: globals.requestAnimationFrame,
  };

  globals.document = document;
  globals.window = window;
  globals.requestAnimationFrame = (callback: (timestamp: number) => void) => {
    callback(0);
    return 1;
  };

  try {
    const moduleUrl = new URL('../public/live-ia.js', import.meta.url);
    moduleUrl.searchParams.set('runtime-test', `${Date.now()}-${Math.random()}`);
    await import(moduleUrl.href);

    window.dispatch('relay-choir-guest-state', { enabled: true });
    assert.equal(micControl.open, true);
    window.dispatch('relay-microphone-local-state', { active: false });
    assert.equal(micControl.open, true, 'B keeps the shared Mic rail open');
    window.dispatch('relay-choir-guest-state', { enabled: false });
    assert.equal(micControl.open, false);
    window.dispatch('relay-microphone-local-state', { active: true });
    assert.equal(micControl.open, true);
    assert.equal(systemPanel.open, false);
    openSystem.click();
    assert.equal(systemPanel.open, true);
    assert.equal(moreMenu.open, false);

    closeSystem.click();
    assert.equal(systemPanel.open, false);

    // Give contained optional presenter imports a chance to settle while the
    // fake browser globals are still installed. They intentionally find no UI
    // roots in this harness and therefore cannot affect secondary navigation.
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    globals.document = previous.document;
    globals.window = previous.window;
    globals.requestAnimationFrame = previous.requestAnimationFrame;
  }
});
