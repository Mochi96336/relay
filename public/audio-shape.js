// A sound's shape for the transport's waveform (media-transport.js): the
// loudness (RMS, dBFS) of each equal slice, drawn on the recording's own
// range. A Take's come from the Relay (/takes/<id>/shape); a local file's
// are read here, on the phone.

/** The waveform's drawing box (viewBox units); bars stand on its middle. */
export const WAVE_WIDTH = 320;
export const WAVE_HEIGHT = 40;
const MIDDLE = WAVE_HEIGHT / 2;
/** Without a shape the transport is a plain line through the middle. */
export const WAVE_LINE = `M0 ${MIDDLE}H${WAVE_WIDTH}`;
/** The floor for a silent slice, as the Relay's (src/take-shape.ts). */
export const SHAPE_FLOOR_DB = -90;

/** A slice as quiet as the recording's quiet end stands this high, so the body still reads. */
const QUIET_LEVEL = 0.15;
/** Anything quieter than that (a true gap) shrinks toward a dot, not below this. */
const SILENT_LEVEL = 0.06;
/** The recording's range is stretched over at most this many dB... */
const MAX_RANGE_DB = 30;
/** ...and at least this many, so a flat recording is not blown up into noise. */
const MIN_RANGE_DB = 6;

/** Loudness (RMS, dBFS) of each of `bins` equal slices, over every channel. */
export function binLoudness(channels, bins) {
  const energy = new Array(bins).fill(0);
  const counts = new Array(bins).fill(0);
  const length = channels[0]?.length ?? 0;
  if (length > 0) {
    for (const samples of channels) {
      for (let i = 0; i < length; i += 1) {
        const bin = Math.min(bins - 1, Math.floor((i * bins) / length));
        energy[bin] += samples[i] * samples[i];
        counts[bin] += 1;
      }
    }
  }
  return energy.map((sum, bin) => {
    const meanSquare = counts[bin] > 0 ? sum / counts[bin] : 0;
    return meanSquare > 0 ? Math.max(SHAPE_FLOOR_DB, 10 * Math.log10(meanSquare)) : SHAPE_FLOOR_DB;
  });
}

function quantile(sorted, p) {
  return sorted[Math.floor(p * (sorted.length - 1))];
}

/**
 * Each slice's bar height 0..1 on this recording's own range: its loud end
 * (98th percentile) at the top, its quiet end (5th percentile, at most 30 dB
 * below) at a low bar. A song that plays under every phrase only moves a
 * few dB, so on a fixed scale every recording looked the same solid block.
 */
export function shapeLevels(rmsDb) {
  if (!Array.isArray(rmsDb) || rmsDb.length === 0) return [];
  const values = rmsDb.map((db) => (Number.isFinite(Number(db)) ? Number(db) : SHAPE_FLOOR_DB));
  const sorted = [...values].sort((a, b) => a - b);
  const top = quantile(sorted, 0.98);
  const bottom = Math.max(quantile(sorted, 0.05), top - MAX_RANGE_DB);
  const span = Math.max(MIN_RANGE_DB, top - bottom);
  return values.map((db) => Math.max(SILENT_LEVEL, Math.min(1, QUIET_LEVEL + (1 - QUIET_LEVEL) * (db - bottom) / span)));
}

/** The bars' path for `bars` bars across the box; each bar is the mean of the levels it covers. */
export function wavePath(levels, bars) {
  if (!Array.isArray(levels) || levels.length === 0 || !(bars > 0)) return WAVE_LINE;
  const pitch = WAVE_WIDTH / bars;
  let path = '';
  for (let bar = 0; bar < bars; bar += 1) {
    const from = Math.floor((bar * levels.length) / bars);
    const to = Math.max(from + 1, Math.floor(((bar + 1) * levels.length) / bars));
    let sum = 0;
    let count = 0;
    for (let i = from; i < to && i < levels.length; i += 1) {
      sum += Number(levels[i]) || 0;
      count += 1;
    }
    // A mean, not the loudest: a short gap between phrases still shows.
    const level = count > 0 ? sum / count : 0;
    const half = Math.max(0.75, level * (MIDDLE - 2));
    const x = ((bar + 0.5) * pitch).toFixed(1);
    path += `M${x} ${(MIDDLE - half).toFixed(1)}V${(MIDDLE + half).toFixed(1)}`;
  }
  return path;
}

/** Past this a file is not decoded for its shape: it plays with the plain line. */
const MAX_DECODE_BYTES = 80 * 1024 * 1024;

/**
 * A local file's loudness per slice, decoded once at a low rate: a 4-minute
 * song is about 8 MB of samples at 8 kHz, not the 90 MB of full rate. Null
 * when this browser cannot decode it here; the transport then keeps its line.
 */
export async function shapeFromFile(file, bins = 240) {
  const Offline = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
  if (!Offline || !file || file.size > MAX_DECODE_BYTES) return null;
  const data = await file.arrayBuffer();
  for (const rate of [8000, 22050, 44100]) {
    let context;
    try {
      context = new Offline(1, 1, rate);
    } catch {
      continue; // An older Safari refuses low rates.
    }
    try {
      const buffer = await new Promise((resolve, reject) => {
        // Decoded once, at the first rate this browser accepts: the call
        // takes the bytes over.
        const pending = context.decodeAudioData(data, resolve, reject);
        pending?.catch?.(reject);
      });
      const channels = [];
      for (let c = 0; c < buffer.numberOfChannels; c += 1) channels.push(buffer.getChannelData(c));
      return binLoudness(channels, bins);
    } catch {
      return null;
    }
  }
  return null;
}
