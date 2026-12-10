// Names and titles that Relay shows inside its own sentences ("{name}'s Mic
// will stop"), in the people list and in Take history. Shared by the server,
// which decides what is stored and broadcast, and the pages, which trim what
// is typed the same way.

// C0/C1 controls read as a space.
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;
// Bidi embeddings, overrides and isolates are dropped: one U+202E in a name
// reversed the rest of the sentence it was shown in. The marks (LRM, RLM,
// ALM) stay; they only settle the direction of the characters beside them.
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/g;
// A letter, digit, symbol (emoji included) or punctuation: something a
// person can see. Zero-width spaces or a lone variation selector are not.
const VISIBLE = /[\p{L}\p{N}\p{S}\p{P}]/u;

const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

/** Whole user-perceived characters (a flag, a family emoji, a letter with its accents). */
export function graphemes(value) {
  if (segmenter) return Array.from(segmenter.segment(value), (part) => part.segment);
  return Array.from(value);
}

/**
 * At most `maxGraphemes` whole characters and `maxUnits` UTF-16 units:
 * never half a flag or a lone surrogate, and a pile of combining marks on
 * one character cannot make it arbitrarily long.
 */
export function limitDisplayText(value, maxGraphemes, maxUnits) {
  let result = '';
  let count = 0;
  for (const part of graphemes(value)) {
    if (count >= maxGraphemes || result.length + part.length > maxUnits) break;
    result += part;
    count += 1;
  }
  return result;
}

/** Controls out, runs of whitespace as one space, trimmed, limited, trimmed again. */
export function normalizeDisplayText(value, maxGraphemes, maxUnits) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(BIDI_CONTROLS, '').replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim();
  const limited = limitDisplayText(cleaned, maxGraphemes, maxUnits).trim();
  return VISIBLE.test(limited) ? limited : null;
}

export const NICKNAME_MAX_GRAPHEMES = 32;
export const NICKNAME_MAX_UNITS = 64;

/** A participant's name, or null when nothing visible is left of it. */
export function normalizeNickname(value) {
  return normalizeDisplayText(value, NICKNAME_MAX_GRAPHEMES, NICKNAME_MAX_UNITS);
}

/** The first whole character, upper-cased only when that keeps it one character. */
export function displayInitial(value) {
  const first = typeof value === 'string' ? graphemes(value.trim())[0] : undefined;
  if (!first) return null;
  const upper = first.toLocaleUpperCase();
  return graphemes(upper).length === 1 ? upper : first;
}
