// A sound's shape for the transport's waveform (media-transport.js): peaks
// are the loudest sample of each equal slice, 0..1. A Take's come from the
// Relay (/takes/<id>/peaks); a local file's are read here, on the phone.

/** The waveform's drawing box (viewBox units); bars stand on its middle. */
export const WAVE_WIDTH = 320;
export const WAVE_HEIGHT = 40;
const MIDDLE = WAVE_HEIGHT / 2;
/** Without peaks the transport is a plain line through the middle. */
export const WAVE_LINE = `M0 ${MIDDLE}H${WAVE_WIDTH}`;
/** The quietest level drawn above the floor, in dB below full scale. */
const RANGE_DB = 42;

/** Loudest absolute sample of each of `bins` equal slices, over every channel. */
export function binPeaks(channels, bins) {
  const peaks = new Array(bins).fill(0);
  const length = channels[0]?.length ?? 0;
  if (length === 0) return peaks;
  for (const samples of channels) {
    for (let i = 0; i < length; i += 1) {
      const bin = Math.min(bins - 1, Math.floor((i * bins) / length));
      const level = Math.abs(samples[i]);
      if (level > peaks[bin]) peaks[bin] = level;
    }
  }
  return peaks.map((peak) => Math.min(1, peak));
}

/** A peak as a bar height 0..1, on a dB scale: a quiet voice still has a shape. */
export function peakLevel(peak) {
  if (!(peak > 0)) return 0;
  const db = 20 * Math.log10(Math.min(1, peak));
  return Math.max(0, Math.min(1, (db + RANGE_DB) / RANGE_DB));
}

/** The bars' path for `bars` bars across the box, from any number of peaks. */
export function wavePath(peaks, bars) {
  if (!Array.isArray(peaks) || peaks.length === 0 || !(bars > 0)) return WAVE_LINE;
  const pitch = WAVE_WIDTH / bars;
  let path = '';
  for (let bar = 0; bar < bars; bar += 1) {
    const from = Math.floor((bar * peaks.length) / bars);
    const to = Math.max(from + 1, Math.floor(((bar + 1) * peaks.length) / bars));
    let peak = 0;
    for (let i = from; i < to && i < peaks.length; i += 1) peak = Math.max(peak, Number(peaks[i]) || 0);
    // Silence still draws a dot, so the line reads as one recording.
    const half = Math.max(0.75, peakLevel(peak) * (MIDDLE - 2));
    const x = ((bar + 0.5) * pitch).toFixed(1);
    path += `M${x} ${(MIDDLE - half).toFixed(1)}V${(MIDDLE + half).toFixed(1)}`;
  }
  return path;
}

/** Past this a file is not decoded for its shape: it plays with the plain line. */
const MAX_DECODE_BYTES = 80 * 1024 * 1024;

/**
 * A local file's peaks, decoded once at a low rate: a 4-minute song is about
 * 8 MB of samples at 8 kHz, not the 90 MB of full rate. Null when this
 * browser cannot decode it here; the transport then keeps its line.
 */
export async function peaksFromFile(file, bins = 240) {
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
      return binPeaks(channels, bins);
    } catch {
      return null;
    }
  }
  return null;
}
