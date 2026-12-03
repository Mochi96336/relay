#!/usr/bin/env node
/**
 * Offline trial of "the song follows the voice" on a recorded Take's stems.
 *
 *   node scripts/balance-sim.mjs <takeId> [--dir takes] [--target-db 4]
 *     [--max-cut-db 12] [--max-boost-db 6] [--rate-db 1] [--offset-db -4]
 *     [--no-predict] [--out-dir .] [--timeline] [--suffix followed]
 *     [--presence-cut-db 0] [--voice-comp-ratio 1] [--match-loudness]
 *
 * Writes `<takeId>.original.wav` (the stems summed, as the room heard it) and
 * `<takeId>.followed.wav` (the same voice over a song whose gain follows it),
 * and prints how the balance and the song gain moved, per song.
 *
 * The controller:
 * - At each song change, a predicted start: the song's loudness from YouTube
 *   (what the Robot plays after YouTube's own normalization, plus a fixed
 *   offset for the capture path), against the singer's voice as heard so far
 *   in this Take (the stand-in for a voice remembered per device).
 * - While the voice sings over the song, the song gain moves at most
 *   `--rate-db` per second toward voice minus `--target-db`.
 * - While the voice does not sing, the gain holds: an instrumental keeps the
 *   level the song had under the voice.
 * Singing is judged against the voice's own noise floor, not a fixed level.
 *
 * Two optional treatments for a voice that is loud enough but still covered:
 * - `--presence-cut-db`: while the voice sings, the song is dipped by that
 *   much around 2.5 kHz, where a voice's consonants and a dense master meet.
 * - `--voice-comp-ratio`: the voice is compressed above -30 dBFS RMS before
 *   anything is measured, so quiet words sit closer to loud ones.
 * `--match-loudness` brings the result back to the original's integrated
 * loudness, so a song that made room for the voice does not take the room
 * down with it.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { IntegratedLoudness, LoudnessMeter } from '../shared/loudness-meter.js';

const YOUTUBE_TARGET_LKFS = -14;
/** The song's share in today's mix: 0.65 song gain and the two-source summing headroom. */
const STEM_UNDER_SOURCE_DB = 20 * Math.log10(0.65) + 20 * Math.log10(1 / (10 ** (-1 / 20) + 0.65));
/** Where today's mix puts a song at YouTube's -14 under a singer: the prediction's fallback level. */
const REFERENCE_BACKING_STEM_LUFS = YOUTUBE_TARGET_LKFS - 4 + STEM_UNDER_SOURCE_DB;
const BLOCK_SECONDS = 0.1;
const SINGING_ABOVE_FLOOR_DB = 10;
const FLOOR_RISE_DB_PER_BLOCK = 0.05;
const SETTLE_BLOCKS_AFTER_SONG_CHANGE = 30;

function parseArgs(argv) {
  const o = {
    dir: 'takes', targetDb: 4, maxCutDb: 12, maxBoostDb: 6, rateDb: 1, offsetDb: -4,
    predict: true, outDir: '.', timeline: false, takeId: null,
    suffix: 'followed', presenceCutDb: 0, voiceCompRatio: 1, matchLoudness: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dir') o.dir = argv[++i];
    else if (a === '--target-db') o.targetDb = Number(argv[++i]);
    else if (a === '--max-cut-db') o.maxCutDb = Number(argv[++i]);
    else if (a === '--max-boost-db') o.maxBoostDb = Number(argv[++i]);
    else if (a === '--rate-db') o.rateDb = Number(argv[++i]);
    else if (a === '--offset-db') o.offsetDb = Number(argv[++i]);
    else if (a === '--no-predict') o.predict = false;
    else if (a === '--out-dir') o.outDir = argv[++i];
    else if (a === '--timeline') o.timeline = true;
    else if (a === '--suffix') o.suffix = argv[++i];
    else if (a === '--presence-cut-db') o.presenceCutDb = Number(argv[++i]);
    else if (a === '--voice-comp-ratio') o.voiceCompRatio = Number(argv[++i]);
    else if (a === '--match-loudness') o.matchLoudness = true;
    else o.takeId = a;
  }
  if (!o.takeId) throw new Error('usage: balance-sim.mjs <takeId> [options]');
  return o;
}

function readWav(file) {
  const buffer = readFileSync(file);
  let offset = 12;
  let sampleRate = 48_000;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const length = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') sampleRate = buffer.readUInt32LE(offset + 12);
    if (id === 'data') {
      const pcm = buffer.subarray(offset + 8, offset + 8 + length);
      return { sampleRate, samples: new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2)) };
    }
    offset += 8 + length + (length & 1);
  }
  throw new Error(`${file}: no data chunk`);
}

function writeWav(file, sampleRate, samples) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]));
}

const CACHE = path.join(homedir(), '.cache', 'relay', 'youtube-loudness.json');

/** YouTube's own measurement of a video, from its watch page; cached. Null when unreadable. */
async function youtubeLoudness(videoId) {
  let cache = {};
  try { cache = JSON.parse(readFileSync(CACHE, 'utf8')); } catch {}
  if (videoId in cache) return cache[videoId];
  let value = null;
  try {
    const response = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        'Accept-Language': 'en-US',
      },
      signal: AbortSignal.timeout(15_000),
    });
    const html = await response.text();
    const match = /"trackAbsoluteLoudnessLkfs":(-?[0-9.]+)/.exec(html);
    value = match ? Number(match[1]) : null;
  } catch {}
  cache[videoId] = value;
  mkdirSync(path.dirname(CACHE), { recursive: true });
  writeFileSync(CACHE, JSON.stringify(cache, null, 2));
  return value;
}

const fmt = (v, w = 6) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(1)).padStart(w);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lufsOf = (meanSquares) => {
  const finite = meanSquares.filter((m) => m > 0);
  if (finite.length === 0) return null;
  return -0.691 + 10 * Math.log10(finite.reduce((s, m) => s + m, 0) / finite.length);
};
function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function integratedLufs(samples, sampleRate) {
  const meter = new LoudnessMeter(sampleRate);
  const integrated = new IntegratedLoudness();
  for (let i = 0; i < samples.length; i += 1) {
    if (meter.push(samples[i] / 32768)) integrated.add(meter.momentaryMeanSquare);
  }
  return integrated.lufs;
}

/**
 * Feed-forward RMS compressor above -30 dBFS; 10 ms attack, 150 ms release.
 * Made up to the input's integrated loudness, so it changes the voice's
 * dynamics and not its level.
 */
function compress(samples, sampleRate, ratio) {
  if (ratio <= 1) return samples;
  const out = new Float64Array(samples.length);
  const thresholdDb = -30;
  const attack = Math.exp(-1 / (0.010 * sampleRate));
  const release = Math.exp(-1 / (0.150 * sampleRate));
  let power = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i] / 32768;
    const p = x * x;
    power = p > power ? attack * power + (1 - attack) * p : release * power + (1 - release) * p;
    const levelDb = 10 * Math.log10(power + 1e-12);
    const over = levelDb - thresholdDb;
    const gainDb = over > 0 ? -over * (1 - 1 / ratio) : 0;
    out[i] = x * 10 ** (gainDb / 20);
  }
  const compressed = Int16Array.from(out, (v) => clamp(Math.round(v * 32768), -32768, 32767));
  const makeup = 10 ** (((integratedLufs(samples, sampleRate) ?? 0) - (integratedLufs(compressed, sampleRate) ?? 0)) / 20);
  return Int16Array.from(out, (v) => clamp(Math.round(v * makeup * 32768), -32768, 32767));
}

/** RBJ band-pass (0 dB peak) at 2.5 kHz, Q 0.8: the presence band a dip removes. */
function presenceBand(sampleRate) {
  const w0 = (2 * Math.PI * 2500) / sampleRate;
  const alpha = Math.sin(w0) / (2 * 0.8);
  const a0 = 1 + alpha;
  const b0 = alpha / a0, b2 = -alpha / a0, a1 = (-2 * Math.cos(w0)) / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const stemDir = path.join(o.dir, 'stems');
  const rawVoice = readWav(path.join(stemDir, `${o.takeId}-voice.wav`));
  const voice = { sampleRate: rawVoice.sampleRate, samples: compress(rawVoice.samples, rawVoice.sampleRate, o.voiceCompRatio) };
  const backing = readWav(path.join(stemDir, `${o.takeId}-backing.wav`));
  const sampleRate = voice.sampleRate;
  const length = Math.min(voice.samples.length, backing.samples.length);
  let summary = null;
  try { summary = JSON.parse(readFileSync(path.join(stemDir, `${o.takeId}.loudness.json`), 'utf8')); } catch {}
  const segments = (summary?.songs?.length ? summary.songs : [{ song: null, startSecond: 0 }])
    .map((part) => ({ song: part.song, startBlock: Math.round(part.startSecond / BLOCK_SECONDS) }));
  for (const part of segments) {
    part.youtubeLkfs = o.predict && part.song && !part.song.startsWith('local:') ? await youtubeLoudness(part.song) : null;
    part.predictedStem = part.youtubeLkfs === null
      ? null
      : Math.min(part.youtubeLkfs, YOUTUBE_TARGET_LKFS) + o.offsetDb + STEM_UNDER_SOURCE_DB;
    part.backingMs = [];
    part.gains = [];
    part.before = [];
    part.after = [];
  }

  const blockSamples = Math.round(sampleRate * BLOCK_SECONDS);
  const blocks = Math.ceil(length / blockSamples);
  const meters = { voice: new LoudnessMeter(sampleRate), backing: new LoudnessMeter(sampleRate) };
  const gainAtBlock = new Float64Array(blocks + 1);
  const singingAtBlock = new Uint8Array(blocks + 1);
  const singingVoiceMs = [];
  let gainDb = 0;
  let floor = 0;
  let segmentIndex = -1;
  let settle = 0;
  const rows = [];

  for (let b = 0; b < blocks; b += 1) {
    while (segmentIndex + 1 < segments.length && segments[segmentIndex + 1].startBlock <= b) {
      segmentIndex += 1;
      const part = segments[segmentIndex];
      settle = SETTLE_BLOCKS_AFTER_SONG_CHANGE;
      if (o.predict) {
        // The voice as heard so far in this Take stands in for one remembered per device.
        const voiceSoFar = lufsOf(singingVoiceMs);
        const songStem = part.predictedStem ?? null;
        if (songStem !== null) {
          gainDb = voiceSoFar !== null
            ? voiceSoFar - o.targetDb - songStem
            : REFERENCE_BACKING_STEM_LUFS - songStem;
          gainDb = clamp(gainDb, -o.maxCutDb, o.maxBoostDb);
        }
        part.startGainDb = gainDb;
      }
    }
    const part = segments[Math.max(0, segmentIndex)];
    gainAtBlock[b] = gainDb;

    const start = b * blockSamples;
    const end = Math.min(length, start + blockSamples);
    for (let i = start; i < end; i += 1) {
      meters.voice.push(voice.samples[i] / 32768);
      meters.backing.push(backing.samples[i] / 32768);
    }
    const vM = meters.voice.momentaryLufs;
    const vS = meters.voice.shortTermLufs;
    const bS = meters.backing.shortTermLufs;
    const bM = meters.backing.momentaryMeanSquare;
    if (bM !== null) part.backingMs.push(bM);
    if (vM === null) continue;

    // The voice's own floor: follows quiet moments down at once, rises slowly.
    if (b === 4) floor = vM;
    floor = Number.isFinite(vM) && vM < floor ? vM : floor + FLOOR_RISE_DB_PER_BLOCK;
    const singing = Number.isFinite(vM) && vM > Math.max(floor + SINGING_ABOVE_FLOOR_DB, -60);
    singingAtBlock[b] = singing ? 1 : 0;
    if (singing) singingVoiceMs.push(meters.voice.momentaryMeanSquare);

    const songPresent = bS !== null && Number.isFinite(bS) && bS > -60;
    if (settle > 0) settle -= 1;
    if (singing && songPresent && vS !== null && Number.isFinite(vS)) {
      part.before.push(vS - bS);
      part.after.push(vS - (bS + gainDb));
      if (settle === 0) {
        const wanted = clamp(vS - o.targetDb - bS, -o.maxCutDb, o.maxBoostDb);
        const step = o.rateDb * BLOCK_SECONDS;
        gainDb += clamp(wanted - gainDb, -step, step);
      }
    }
    part.gains.push(gainDb);
    if (o.timeline && b % 50 === 0) rows.push([b * BLOCK_SECONDS, part.song, vS, bS, gainDb, singing, floor]);
  }
  gainAtBlock[blocks] = gainDb;

  // Render: gain interpolated across each block so it never steps.
  const original = new Int16Array(length);
  const followed = new Float64Array(length);
  let clipped = 0;
  const band = presenceBand(sampleRate);
  const dipFull = 1 - 10 ** (-Math.abs(o.presenceCutDb) / 20);
  // The dip eases in and out over about 200 ms with the singing.
  const dipStep = 1 / (0.2 * sampleRate);
  let dip = 0;
  for (let b = 0; b < blocks; b += 1) {
    const start = b * blockSamples;
    const end = Math.min(length, start + blockSamples);
    const g0 = 10 ** (gainAtBlock[b] / 20);
    const g1 = 10 ** (gainAtBlock[b + 1] / 20);
    const dipTarget = singingAtBlock[b] ? 1 : 0;
    for (let i = start; i < end; i += 1) {
      const g = g0 + ((g1 - g0) * (i - start)) / blockSamples;
      const v = voice.samples[i];
      original[i] = clamp(rawVoice.samples[i] + backing.samples[i], -32768, 32767);
      dip += clamp(dipTarget - dip, -dipStep, dipStep);
      const song = backing.samples[i] - dipFull * dip * band(backing.samples[i]);
      followed[i] = v + song * g;
    }
  }
  let makeupDb = 0;
  if (o.matchLoudness) {
    const unscaled = Int16Array.from(followed, (v) => clamp(Math.round(v), -32768, 32767));
    makeupDb = (integratedLufs(original, sampleRate) ?? 0) - (integratedLufs(unscaled, sampleRate) ?? 0);
  }
  const makeup = 10 ** (makeupDb / 20);
  const rendered = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    const value = followed[i] * makeup;
    if (value > 32767 || value < -32768) clipped += 1;
    rendered[i] = clamp(Math.round(value), -32768, 32767);
  }
  mkdirSync(o.outDir, { recursive: true });
  writeWav(path.join(o.outDir, `${o.takeId}.original.wav`), sampleRate, original);
  writeWav(path.join(o.outDir, `${o.takeId}.${o.suffix}.wav`), sampleRate, rendered);

  console.log(`target: voice ${o.targetDb} dB over the song · gain ${-o.maxCutDb}..+${o.maxBoostDb} dB at ${o.rateDb} dB/s · prediction ${o.predict ? `on (offset ${o.offsetDb} dB)` : 'off'}`);
  console.log('song          youtube  predicted  measured  pred.err   start gain  gain range     voice−song before → after (median)');
  for (const part of segments) {
    const measured = lufsOf(part.backingMs);
    const gains = part.gains.length ? part.gains : [gainDb];
    console.log([
      String(part.song ?? '(none)').padEnd(13),
      fmt(part.youtubeLkfs, 7),
      fmt(part.predictedStem, 9),
      fmt(measured, 9),
      fmt(part.predictedStem === null || measured === null ? null : part.predictedStem - measured, 8),
      fmt(part.startGainDb, 10),
      `  ${fmt(Math.min(...gains), 5)}..${fmt(Math.max(...gains), 5)}`,
      `     ${fmt(median(part.before))} → ${fmt(median(part.after))}`,
    ].join(' '));
  }
  console.log(`loudness make-up: ${makeupDb.toFixed(1)} dB · clipped samples: ${clipped}`);
  for (const [t, song, v, s, g, singing, fl] of rows) {
    console.log(`  ${fmt(t, 6)}s ${String(song ?? '').slice(0, 11).padEnd(11)} voice ${fmt(v)} song ${fmt(s)} gain ${fmt(g)} ${singing ? 'sing' : '    '} floor ${fmt(fl)}`);
  }
  console.log(`wrote ${path.join(o.outDir, `${o.takeId}.original.wav`)} and .${o.suffix}.wav`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
