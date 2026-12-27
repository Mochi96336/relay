import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, statfsSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { IntegratedLoudness, LoudnessMeter } from '../shared/loudness-meter.js';
import type { MixFrameStems } from './audio-session.js';
import { takeStoragePolicyFromEnv } from './take-storage.js';
import { WavTakeWriter, type WavPcmPatch } from './wav-take-writer.js';

/**
 * Voice and song stems beside each Take, for analysis and to download.
 *
 * A Take is the mixed room, one channel: whether a singer was buried or the
 * song too loud cannot be read back out of it. The stems are each source's
 * share of that same mix, frame for frame, so a balance question can be
 * answered from a real session and a different mix can be rendered offline
 * before it is tried live. The voice stem is dry: the reverb is added to the
 * mix after it.
 *
 * A Take in which both were heard offers them to the page as its voice and
 * music tracks (`tracksFor`).
 *
 * Never authority over the Take: a stem that cannot be written is dropped and
 * logged, the Take goes on. Files live in `<takeDir>/stems/`, which the Take
 * library and its retention never read, so stems keep their own retention.
 */

const GIB = 1024 ** 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const STEM_FILE = new RegExp(`^(${UUID})(?:-(?:voice|backing)\\.wav(?:\\.part)?|\\.loudness\\.json(?:\\.part)?)$`, 'i');
const PART_FILE = /\.part$/;

export type TakeTrack = 'voice' | 'music';
/** Where the page downloads each track of a Take (relay-http-server.ts). */
export type TakeTracks = Record<TakeTrack, string>;

const TRACK_STEM: Record<TakeTrack, 'voice' | 'backing'> = { voice: 'voice', music: 'backing' };

export function takeTrackPath(takeDir: string, takeId: string, track: TakeTrack) {
  return path.join(takeDir, 'stems', `${takeId.toLowerCase()}-${TRACK_STEM[track]}.wav`);
}

/** A voice this loud is singing, not the song leaking into a quiet Mic. A first guess the stems will refine. */
export const VOCAL_ACTIVE_MOMENTARY_LUFS = -40;
/** Below this the song is a gap or a fade, not something a voice is balanced against. */
const BACKING_PRESENT_SHORT_TERM_LUFS = -60;

export type TakeStemPolicy = {
  enabled: boolean;
  maxBytes: number;
  maxAgeMs: number;
  /** Free space a stem never takes: the Take's own reserve plus room for the Take. */
  minFreeBytes: number;
};

function envNumber(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * The stems' free-space floor sits above the Take's own reserve
 * (`RELAY_TAKE_MIN_FREE_GIB`): by default 1 GiB above it, and never below it
 * when set. It was a fixed 2 GiB, which assumed the Take's default 1 GiB
 * reserve; the Pi runs the Take with 3 GiB, so stems could eat into the space
 * the Take keeps and get a new Take refused.
 */
export function takeStemPolicyFromEnv(): TakeStemPolicy {
  const takeReserveBytes = takeStoragePolicyFromEnv().minFreeBytes;
  const configuredFloor = Number(process.env.RELAY_TAKE_STEM_MIN_FREE_GIB);
  const floorBytes = Number.isFinite(configuredFloor) && configuredFloor >= 0
    ? Math.floor(configuredFloor * GIB)
    : takeReserveBytes + GIB;
  return {
    enabled: process.env.RELAY_TAKE_STEMS !== '0',
    maxBytes: Math.floor(envNumber('RELAY_TAKE_STEM_MAX_GIB', 4) * GIB),
    maxAgeMs: envNumber('RELAY_TAKE_STEM_RETENTION_DAYS', 7) * DAY_MS,
    minFreeBytes: Math.max(takeReserveBytes, floorBytes),
  };
}

export type TakeLoudnessSummary = {
  version: 1;
  takeId: string;
  sampleCount: number;
  /** Gated BS.1770 integrated loudness of each stem and of the mix; null when silent throughout. */
  integratedLufs: { voice: number | null; backing: number | null; mix: number | null };
  /** Voice loudness over only the seconds it was singing. */
  singingVoiceLufs: number | null;
  /** Seconds the voice was singing, with or without the song. Premixed seconds never count. */
  singingSeconds: number;
  /**
   * Seconds the Mic carried a premixed local file (local file mode): its
   * stem is voice and song in one signal, so it is not judged as singing
   * and gives no voice-to-song difference.
   */
  premixedSeconds: number;
  /** Voice minus song short-term loudness, sampled each second the voice sang over the song. */
  vocalToBackingDb: Spread | null;
  /** How many seconds `vocalToBackingDb` is drawn from: those the voice sang while the song played. */
  vocalToBackingSeconds: number;
  /**
   * The same, per song in the order they played: a Take can run across a song
   * change, and its own metadata names only the song it started with.
   */
  songs: TakeSongLoudness[];
};

export type Spread = { p10: number; p50: number; p90: number };

export type TakeSongLoudness = {
  /** YouTube video ID, `local:<title>` while the file plays, or null for no song. */
  song: string | null;
  /** The Mic carried a premixed local file: no singing or difference is read from it. */
  premixed: boolean;
  startSecond: number;
  seconds: number;
  backingLufs: number | null;
  singingVoiceLufs: number | null;
  singingSeconds: number;
  vocalToBackingDb: Spread | null;
  vocalToBackingSeconds: number;
};

type Segment = {
  song: string | null;
  premixed: boolean;
  startBlock: number;
  backing: IntegratedLoudness;
  singingVoice: IntegratedLoudness;
  differences: number[];
};

function segment(song: string | null, premixed: boolean, startBlock: number): Segment {
  return { song, premixed, startBlock, backing: new IntegratedLoudness(), singingVoice: new IntegratedLoudness(), differences: [] };
}

type Active = {
  takeId: string;
  voice: WavTakeWriter;
  backing: WavTakeWriter;
  meters: { voice: LoudnessMeter; backing: LoudnessMeter; mix: LoudnessMeter };
  integrated: { voice: IntegratedLoudness; backing: IntegratedLoudness; mix: IntegratedLoudness };
  singingVoice: IntegratedLoudness;
  blocks: number;
  differences: number[];
  segments: Segment[];
  song: string | null;
  premixed: boolean;
  premixedBlocks: number;
  failed: boolean;
};

export class TakeStemRecorder {
  readonly directory: string;
  private active: Active | null = null;
  /**
   * The Take whose stems did not start. It gets none: stems begun partway
   * would not line up with it, and the disk is not asked again each frame.
   */
  private passedTakeId: string | null = null;
  private chain: Promise<void> = Promise.resolve();
  /** Takes whose two stems are kept and were both heard. */
  private readonly offered = new Set<string>();

  constructor(private readonly options: {
    takeDir: string;
    sampleRate: number;
    policy?: TakeStemPolicy;
    log?: (event: Record<string, unknown>) => void;
    /** Samples to put over the voice stem's before it is published. */
    voicePatchesFor?: (takeId: string) => Promise<readonly WavPcmPatch[]>;
    /** The Takes that offer tracks changed, after construction. */
    onTracksChange?: () => void;
  }) {
    this.directory = path.join(options.takeDir, 'stems');
    if (!this.policy.enabled) {
      // Recording stems is off, but stems recorded before still age out.
      if (existsSync(this.directory)) {
        this.pruneQuietly();
        this.readOffered();
      }
      return;
    }
    try {
      mkdirSync(this.directory, { recursive: true });
      // A stem still `.part` at startup was being written when the Relay
      // stopped; the Take it belonged to was finalized or discarded without it.
      for (const name of readdirSync(this.directory)) {
        if (PART_FILE.test(name)) rmSync(path.join(this.directory, name), { force: true });
      }
      this.pruneSync();
    } catch (error) {
      this.log({ event: 'storage-error', error: errorMessage(error) });
    }
    this.readOffered();
  }

  /** A Take's voice and music to download, or null when it has not both. */
  tracksFor(takeId: string): TakeTracks | null {
    if (!this.offered.has(takeId.toLowerCase())) return null;
    const base = `/takes/${encodeURIComponent(takeId)}`;
    return { voice: `${base}/voice.wav`, music: `${base}/music.wav` };
  }

  /** The Takes recorded before this start, from their loudness summaries. */
  private readOffered() {
    let names: string[];
    try {
      names = readdirSync(this.directory);
    } catch {
      return;
    }
    for (const name of names) {
      const match = STEM_FILE.exec(name);
      if (!match || !name.endsWith('.loudness.json')) continue;
      try {
        const summary = JSON.parse(readFileSync(path.join(this.directory, name), 'utf8')) as TakeLoudnessSummary;
        const kept = (['voice', 'music'] as const)
          .every((track) => existsSync(takeTrackPath(this.options.takeDir, match[1], track)));
        if (kept && bothHeard(summary)) this.offered.add(match[1].toLowerCase());
      } catch {
        // An unreadable summary offers nothing; the Take itself is unaffected.
      }
    }
  }

  private get policy() {
    return this.options.policy ?? takeStemPolicyFromEnv();
  }

  private log(event: Record<string, unknown>) {
    (this.options.log ?? ((value) => console.log('[take-stems]', JSON.stringify(value))))(event);
  }

  get recordingTakeId() {
    return this.active?.takeId ?? null;
  }

  /** The same frame the Take just wrote, with each source's share of it. */
  append(takeId: string, frame: Buffer, stems: MixFrameStems, song: string | null = null, premixed = false) {
    if (this.active && this.active.takeId !== takeId) this.finish();
    if (!this.active) {
      if (this.passedTakeId === takeId) return;
      if (!this.start(takeId)) {
        this.passedTakeId = takeId;
        return;
      }
    }
    const active = this.active!;
    if (active.failed) return;
    active.song = song;
    active.premixed = premixed;
    try {
      active.voice.append(stems.voice);
      active.backing.append(stems.backing);
    } catch (error) {
      this.fail(active, error);
      return;
    }
    this.measure(active, frame, stems);
  }

  /** Called after each mixed frame with the Take still recording, if any. */
  settle(recordingTakeId: string | null) {
    if (this.active && this.active.takeId !== recordingTakeId) this.finish();
  }

  async shutdown() {
    this.finish();
    await this.chain;
  }

  private start(takeId: string) {
    const policy = this.policy;
    if (!policy.enabled) return false;
    // Before the space check: expired stems are the space it may be short of,
    // and a Relay that skips every Take never reaches a finish to prune at.
    this.pruneQuietly();
    try {
      const filesystem = statfsSync(this.options.takeDir);
      const freeBytes = filesystem.bavail * filesystem.bsize;
      if (freeBytes < policy.minFreeBytes) {
        this.log({ event: 'skipped', takeId, reason: 'free-space', freeBytes, minFreeBytes: policy.minFreeBytes });
        return false;
      }
      const writer = (suffix: string) => new WavTakeWriter({
        directory: this.directory,
        takeId: `${takeId}-${suffix}`,
        sampleRate: this.options.sampleRate,
        // Two stems share what the reserve leaves.
        maxDataBytes: Math.max(4, freeBytes - policy.minFreeBytes) / 2,
        onError: (error) => queueMicrotask(() => {
          if (this.active?.takeId === takeId) this.fail(this.active, error);
        }),
      });
      const sampleRate = this.options.sampleRate;
      this.active = {
        takeId,
        voice: writer('voice'),
        backing: writer('backing'),
        meters: {
          voice: new LoudnessMeter(sampleRate),
          backing: new LoudnessMeter(sampleRate),
          mix: new LoudnessMeter(sampleRate),
        },
        integrated: { voice: new IntegratedLoudness(), backing: new IntegratedLoudness(), mix: new IntegratedLoudness() },
        singingVoice: new IntegratedLoudness(),
        blocks: 0,
        differences: [],
        segments: [],
        song: null,
        premixed: false,
        premixedBlocks: 0,
        failed: false,
      };
      return true;
    } catch (error) {
      this.log({ event: 'failed', takeId, error: errorMessage(error) });
      return false;
    }
  }

  private measure(active: Active, frame: Buffer, stems: MixFrameStems) {
    const { meters, integrated } = active;
    const samples = frame.byteLength / 2;
    for (let i = 0; i < samples; i += 1) {
      meters.voice.push(stems.voice.readInt16LE(i * 2) / 32768);
      meters.backing.push(stems.backing.readInt16LE(i * 2) / 32768);
      if (!meters.mix.push(frame.readInt16LE(i * 2) / 32768)) continue;

      // All three meters complete their 100 ms blocks on the same sample.
      integrated.voice.add(meters.voice.momentaryMeanSquare);
      integrated.backing.add(meters.backing.momentaryMeanSquare);
      integrated.mix.add(meters.mix.momentaryMeanSquare);
      let current = active.segments.at(-1);
      if (!current || current.song !== active.song || current.premixed !== active.premixed) {
        current = segment(active.song, active.premixed, active.blocks);
        active.segments.push(current);
      }
      active.blocks += 1;
      current.backing.add(meters.backing.momentaryMeanSquare);
      if (active.premixed) {
        active.premixedBlocks += 1;
        continue;
      }

      const voiceMomentary = meters.voice.momentaryLufs;
      const singing = voiceMomentary !== null && voiceMomentary > VOCAL_ACTIVE_MOMENTARY_LUFS;
      if (singing) {
        active.singingVoice.add(meters.voice.momentaryMeanSquare);
        current.singingVoice.add(meters.voice.momentaryMeanSquare);
      }
      if (active.blocks % 10 !== 0 || !singing) continue;
      const voiceShortTerm = meters.voice.shortTermLufs;
      const backingShortTerm = meters.backing.shortTermLufs;
      if (
        voiceShortTerm !== null && backingShortTerm !== null
        && Number.isFinite(voiceShortTerm) && backingShortTerm > BACKING_PRESENT_SHORT_TERM_LUFS
      ) {
        active.differences.push(voiceShortTerm - backingShortTerm);
        current.differences.push(voiceShortTerm - backingShortTerm);
      }
    }
  }

  private fail(active: Active, error: unknown) {
    if (active.failed) return;
    active.failed = true;
    this.log({ event: 'failed', takeId: active.takeId, error: errorMessage(error) });
    this.chain = this.chain.then(async () => {
      await Promise.all([active.voice.abort(), active.backing.abort()]).catch(() => {});
    });
  }

  private finish() {
    const active = this.active;
    this.active = null;
    if (!active || active.failed) return;
    // Asked for now, while the Take it belongs to is still at hand.
    const patching = (this.options.voicePatchesFor?.(active.takeId) ?? Promise.resolve([])).catch((error: unknown) => {
      this.log({ event: 'patch-failed', takeId: active.takeId, error: errorMessage(error) });
      return [];
    });
    this.chain = this.chain.then(async () => {
      let offered = false;
      try {
        const patches = await patching;
        const [voice] = await Promise.all([
          active.voice.finalize(patches, (error) => this.log({
            event: 'patch-failed', takeId: active.takeId, error: errorMessage(error),
          })),
          active.backing.finalize(),
        ]);
        const summary = summarize(active, voice.sampleCount);
        const jsonPath = path.join(this.directory, `${active.takeId}.loudness.json`);
        await writeFile(`${jsonPath}.part`, `${JSON.stringify(summary, null, 2)}\n`);
        await rename(`${jsonPath}.part`, jsonPath);
        this.log({ event: 'finalized', ...summary });
        offered = bothHeard(summary);
        if (offered) this.offered.add(active.takeId.toLowerCase());
      } catch (error) {
        this.log({ event: 'failed', takeId: active.takeId, error: errorMessage(error) });
        await Promise.all([active.voice.abort(), active.backing.abort()]).catch(() => {});
      }
      this.pruneQuietly();
      if (offered) this.options.onTracksChange?.();
    });
  }

  private pruneQuietly() {
    try {
      this.pruneSync();
    } catch (error) {
      this.log({ event: 'storage-error', error: errorMessage(error) });
    }
  }

  /**
   * Stems follow their Take out (a Take pruned or discarded leaves no reason
   * to keep them), then age and a total budget of their own, oldest first.
   */
  private pruneSync(nowMs = Date.now()) {
    const policy = this.policy;
    const groups = new Map<string, { files: string[]; bytes: number; mtimeMs: number }>();
    for (const name of readdirSync(this.directory)) {
      const match = STEM_FILE.exec(name);
      if (!match || PART_FILE.test(name)) continue;
      const takeId = match[1].toLowerCase();
      if (takeId === this.active?.takeId) continue;
      const info = statSync(path.join(this.directory, name));
      const group = groups.get(takeId) ?? { files: [], bytes: 0, mtimeMs: 0 };
      group.files.push(name);
      group.bytes += info.size;
      group.mtimeMs = Math.max(group.mtimeMs, info.mtimeMs);
      groups.set(takeId, group);
    }

    const removals = new Set<string>();
    for (const [takeId, group] of groups) {
      const takeKept = existsSync(path.join(this.options.takeDir, `${takeId}.wav`))
        || existsSync(path.join(this.options.takeDir, `${takeId}.wav.part`));
      if (!takeKept || (policy.maxAgeMs > 0 && nowMs - group.mtimeMs > policy.maxAgeMs)) removals.add(takeId);
    }
    if (policy.maxBytes > 0) {
      let bytes = [...groups].reduce((total, [takeId, group]) => total + (removals.has(takeId) ? 0 : group.bytes), 0);
      for (const [takeId, group] of [...groups].sort((a, b) => a[1].mtimeMs - b[1].mtimeMs)) {
        if (bytes <= policy.maxBytes) break;
        if (removals.has(takeId)) continue;
        removals.add(takeId);
        bytes -= group.bytes;
      }
    }
    let offeredChanged = false;
    for (const takeId of removals) {
      // Withdrawn before its files go: a failed removal must not leave a link to half of it.
      offeredChanged = this.offered.delete(takeId) || offeredChanged;
      for (const name of groups.get(takeId)!.files) rmSync(path.join(this.directory, name), { force: true });
    }
    if (offeredChanged) this.options.onTracksChange?.();
    if (removals.size > 0) this.log({ event: 'pruned', takeIds: [...removals] });
  }
}

/**
 * Whether the stems are a voice and a song worth having apart: one silent
 * throughout is no track, and a premixed local file put both in the Mic's.
 */
function bothHeard(summary: TakeLoudnessSummary) {
  return summary.integratedLufs.voice !== null
    && summary.integratedLufs.backing !== null
    && summary.premixedSeconds === 0;
}

const round = (value: number | null) => (value === null || !Number.isFinite(value) ? null : Math.round(value * 10) / 10);

function spread(values: number[]): Spread | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] * 10) / 10;
  return { p10: at(0.1), p50: at(0.5), p90: at(0.9) };
}

function summarize(active: Active, sampleCount: number): TakeLoudnessSummary {
  return {
    version: 1,
    takeId: active.takeId,
    sampleCount,
    integratedLufs: {
      voice: round(active.integrated.voice.lufs),
      backing: round(active.integrated.backing.lufs),
      mix: round(active.integrated.mix.lufs),
    },
    singingVoiceLufs: round(active.singingVoice.lufs),
    singingSeconds: Math.round(active.singingVoice.blockCount / 10),
    premixedSeconds: Math.round(active.premixedBlocks / 10),
    vocalToBackingDb: spread(active.differences),
    vocalToBackingSeconds: active.differences.length,
    songs: active.segments.map((part, index) => {
      const endBlock = active.segments[index + 1]?.startBlock ?? active.blocks;
      return {
        song: part.song,
        premixed: part.premixed,
        startSecond: Math.round(part.startBlock / 10),
        seconds: Math.round((endBlock - part.startBlock) / 10),
        backingLufs: round(part.backing.lufs),
        singingVoiceLufs: round(part.singingVoice.lufs),
        singingSeconds: Math.round(part.singingVoice.blockCount / 10),
        vocalToBackingDb: spread(part.differences),
        vocalToBackingSeconds: part.differences.length,
      };
    }),
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

