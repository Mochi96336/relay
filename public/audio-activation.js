/**
 * Which presses may start audio. A browser lets a page start sound only from
 * an input event that grants user activation (HTML: activation-triggering
 * input events): a key, a mouse button going down, and a finger or pen being
 * lifted. A finger touching down grants none, so a phone tap seen only at
 * pointerdown left the AudioContext suspended until a second tap.
 */
export const AUDIO_ACTIVATION_EVENTS = Object.freeze(['keydown', 'pointerdown', 'pointerup', 'touchend']);

/** One press reaches a page as both pointerup and touchend; act on it once. */
export const SAME_PRESS_MS = 600;

/**
 * Whether `event` is the moment a press grants activation. Where the browser
 * reports activation itself (`navigator.userActivation`), that has the last
 * word, so an event a browser does not count is never spent on a resume.
 */
export function grantsAudioActivation(event, userActivation = globalThis.navigator?.userActivation) {
  let byType;
  switch (event?.type) {
    case 'keydown': byType = event.key !== 'Escape'; break;
    case 'pointerdown': byType = event.pointerType === 'mouse'; break;
    case 'pointerup': byType = event.pointerType !== 'mouse'; break;
    case 'touchend': byType = true; break;
    default: byType = false;
  }
  if (!byType) return false;
  return typeof userActivation?.isActive === 'boolean' ? userActivation.isActive : true;
}
