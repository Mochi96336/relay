import { AudioSession, type MixFrameStems } from '../../src/audio-session.js';
import { renderLateVoice, type LateVoiceRepair, type LateVoiceRun } from '../../src/late-voice.js';

export const RATE = 48_000;
export const FRAME = 960;

export type Stall = {
  /** Capture time the uplink stops at, and for how long; all of it then arrives at once. */
  atMs: number; forMs: number;
  /** The oldest part of the stalled audio the phone gave up on. */
  lostMs?: number;
};

/** A phone that sings `voice` into a room, over an uplink that stalls. */
export function lateMicRoom(input: {
  voice: Int16Array;
  song: Int16Array;
  stalls?: Stall[];
  live?: boolean;
  options?: Partial<ConstructorParameters<typeof AudioSession>[0]>;
  micGainDb?: number;
  onTick?: (session: AudioSession, nowMs: number) => void;
}) {
  const runs: LateVoiceRun[] = [];
  const session = new AudioSession({
    sampleRate: RATE, frameMs: 20, prebufferMs: 600, backingGain: 0.65, retentionMs: 3_000,
    onLateVoice: (run) => runs.push(run), ...input.options,
  });
  session.setMicGainDb(input.micGainDb ?? 0);
  session.setMicExpected(true);
  session.setBackingExpected(true);
  session.start(0);
  if (session.lateVoice) session.lateVoice.enabled = true;

  const packet = (pcm: Int16Array, first: number) => ({
    generation: 1, firstSampleIndex: first,
    pcm: Buffer.from(pcm.slice(first, first + FRAME).buffer),
  });
  const queue: { first: number; arrivesMs: number }[] = [];
  const total = Math.floor(input.voice.length / FRAME) * FRAME;
  for (let first = 0; first < total; first += FRAME) {
    const capturedMs = ((first + FRAME) / RATE) * 1000;
    const stall = (input.stalls ?? []).find(({ atMs, forMs }) => capturedMs > atMs && capturedMs <= atMs + forMs);
    if (stall && capturedMs <= stall.atMs + (stall.lostMs ?? 0)) continue;
    queue.push({ first, arrivesMs: stall ? stall.atMs + stall.forMs : capturedMs });
  }
  const mixed: Buffer[] = [];
  const stems: MixFrameStems[] = [];
  let starvedSamples = 0;
  for (let nowMs = 0; nowMs < (total / RATE) * 1000 + 580; nowMs += 20) {
    const song = Math.round((nowMs / 1000) * RATE);
    if (song + FRAME <= input.song.length) session.ingestBacking(packet(input.song, song), RATE, nowMs);
    while (queue.length > 0 && queue[0].arrivesMs <= nowMs) {
      session.ingestMic(packet(input.voice, queue.shift()!.first), RATE, nowMs);
    }
    input.onTick?.(session, nowMs);
    session.drain((frame, evidence, _position, frameStems) => {
      mixed.push(frame);
      stems.push(frameStems);
      starvedSamples += evidence.micStarvedSamples;
    }, nowMs);
  }
  session.lateVoice?.flushBefore(Infinity);
  const joined = (buffers: Buffer[]) => {
    const all = Buffer.concat(buffers);
    return new Int16Array(all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength));
  };
  return {
    session, runs, starvedSamples,
    mix: joined(mixed),
    voice: joined(stems.map((stem) => stem.voice)),
    backing: joined(stems.map((stem) => stem.backing)),
  };
}

/** The recording those runs make of what the room heard. */
export async function repaired(room: { runs: LateVoiceRun[]; mix: Int16Array; voice: Int16Array }) {
  const mix = room.mix.slice();
  const voice = room.voice.slice();
  const repairs: LateVoiceRepair[] = [];
  for (const run of room.runs) {
    const repair = await renderLateVoice(run);
    repairs.push(repair);
    if (!repair.audio) continue;
    const fits = Math.min(repair.audio.mix.length, mix.length - repair.startSample);
    mix.set(repair.audio.mix.subarray(0, fits), repair.startSample);
    voice.set(repair.audio.voice.subarray(0, fits), repair.startSample);
  }
  return { mix, voice, repairs };
}
