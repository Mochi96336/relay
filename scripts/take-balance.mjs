#!/usr/bin/env node
/**
 * Voice/song balance of recorded Takes, read from their stems.
 *
 *   node scripts/take-balance.mjs [--dir takes] [--timeline] [takeId ...]
 *   node scripts/take-balance.mjs --remix <takeId> [--voice-db 0] [--backing-db 0] [--out file.wav]
 *
 * Without Take IDs, every Take that has stems is reported. `--timeline`
 * adds the voice and song short-term loudness every 5 s. `--remix` renders
 * the Take again from its stems with the given gains (dB), clamped like the
 * mixer's backstop, so a balance can be heard before it is tried live.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IntegratedLoudness, LoudnessMeter } from '../shared/loudness-meter.js';

const VOCAL_ACTIVE_MOMENTARY_LUFS = -40;
const BACKING_PRESENT_SHORT_TERM_LUFS = -60;

/** A gain in dB as given on the command line: a plain number, or the run stops. */
function decibels(flag, value) {
  const db = Number(value);
  if (value === undefined || value.trim() === '' || !Number.isFinite(db)) {
    console.error(`${flag} takes a number of dB, e.g. ${flag} -3 (got ${JSON.stringify(value ?? null)})`);
    process.exit(2);
  }
  return db;
}

function parseArgs(argv) {
  const options = { dir: 'takes', timeline: false, remix: null, voiceDb: 0, backingDb: 0, out: null, takeIds: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir') options.dir = argv[++i];
    else if (arg === '--timeline') options.timeline = true;
    else if (arg === '--remix') options.remix = argv[++i];
    else if (arg === '--voice-db') options.voiceDb = decibels(arg, argv[++i]);
    else if (arg === '--backing-db') options.backingDb = decibels(arg, argv[++i]);
    else if (arg === '--out') options.out = argv[++i];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else options.takeIds.push(arg);
  }
  return options;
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

function stems(dir, takeId) {
  const voice = readWav(path.join(dir, 'stems', `${takeId}-voice.wav`));
  const backing = readWav(path.join(dir, 'stems', `${takeId}-backing.wav`));
  if (voice.sampleRate !== backing.sampleRate) {
    throw new Error(`${takeId.slice(0, 8)}: voice is ${voice.sampleRate} Hz, song ${backing.sampleRate} Hz`);
  }
  return { sampleRate: voice.sampleRate, voice: voice.samples, backing: backing.samples };
}

// Stems of one Take are written side by side and end together; if one runs
// longer, say so rather than let a comparison or a remix pass over it quietly.
function warnUneven(takeId, take, consequence) {
  if (take.voice.length === take.backing.length) return;
  const seconds = (samples) => (samples / take.sampleRate).toFixed(1);
  console.error(`${takeId.slice(0, 8)} stems differ: voice ${seconds(take.voice.length)} s, song ${seconds(take.backing.length)} s; ${consequence}`);
}

function analyse({ sampleRate, voice, backing }, timeline) {
  const meters = { voice: new LoudnessMeter(sampleRate), backing: new LoudnessMeter(sampleRate) };
  const integrated = { voice: new IntegratedLoudness(), backing: new IntegratedLoudness(), singing: new IntegratedLoudness() };
  const differences = [];
  const rows = [];
  let blocks = 0;
  const length = Math.min(voice.length, backing.length);
  for (let i = 0; i < length; i += 1) {
    meters.voice.push(voice[i] / 32768);
    if (!meters.backing.push(backing[i] / 32768)) continue;
    blocks += 1;
    integrated.voice.add(meters.voice.momentaryMeanSquare);
    integrated.backing.add(meters.backing.momentaryMeanSquare);
    const momentary = meters.voice.momentaryLufs;
    const singing = momentary !== null && momentary > VOCAL_ACTIVE_MOMENTARY_LUFS;
    if (singing) integrated.singing.add(meters.voice.momentaryMeanSquare);
    const v = meters.voice.shortTermLufs;
    const b = meters.backing.shortTermLufs;
    if (blocks % 10 === 0 && singing && v !== null && b !== null && Number.isFinite(v) && b > BACKING_PRESENT_SHORT_TERM_LUFS) {
      differences.push(v - b);
    }
    if (timeline && blocks % 50 === 0) rows.push([blocks / 10, v, b]);
  }
  differences.sort((a, b) => a - b);
  const at = (q) => (differences.length ? differences[Math.min(differences.length - 1, Math.floor(q * differences.length))] : null);
  return {
    seconds: length / sampleRate,
    voiceLufs: integrated.voice.lufs,
    singingVoiceLufs: integrated.singing.lufs,
    singingSeconds: integrated.singing.blockCount / 10,
    backingLufs: integrated.backing.lufs,
    vocalToBacking: { p10: at(0.1), p50: at(0.5), p90: at(0.9) },
    rows,
  };
}

const fmt = (value, width = 6) => (value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(1)).padStart(width);

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(readFileSync(new URL(import.meta.url)).toString().split('\n').slice(2, 13).join('\n'));
    return;
  }

  if (options.remix) {
    const take = stems(options.dir, options.remix);
    const voiceGain = 10 ** (options.voiceDb / 20);
    const backingGain = 10 ** (options.backingDb / 20);
    warnUneven(options.remix, take, 'the shorter one is padded with silence');
    const out = new Int16Array(Math.max(take.voice.length, take.backing.length));
    for (let i = 0; i < out.length; i += 1) {
      const value = Math.max(-1, Math.min(1, ((take.voice[i] ?? 0) * voiceGain + (take.backing[i] ?? 0) * backingGain) / 32768));
      out[i] = Math.round(value < 0 ? value * 32768 : value * 32767);
    }
    const file = options.out ?? `${options.remix}.remix-v${options.voiceDb}-b${options.backingDb}.wav`;
    writeWav(file, take.sampleRate, out);
    console.log(`wrote ${file}`);
    return;
  }

  const stemDir = path.join(options.dir, 'stems');
  const takeIds = options.takeIds.length > 0
    ? options.takeIds
    : [...new Set(readdirSync(stemDir).map((name) => /^(.+)-(?:voice|backing)\.wav$/.exec(name)?.[1]).filter(Boolean))];
  console.log('take       secs  singing  voice(sing)  song   voice−song p10/p50/p90');
  for (const takeId of takeIds) {
    // A Take with a stem missing (dropped, pruned, or cut off by a restart)
    // is reported and passed over; the rest are still analysed. Naming it
    // explicitly makes its absence an error.
    let take;
    try {
      take = stems(options.dir, takeId);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      console.error(`${takeId.slice(0, 8)} skipped: ${path.basename(error.path ?? '')} is missing`);
      if (options.takeIds.length > 0) process.exitCode = 1;
      continue;
    }
    warnUneven(takeId, take, 'only the time both cover is analysed');
    const result = analyse(take, options.timeline);
    const { p10, p50, p90 } = result.vocalToBacking;
    console.log(`${takeId.slice(0, 8)} ${fmt(result.seconds, 6)} ${fmt(result.singingSeconds, 7)} ${fmt(result.singingVoiceLufs, 11)} ${fmt(result.backingLufs)}   ${fmt(p10)} ${fmt(p50)} ${fmt(p90)}`);
    // The Relay's summary knows which song each stretch carried; the stems do not.
    let summary = null;
    try {
      summary = JSON.parse(readFileSync(path.join(stemDir, `${takeId}.loudness.json`), 'utf8'));
    } catch {}
    // The stems cannot tell a premixed Mic (voice and song in one signal)
    // from singing; the Relay's summary can, and the line above counts it.
    if (summary?.premixedSeconds > 0) {
      console.log(`  ${fmt(summary.premixedSeconds, 5)}s premixed local file: its voice stem is voice and song together`);
    }
    for (const part of summary?.songs ?? []) {
      const spread = part.vocalToBackingDb;
      const premixed = part.premixed ? '  (premixed)' : '';
      console.log(`  ${String(part.song ?? '(no song)').padEnd(16)} @${fmt(part.startSecond, 5)}s ${fmt(part.seconds, 5)}s  singing ${fmt(part.singingSeconds, 5)}s  voice ${fmt(part.singingVoiceLufs)}  song ${fmt(part.backingLufs)}  voice−song ${fmt(spread?.p10)} ${fmt(spread?.p50)} ${fmt(spread?.p90)}${premixed}`);
    }
    for (const [second, voice, backing] of result.rows) {
      console.log(`    ${fmt(second, 5)}s  voice ${fmt(voice)}  song ${fmt(backing)}`);
    }
  }
}

main();
