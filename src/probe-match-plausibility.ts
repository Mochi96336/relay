import type { ProbeTarget } from './probe-lifecycle.js';

/**
 * A Mic probe match this strong is the chime: in the 23 results at or above it
 * in the journal from 2026-10-28 to 2026-11-14, every latency was 135-310 ms.
 * It still has to land where a chime can: a page can play one late, as the
 * Robot's did, and then the delay is the page's and not the path's.
 */
export const PROBE_STRONG_CORRELATION = 0.7;

/**
 * Where a Mic probe can be heard: the page's output and input buffers, the
 * speaker and the air, on top of the timing estimate. Phones and desk mics
 * measured 135-310 ms; Bluetooth adds more.
 */
export const MIC_PROBE_LATENCY_RANGE_MS = Object.freeze({ min: 80, max: 800 });

/**
 * The latest the Robot's chime can arrive. It goes from the Robot page to its
 * capture on one machine: 122 of the 123 in the month to 2026-12-12 took 55 to
 * 200 ms. The other took 2165 ms at a correlation of 0.995: the page had played
 * the chime two seconds late. That delay is the page's, not the Song's, and
 * taken as the path it asks for the voice two seconds from the Song.
 */
export const ROBOT_PROBE_MAX_LATENCY_MS = 500;

/**
 * Why a probe match that passed the correlation threshold is still not a
 * measurement, or null when it is.
 *
 * The search window (several seconds) holds
 * chance peaks from voice, breath and the song. Below 0.5 only about one
 * result in five fell in a plausible latency, which is what chance gives. On
 * 2026-11-14 two such peaks passed the 0.5 threshold and were applied: 0.584 at
 * 40 ms left one singer 104 ms off for a whole song, and 0.518 at 1485 ms asked
 * for an advance the mix could not give. A match therefore also has to land at
 * a latency a probe can have. The Robot leg is a direct capture of the
 * Robot's output and always strongly matched, so only an early or late one is refused.
 */
export function implausibleProbeMatch(target: ProbeTarget, correlation: number, latencyMs: number) {
  if (target === 'backing') {
    return latencyMs >= 0 && latencyMs <= ROBOT_PROBE_MAX_LATENCY_MS ? null
      : `the Robot's chime arrived after ${latencyMs.toFixed(0)} ms (from 0 to ${ROBOT_PROBE_MAX_LATENCY_MS} ms)`;
  }
  const { min, max } = MIC_PROBE_LATENCY_RANGE_MS;
  if (latencyMs >= min && latencyMs <= max) return null;
  return `match (correlation ${correlation.toFixed(3)}) at implausible latency ${latencyMs.toFixed(0)} ms (outside ${min}-${max} ms)`;
}

/**
 * Each note has to come in at least this much louder than its pitch was just
 * before (see `weakestNoteStart`). In 726 windows of voices and songs from real
 * Takes, the five chance matches a chime could have had were all under 1.2;
 * of 700 chimes mixed into them and matched at 0.5 or better, 6 were.
 */
export const MIN_NOTE_START = 1.2;

/** A Mic probe match under the correlation threshold, kept to compare with the next attempt. */
export type WeakMicMatch = { correlation: number; latencyMs: number };

/** Under this a match is noise: agreement between two of them says nothing. */
const AGREEING_MIN_CORRELATION = 0.25;
/** Two attempts of one Mic, timed separately, land this close. */
const AGREEING_WITHIN_MS = 50;
/** Every Mic measured from 2026-11-12 to 2026-12-12 was within 115-325 ms. */
const AGREEING_LATENCY_RANGE_MS = Object.freeze({ min: MIC_PROBE_LATENCY_RANGE_MS.min, max: 400 });

/**
 * Whether two weak matches of one Mic, from separate probes, are the chime
 * after all. A chance peak can be anywhere in a search window of several
 * seconds, so two of them rarely land together where a probe can be heard.
 *
 * In the month to 2026-12-12, 4 of 47 runs that failed every attempt had such
 * a pair, where pairing attempts of different runs gives 0.8. On 2026-12-12 a
 * laptop Mic heard 265/310 ms and 275/265 ms, was rejected both times, and
 * measured 300 ms when it passed; those songs had their voice about 150 ms off.
 */
export function weakMicMatchesAgree(first: WeakMicMatch, second: WeakMicMatch) {
  const { min, max } = AGREEING_LATENCY_RANGE_MS;
  return [first, second].every(({ correlation, latencyMs }) => (
    correlation >= AGREEING_MIN_CORRELATION && latencyMs >= min && latencyMs <= max
  )) && Math.abs(first.latencyMs - second.latencyMs) <= AGREEING_WITHIN_MS;
}

/**
 * Whether a Mic probe found in a window that lost audio is still a measurement.
 *
 * A phone that drops a few hundred milliseconds rarely drops the chime itself,
 * and the timeline keeps the rest of the window where it was. A chime that lost
 * a part can still match, at the wrong place, so all of it has to be there.
 */
export function probeFoundDespiteGap(match: { correlation: number; latencyMs: number; gapSamplesInChime: number }) {
  const { min, max } = MIC_PROBE_LATENCY_RANGE_MS;
  return match.gapSamplesInChime === 0 && match.correlation >= PROBE_STRONG_CORRELATION
    && match.latencyMs >= min && match.latencyMs <= max;
}
