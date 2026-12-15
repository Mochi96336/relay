/**
 * What Relay changed in the sound by itself, in the order the sound passes
 * through it: the gain each stage applies now, and what it did over the song.
 *
 * Input: /statusz; audio.adjustments is the server's own record
 * (sound-adjustments.ts). A stage that is switched off has no row.
 */

import { diagnosticsTranslator } from './diagnostics-copy.js';
import { finite, row, signedDb, signedNumber } from './diagnostics-rows.js';

const english = diagnosticsTranslator('en');
const STAGES = ['voiceTrim', 'voiceDynamics', 'voiceLimiter', 'song', 'output'];

/** One stage: its gain now, what it is for, and what else is known of it. Null while it is off. */
export function adjustmentRow(key, nowDb, more, t = english) {
  const db = finite(nowDb);
  if (db === null) return null;
  return row(`adjust-${key}`, t(`diag.adjust.${key}`), signedDb(db),
    [t(`diag.adjust.${key}.note`), more].filter(Boolean).join(t('diag.sentenceGap')));
}

function percent(share) {
  return Math.round((finite(share) ?? 0) * 100);
}

function rangeNote(record, key, t) {
  const range = record.ranges?.[key];
  if (!range) return '';
  const scope = record.withSong ? 'song' : 'turn';
  const vars = { low: signedNumber(range.lowDb), high: signedNumber(range.highDb), usual: signedNumber(range.usualDb) };
  const text = t(range.lowDb === range.highDb ? `diag.adjust.same.${scope}` : `diag.adjust.range.${scope}`, vars);
  return key === 'voiceLimiter'
    ? `${text}${t('diag.sentenceGap')}${t('diag.adjust.heavy', { percent: percent(record.heavyLimitShare) })}`
    : text;
}

/** The stages at work on the voice being sung now; one row saying nobody sings otherwise. */
export function describeAdjustments({ statusz } = {}, t = english) {
  const adjustments = statusz?.audio?.adjustments;
  const label = t('diag.adjust.now');
  if (!adjustments) return [row('adjust-now', label, t('diag.unknown'))];
  const { current } = adjustments;
  if (!current) return [row('adjust-now', label, t('diag.adjust.idle'))];
  return STAGES.map((key) => adjustmentRow(key, current.nowDb?.[key], rangeNote(current, key, t), t)).filter(Boolean);
}

/**
 * Songs already over, newest first. The slow gains are what a person would
 * have set by hand, so they are the value; the fast ones are the note.
 */
export function describePastAdjustments({ statusz } = {}, t = english, clock = hourMinute) {
  const recent = statusz?.audio?.adjustments?.recent;
  if (!Array.isArray(recent)) return [];
  return recent.map((record) => {
    const slow = ['voiceTrim', 'song', 'output']
      .filter((key) => record.ranges?.[key])
      .map((key) => `${t(`diag.adjust.${key}`)} ${signedNumber(record.ranges[key].usualDb)}`);
    const { voiceDynamics: dynamics, voiceLimiter: limiter } = record.ranges ?? {};
    const notes = [];
    if (dynamics) {
      notes.push(t('diag.adjust.past.dynamics', { low: signedNumber(dynamics.lowDb), high: signedNumber(dynamics.highDb) }));
    }
    if (limiter) {
      notes.push(t('diag.adjust.past.limiter', { low: signedNumber(limiter.lowDb), percent: percent(record.heavyLimitShare) }));
    }
    return row(`adjust-past-${record.startedAtMs}`,
      `${clock(record.startedAtMs)}–${clock(record.endedAtMs)}`,
      slow.length > 0 ? `${slow.join(' · ')}\u00a0dB` : t('diag.unknown'),
      notes.join(t('diag.sentenceGap')));
  });
}

function hourMinute(ms) {
  const at = new Date(ms);
  return [at.getHours(), at.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
}
