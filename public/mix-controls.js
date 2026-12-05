import { MIC_GAIN_KEY, storeNumber, storedNumber } from './device-preferences.js';

// The singer's mix controls on the Mic page: what the sliders show, and the
// values the Relay last confirmed. Primary changes go through the publisher
// session in app.js; a joined second singer changes its own gain.

const micGain = document.querySelector('#mic-gain');
const micGainValue = document.querySelector('#mic-gain-value');

const SLIDER_HOLD_MS = 2000;
export const FIXED_SONG_LEVEL = 100;

let secondaryActive = false;
let primaryActionable = false;
let secondaryGainTimer = null;
let secondaryGainSentAtMs = Number.NEGATIVE_INFINITY;

let lastKnownControlSnapshot = {
  micGainDb: Number(micGain.value) || 24,
  // The vocal timing the Relay last reported. The Mic page has no control for
  // it; it is part of the confirmed snapshot command authority reads.
  vocalFineTuneMs: 0,
};

export function lastKnownControls() {
  return lastKnownControlSnapshot;
}

export function signed(value, suffix) {
  const number = Number(value);
  return `${number > 0 ? '+' : ''}${number}${suffix}`;
}

// Server broadcasts echo every mix change back to every client. Without this an
// incoming echo rewrites the slider the user is still dragging.
const sliderTouchedAt = new WeakMap();

function markSliderTouched(element) {
  sliderTouchedAt.set(element, performance.now());
}

function sliderIsBusy(element) {
  if (document.activeElement === element) return true;
  const touchedAt = sliderTouchedAt.get(element);
  return touchedAt !== undefined && performance.now() - touchedAt < SLIDER_HOLD_MS;
}

// A confirmation held back while the slider was busy is drawn once it is
// not: on leaving it, after the hold, if the Relay has since said otherwise.
// A value the hand set after the last confirmation is still on its way (a
// slow connection can take longer than the hold); it is not drawn over.
let settleTimer = null;
let confirmedAtMs = Number.NEGATIVE_INFINITY;

function settleWhenIdle() {
  clearTimeout(settleTimer);
  const touchedAt = sliderTouchedAt.get(micGain);
  const waitMs = touchedAt === undefined ? 0 : Math.max(0, SLIDER_HOLD_MS - (performance.now() - touchedAt));
  settleTimer = setTimeout(() => {
    settleTimer = null;
    if (secondaryActive || sliderIsBusy(micGain)) return;
    if ((sliderTouchedAt.get(micGain) ?? Number.NEGATIVE_INFINITY) > confirmedAtMs) return;
    if (Number(micGain.value) === lastKnownControlSnapshot.micGainDb) return;
    showMicGain(lastKnownControlSnapshot.micGainDb);
    updateMixLabels();
  }, waitMs);
}

// The slider set from a confirmed or restored value rather than by the hand:
// no input event fires, so say so for anything applying the gain itself
// (local file mode mixes the voice on this phone).
function showMicGain(value) {
  micGain.value = String(value);
  window.dispatchEvent(new Event('relay-mic-gain-shown'));
}

export function updateMixLabels() {
  micGainValue.value = signed(micGain.value, ' dB');
}

export function micGainDb() {
  return Number(micGain.value);
}

export function restoreLastKnownControl(command = null) {
  if (!secondaryActive && (command === null || command === 'set-mix')) {
    showMicGain(lastKnownControlSnapshot.micGainDb);
    updateMixLabels();
  }
}

/** A `mix-settings` from the Relay. Returns whether it carried a Mic gain. */
export function acceptMixSettings(message) {
  const nextGain = Number(message.micGainDb ?? 24);
  const accepted = Number.isFinite(nextGain);
  if (accepted) {
    confirmedAtMs = performance.now();
    lastKnownControlSnapshot = {
      ...lastKnownControlSnapshot,
      micGainDb: nextGain,
    };
    if (!secondaryActive) {
      if (sliderIsBusy(micGain)) settleWhenIdle();
      else showMicGain(nextGain);
    }
  }
  updateMixLabels();
  return accepted;
}

/** A `source-status` from the Relay. Returns whether it carried a vocal timing. */
export function acceptVocalFineTune(message) {
  const nextFineTune = Number(message.vocalFineTuneMs);
  if (!Number.isFinite(nextFineTune)) return false;
  lastKnownControlSnapshot = {
    ...lastKnownControlSnapshot,
    vocalFineTuneMs: nextFineTune,
  };
  return true;
}

export function setSingerControlsEnabled(actionable) {
  primaryActionable = actionable;
  micGain.disabled = !(secondaryActive || primaryActionable);
}

/** Routes the shared Mic slider to the microphone held on this device. */
export function listenForSingerInput({ onMix }) {
  micGain.addEventListener('input', () => {
    markSliderTouched(micGain);
    if (secondaryActive) {
      updateMixLabels();
      storeNumber(MIC_GAIN_KEY, micGainDb());
      const waitMs = 100 - (performance.now() - secondaryGainSentAtMs);
      if (waitMs <= 0) sendSecondaryGain();
      else if (!secondaryGainTimer) secondaryGainTimer = setTimeout(sendSecondaryGain, waitMs);
    } else onMix();
  });
  micGain.addEventListener('change', () => {
    markSliderTouched(micGain);
    if (secondaryActive) sendSecondaryGain();
  });
  micGain.addEventListener('blur', () => {
    if (!secondaryActive) settleWhenIdle();
  });
}

// The single Mic rail follows the microphone held on this device. Room mix
// broadcasts still update the primary snapshot without replacing B's gain.
function sendSecondaryGain() {
  clearTimeout(secondaryGainTimer);
  secondaryGainTimer = null;
  if (!secondaryActive) return;
  storeNumber(MIC_GAIN_KEY, micGainDb());
  secondaryGainSentAtMs = performance.now();
  window.dispatchEvent(new CustomEvent('relay-choir-command', {
    detail: { type: 'choir-secondary-gain', micGainDb: micGainDb() },
  }));
}
window.addEventListener('relay-choir-guest-state', (event) => {
  const enabled = event.detail?.enabled === true;
  if (enabled === secondaryActive) return;
  secondaryActive = enabled;
  clearTimeout(secondaryGainTimer);
  secondaryGainTimer = null;
  showMicGain(enabled
    ? storedNumber(MIC_GAIN_KEY, 0, 40) ?? 24
    : lastKnownControlSnapshot.micGainDb);
  updateMixLabels();
  setSingerControlsEnabled(primaryActionable);
});
window.dispatchEvent(new Event('relay-request-choir-guest-state'));
