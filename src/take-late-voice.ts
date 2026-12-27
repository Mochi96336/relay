import type { LateVoiceRecorder, LateVoiceRepair, LateVoiceRun } from './late-voice.js';
import { renderLateVoice } from './late-voice.js';
import type { WavPcmPatch } from './wav-take-writer.js';

/**
 * Collects, per Take, the voice that arrived too late for the room
 * (`late-voice.ts`) and hands it to the Take and its voice stem as they are
 * published. It also says in the journal how much of what the room missed did
 * arrive, repaired or not: that is what tells a slow uplink from a lossy one.
 *
 * Never authority over the Take: with nothing late, or on any failure, the
 * recording is exactly what the room heard.
 */

/** How long a stopped Take waits for a hole still open at its end. */
const FINISH_WAIT_MS = 3_500;
const FINISH_POLL_MS = 50;
/** Repaired audio one Take holds in memory until it ends, about 23 MB. */
const MAX_REPAIRED_SECONDS = 120;
const MAX_LOGGED_RUNS = 40;

type Window = {
  takeId: string;
  startSample: number;
  endSample: number;
  repairs: LateVoiceRepair[];
  heldSamples: number;
  /** Audio left out because the Take already holds the most it may. */
  overflowSamples: number;
  finished: Promise<LateVoicePatches> | null;
};

export type LateVoicePatches = { mix: WavPcmPatch[]; voice: WavPcmPatch[] };

export class TakeLateVoice {
  private readonly windows = new Map<string, Window>();
  private rendering: Promise<void> = Promise.resolve();
  private closing = false;

  constructor(private readonly options: {
    sampleRate: number;
    recorder: () => LateVoiceRecorder | null;
    finishWaitMs?: number;
    log?: (event: Record<string, unknown>) => void;
  }) {}

  private log(event: Record<string, unknown>) {
    (this.options.log ?? ((value) => console.log('[take-late-voice]', JSON.stringify(value))))(event);
  }

  /** A mixed frame the Take accepted, at its mix position. */
  append(takeId: string, firstSampleIndex: number, sampleCount: number) {
    let window = this.windows.get(takeId);
    if (!window) {
      // A Take that failed never asks for its patches.
      for (const [id, other] of this.windows) if (!other.finished) this.windows.delete(id);
      window = {
        takeId, startSample: firstSampleIndex, endSample: firstSampleIndex,
        repairs: [], heldSamples: 0, overflowSamples: 0, finished: null,
      };
      this.windows.set(takeId, window);
    }
    window.endSample = firstSampleIndex + sampleCount;
  }

  /** A finished run from the mixer; mixed again off the mixer's own turn. */
  accept(run: LateVoiceRun) {
    this.rendering = this.rendering.then(async () => {
      const end = run.startSample + run.length;
      const within = () => [...this.windows.values()]
        .filter((window) => run.startSample < window.endSample && end > window.startSample);
      if (within().length === 0) return;
      const repair = await renderLateVoice(run);
      for (const window of within()) {
        const held = window.heldSamples + (repair.audio?.mix.length ?? 0);
        if (held > MAX_REPAIRED_SECONDS * this.options.sampleRate) {
          window.overflowSamples += repair.repairedSamples;
          window.repairs.push({ ...repair, repairedSamples: 0, audio: null });
          continue;
        }
        window.heldSamples = held;
        window.repairs.push(repair);
      }
    }).catch((error: unknown) => {
      this.log({ event: 'failed', error: error instanceof Error ? error.message : String(error) });
    });
  }

  /** What to put into the Take and its voice stem. The first call closes the Take; later ones share its answer. */
  patchesFor(takeId: string): Promise<LateVoicePatches> {
    const window = this.windows.get(takeId);
    if (!window) return Promise.resolve({ mix: [], voice: [] });
    window.finished ??= this.finish(window);
    return window.finished;
  }

  /** The mixer has stopped: nothing more settles by itself. */
  shutdown() {
    this.closing = true;
  }

  private async finish(window: Window): Promise<LateVoicePatches> {
    const recorder = this.options.recorder();
    const deadline = performance.now() + (this.options.finishWaitMs ?? FINISH_WAIT_MS);
    while (recorder?.pendingBefore(window.endSample) && !this.closing && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, FINISH_POLL_MS));
    }
    recorder?.flushBefore(window.endSample);
    await this.rendering;

    const { repairs, startSample } = window;
    const patches: LateVoicePatches = { mix: [], voice: [] };
    for (const { audio, startSample: at } of repairs) {
      if (!audio) continue;
      patches.mix.push({ startSample: at - startSample, samples: audio.mix });
      patches.voice.push({ startSample: at - startSample, samples: audio.voice });
    }
    if (repairs.length > 0) this.report(window);
    // Both callers ask as the Take ends. The audio need not outlive them by much.
    setTimeout(() => this.windows.delete(window.takeId), 60_000).unref();
    return patches;
  }

  private report(window: Window) {
    const ms = (samples: number) => Math.round((samples * 1000) / this.options.sampleRate);
    const sum = (read: (repair: LateVoiceRepair) => number) => ms(
      window.repairs.reduce((total, repair) => total + read(repair), 0),
    );
    const missingMs = sum((repair) => repair.missingSamples);
    const repairedMs = sum((repair) => repair.repairedSamples);
    const heardLateMs = sum((repair) => repair.heardLateSamples);
    const overflowMs = ms(window.overflowSamples);
    this.log({
      event: 'finished',
      takeId: window.takeId,
      missingMs,
      repairedMs,
      heardLateMs,
      ...(overflowMs > 0 ? { overflowMs } : {}),
      neverArrivedMs: missingMs - repairedMs - heardLateMs - overflowMs,
      runs: window.repairs.length,
      longest: [...window.repairs]
        .sort((a, b) => b.missingSamples - a.missingSamples)
        .slice(0, MAX_LOGGED_RUNS)
        .map((repair) => ({
          atMs: ms(repair.startSample - window.startSample),
          missingMs: ms(repair.missingSamples),
          repairedMs: ms(repair.repairedSamples),
          lateMs: ms(repair.maxLateSamples),
        })),
    });
  }
}
