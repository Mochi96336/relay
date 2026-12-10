const peopleMenu = document.querySelector('.people-menu');
const moreMenu = document.querySelector('#room-more');
const systemPanel = document.querySelector('#system-panel');
const openSystem = document.querySelector('#open-system');
const closeSystem = document.querySelector('#close-system');
const calibrateTiming = document.querySelector('#calibrate-timing');
const micLiveControl = document.querySelector('#mic-live-control');

function closeHeaderMenus(except = null) {
  for (const menu of [peopleMenu, moreMenu]) {
    if (menu && menu !== except) menu.open = false;
  }
}

function takeHistoryPanel() {
  return document.querySelector('#take-history-panel');
}

function closeTakeHistoryPanel() {
  const panel = takeHistoryPanel();
  if (panel?.open) panel.open = false;
}

// System covers the page: while it is open, the page under it takes no
// focus or presses (Tab cannot walk out of the sheet).
function setPageInert(inert) {
  for (const node of systemPanel?.parentElement?.children ?? []) {
    if (node === systemPanel || node.tagName === 'SCRIPT') continue;
    node.inert = inert;
  }
}

function closeSystemPanel(restoreFocus = true) {
  if (!systemPanel) return;
  systemPanel.open = false;
  setPageInert(false);
  if (!restoreFocus) return;
  // System opens from inside the More menu, which closed when System opened;
  // its button cannot take focus there, so the menu's own button does.
  const moreSummary = moreMenu?.querySelector(':scope > summary');
  const target = moreMenu && !moreMenu.open && moreMenu.contains(openSystem) ? moreSummary : openSystem;
  target?.focus({ preventScroll: true });
}

function revealSystem() {
  if (!systemPanel) return;
  closeTakeHistoryPanel();
  closeHeaderMenus();
  systemPanel.open = true;
  setPageInert(true);
  requestAnimationFrame(() => {
    closeSystem?.focus({ preventScroll: true });
  });
}

function revealTakeHistory() {
  const panel = takeHistoryPanel();
  if (!panel) return;
  closeSystemPanel(false);
  closeHeaderMenus();
  panel.open = true;
  requestAnimationFrame(() => {
    panel.querySelector('#close-take-history')?.focus({ preventScroll: true });
  });
}

peopleMenu?.addEventListener('toggle', () => {
  if (peopleMenu.open) closeHeaderMenus(peopleMenu);
});

moreMenu?.addEventListener('toggle', () => {
  if (moreMenu.open) closeHeaderMenus(moreMenu);
});

systemPanel?.addEventListener('toggle', () => {
  setPageInert(systemPanel.open);
  if (!systemPanel.open) return;
  closeTakeHistoryPanel();
  closeHeaderMenus();
});

// A press outside an open header menu closes it, as Escape does.
document.addEventListener('pointerdown', (event) => {
  for (const menu of [peopleMenu, moreMenu]) {
    if (menu?.open && !menu.contains(event.target)) menu.open = false;
  }
});

openSystem?.addEventListener('click', revealSystem);
window.addEventListener('relay-open-system', revealSystem);
window.addEventListener('relay-open-take-history', revealTakeHistory);
closeSystem?.addEventListener('click', () => closeSystemPanel(true));

systemPanel?.addEventListener('click', (event) => {
  if (event.target === systemPanel) closeSystemPanel(true);
});

function installCalibrationPresenter() {
  import('./calibration-ui.js').catch((error) => {
    console.error('Relay calibration presenter failed', error);
  });
}
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', installCalibrationPresenter, { once: true });
} else {
  installCalibrationPresenter();
}

calibrateTiming?.addEventListener('click', () => {
  if (moreMenu) moreMenu.open = false;
});

let primaryMicActive = false;
let secondaryMicActive = false;
// The Mic gain rail opens with the press (data-self-mic: this phone holds the
// Mic), its slider dim until the capture is running.
let primaryMicHeld = document.body.dataset.selfMic === 'live';
function updateMicControlOpen() {
  if (micLiveControl) micLiveControl.open = primaryMicHeld || primaryMicActive || secondaryMicActive;
}
if (typeof MutationObserver === 'function') {
  new MutationObserver(() => {
    const held = document.body.dataset.selfMic === 'live';
    if (held === primaryMicHeld) return;
    primaryMicHeld = held;
    updateMicControlOpen();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-self-mic'] });
}

// The song stage changes height only for this phone's own actions (taking or
// putting down its Mic, opening Change song); everything someone else causes
// is held still by the layout itself (live-ia.css). Ease those changes
// instead of snapping everything below them. The Mic sentence eases with the
// player: taking the Mic grows its title to the singer's size in the same
// moment the player slides in. Only the layout switch (data-self-mic) eases
// it; new words in the same layout are not a move.
function easeHeight(element, ownMove = () => true) {
  const EASE_MS = 200;
  const MIN_CHANGE_PX = 8;
  let settled = null;
  let easing = null;
  new ResizeObserver(() => {
    const own = ownMove();
    if (easing) return;
    const height = element.getBoundingClientRect().height;
    const from = settled;
    settled = height;
    // The first layout, and small changes, are not moves worth showing.
    if (from === null || Math.abs(height - from) < MIN_CHANGE_PX || !own) return;
    element.style.overflow = 'clip';
    easing = element.animate([{ height: `${from}px` }, { height: `${height}px` }], {
      duration: EASE_MS,
      easing: 'cubic-bezier(.2, .7, .2, 1)',
    });
    const done = () => {
      easing = null;
      element.style.overflow = '';
      settled = element.getBoundingClientRect().height;
    };
    easing.onfinish = done;
    easing.oncancel = done;
  }).observe(element);
}
if (typeof ResizeObserver === 'function' && typeof Element === 'function'
  && typeof Element.prototype.animate === 'function'
  && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
  const songStage = document.querySelector('.song-stage');
  const voiceCopy = document.querySelector('.performance-stage > .voice-copy');
  if (songStage) easeHeight(songStage);
  if (voiceCopy) {
    let layout = document.body.dataset.selfMic;
    easeHeight(voiceCopy, () => {
      const was = layout;
      layout = document.body.dataset.selfMic;
      return was !== layout;
    });
  }
}
window.addEventListener('relay-microphone-local-state', (event) => {
  primaryMicActive = event.detail?.active === true;
  updateMicControlOpen();
});
window.addEventListener('relay-choir-guest-state', (event) => {
  secondaryMicActive = event.detail?.enabled === true;
  updateMicControlOpen();
});
window.dispatchEvent(new Event('relay-request-choir-guest-state'));

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (peopleMenu?.open) {
    event.preventDefault();
    peopleMenu.open = false;
    peopleMenu.querySelector(':scope > summary')?.focus({ preventScroll: true });
    return;
  }
  if (moreMenu?.open) {
    event.preventDefault();
    moreMenu.open = false;
    moreMenu.querySelector(':scope > summary')?.focus({ preventScroll: true });
    return;
  }
  if (systemPanel?.open) {
    event.preventDefault();
    closeSystemPanel(true);
  }
});

moreMenu?.querySelectorAll('[data-relay-locale]').forEach((button) => {
  button.addEventListener('click', () => {
    moreMenu.open = false;
  });
});

for (const modulePath of [
  './mic-presence.js',
  './mic-menu.js',
  './people-ui.js',
]) {
  import(modulePath).catch((error) => {
    console.error(`Relay presenter failed: ${modulePath}`, error);
  });
}
