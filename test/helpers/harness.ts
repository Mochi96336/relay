import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import WebSocket from 'ws';

import { encodeAudioPacket } from '../../src/audio-packet.js';
import { encodePcmFrame } from '../../src/pcm-frame.js';
import { participantIdForCapability } from '../../src/participant-capability.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STARTUP_TIMEOUT_MS = 20_000;

export type RelayServer = {
  port: number;
  wsUrl: (query?: string) => string;
  httpUrl: (pathname?: string) => string;
  signal: (signal?: NodeJS.Signals) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stop: () => Promise<void>;
  /** Everything the server has written to stderr so far, where its diagnostic lines go. */
  stderr: () => string;
  /** Everything the server has written to stdout so far, where its [tagged] log lines go. */
  stdout: () => string;
  /** The infrastructure capability this server accepts (RELAY_INFRA_KEY). */
  infrastructureKey: string;
  /** Where this server writes Takes (RELAY_TAKE_DIR). */
  takeDirectory: string;
};

/**
 * A boot probe that starts at once and settles fast: any correlation counts and
 * analysis may take up to 3 s. Spread over a test's own env for a Robot room.
 */
export const QUICK_PROBE = {
  RELAY_CALIBRATION_PROBE: '1',
  RELAY_CALIBRATION_PROBE_RETRY_MS: '100',
  RELAY_CALIBRATION_PROBE_LEAD_MS: '20',
  RELAY_CALIBRATION_PROBE_SEARCH_MARGIN_MS: '200',
  RELAY_CALIBRATION_PROBE_MIN_CORRELATION: '0',
  RELAY_CALIBRATION_PROBE_ANALYSIS_TIMEOUT_MS: '3000',
};

/** The infrastructure capability every spawned server accepts unless a test sets its own. */
const HARNESS_INFRA_KEY = 'c0'.repeat(32);

/** A fixture participant's private browser capability: the same for the same name, every run. */
export function capabilityFor(name: string) {
  return createHash('sha256').update(`relay-test-participant:${name}`).digest('hex');
}

/** The participant id that `name`'s capability authenticates as. */
export function participantIdFor(name: string) {
  return participantIdForCapability(capabilityFor(name))!;
}

/**
 * Runs the real server as a child process on an OS-assigned port. Timings that
 * would otherwise dominate a test run are shortened through the RELAY_* knobs.
 */
export function startRelay(env: Record<string, string> = {}): Promise<RelayServer> {
  // The server's default take directory is `takes` under its working directory,
  // which on the deployment is the room's real recording library. A server that
  // is not given a directory gets a temporary one, removed when it exits, so no
  // test or ad-hoc script can record into the library. The caller's process
  // environment does not count: only `env` names a directory.
  const ownTakeDirectory = env.RELAY_TAKE_DIR === undefined
    ? mkdtempSync(path.join(os.tmpdir(), 'relay-test-takes-'))
    : null;
  const takeDirectory = ownTakeDirectory ?? env.RELAY_TAKE_DIR!;
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', path.join(root, 'src', 'server-entry.ts')],
    {
      cwd: root,
      env: {
        ...process.env,
        PORT: '0',
        NODE_ENV: 'test',
        RELAY_INFRA_KEY: HARNESS_INFRA_KEY,
        // Test clients answer pings themselves; no test is about liveness.
        RELAY_HEARTBEAT_MS: '60000',
        // A Robot that settles on its first report, as every test's fake does.
        RELAY_ROBOT_OFFSET_SETTLE_MS: '0',
        // Fake singer pages report a few times at most; a test that is about
        // the page clock wait sets its own.
        RELAY_CALIBRATION_PROBE_PAGE_CLOCK_WAIT_MS: '0',
        // Fake singers send steady tones; the test about pauses sets its own.
        RELAY_CALIBRATION_PROBE_VOICE_HOLD_MS: '0',
        ...env,
        RELAY_TAKE_DIR: takeDirectory,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  if (ownTakeDirectory) {
    child.once('exit', () => rmSync(ownTakeDirectory, { recursive: true, force: true }));
  }

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });

  return new Promise<RelayServer>((resolve, reject) => {
    let stdout = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Relay did not start within ${STARTUP_TIMEOUT_MS} ms.\n${stdout}\n${stderr}`));
    }, STARTUP_TIMEOUT_MS);

    const signal = (signal: NodeJS.Signals = 'SIGTERM') => new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        done({ code: child.exitCode, signal: child.signalCode });
        return;
      }
      child.once('exit', (code, exitSignal) => done({ code, signal: exitSignal }));
      child.kill(signal);
    });

    const stop = async () => {
      await signal('SIGTERM');
    };

    const onEarlyExit = (code: number | null) => {
      clearTimeout(timer);
      reject(new Error(`Relay exited early with code ${code}.\n${stdout}\n${stderr}`));
    };
    child.once('exit', onEarlyExit);

    let started = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (started) return;
      const match = stdout.match(/listening on http:\/\/localhost:(\d+)/);
      if (!match) return;

      started = true;
      clearTimeout(timer);
      child.off('exit', onEarlyExit);
      const port = Number(match[1]);
      resolve({
        port,
        wsUrl: (query = '') => `ws://127.0.0.1:${port}/ws${query}`,
        httpUrl: (pathname = '/') => `http://127.0.0.1:${port}${pathname}`,
        signal,
        stop,
        stderr: () => stderr,
        stdout: () => stdout,
        infrastructureKey: env.RELAY_INFRA_KEY ?? HARNESS_INFRA_KEY,
        takeDirectory,
      });
    });
  });
}

type JsonMessage = Record<string, any>;

export class RelayClient {
  readonly messages: JsonMessage[] = [];
  readonly errors: string[] = [];
  readonly binaryPayloads: Buffer[] = [];
  binaryFrames = 0;
  binarySamples = 0;
  private generation = 1;
  private sampleCursor = 0;
  private packetSequence = 0;
  private readonly waiters: { predicate: (m: JsonMessage) => boolean; resolve: (m: JsonMessage) => void }[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        this.binaryPayloads.push(Buffer.from(data));
        this.binaryFrames += 1;
        this.binarySamples += data.byteLength / 2;
        return;
      }

      let message: JsonMessage;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }

      this.messages.push(message);
      if (message.type === 'error') this.errors.push(String(message.message));

      for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
        if (this.waiters[i].predicate(message)) {
          this.waiters.splice(i, 1)[0].resolve(message);
        }
      }
    });
  }

  static connect(server: RelayServer, query = ''): Promise<RelayClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(server.wsUrl(query));
      const client = new RelayClient(socket);
      socket.once('open', () => resolve(client));
      socket.once('error', reject);
    });
  }

  /**
   * A client authenticated as the fixture participant `name`, as a browser
   * page is: by its private capability, never by a URL. `participantId` is
   * what the server knows it as (participantIdFor(name)). `query` is the rest
   * of the page URL, such as a room key.
   */
  static async connectAs(server: RelayServer, name: string, nickname = name, query = '') {
    const client = await RelayClient.connect(server, query);
    const participantId = participantIdFor(name);
    client.send({ type: 'participant-authenticate', participantId, capability: capabilityFor(name), nickname });
    await client.waitFor((message) => message.type === 'participant-authenticated'
      && message.participantId === participantId);
    return client;
  }

  /** A client authenticated as Relay infrastructure (the Robot's backing or source), as the Robot is. */
  static async connectInfrastructure(server: RelayServer, query = '') {
    const client = await RelayClient.connect(server, query);
    client.send({ type: 'infrastructure-authenticate', key: server.infrastructureKey });
    await client.waitForType('infrastructure-authenticated');
    return client;
  }

  /** A listening participant's socket, registered as a monitor of the room mix. */
  static async connectMonitor(server: RelayServer) {
    const client = await RelayClient.connectAs(server, 'listener', 'Listener');
    client.send({ type: 'register', role: 'monitor' });
    await client.waitForType('registered');
    return client;
  }

  /** The Desktop Source's backing socket at 48 kHz, registered; `robot` makes it the Robot's. */
  static async connectBacking(server: RelayServer, { robot = false } = {}) {
    const client = await RelayClient.connectInfrastructure(server);
    client.send({ type: 'register', role: 'backing', sampleRate: 48_000, robot });
    await client.waitForType('registered');
    return client;
  }

  send(payload: unknown) {
    this.socket.send(JSON.stringify(payload));
  }

  /** Frames PCM the way a real capture does, advancing the sample cursor. */
  sendPcm(buffer: Buffer) {
    const index = this.sampleCursor;
    this.sampleCursor += buffer.byteLength / 2;
    this.socket.send(encodePcmFrame(this.generation, index, buffer), { binary: true });
  }

  /** AudioPacket v2, used by the phone media path. */
  sendAudioPacket(buffer: Buffer) {
    const index = this.sampleCursor;
    const sequence = this.packetSequence;
    this.sampleCursor += buffer.byteLength / 2;
    this.packetSequence = (this.packetSequence + 1) >>> 0;
    this.sendBinary(encodeAudioPacket({
      source: 'mic',
      generation: this.generation,
      sequence,
      firstSampleIndex: index,
      pcm: buffer,
    }));
  }

  /** Sends an already-framed binary packet without mutating capture state. */
  sendBinary(buffer: Buffer) {
    this.socket.send(buffer, { binary: true });
  }

  /** Captured but never sent: what a congested uplink does. */
  skipPcm(buffer: Buffer) {
    this.sampleCursor += buffer.byteLength / 2;
  }

  /** A pre-framing client, to check the server still copes with one. */
  sendUnheaderedPcm(buffer: Buffer) {
    this.socket.send(buffer, { binary: true });
  }

  /** A new capture session, as if the user restarted the microphone. */
  newCaptureSession() {
    this.generation += 1;
    this.sampleCursor = 0;
    this.packetSequence = 0;
  }

  get cursor() {
    return this.sampleCursor;
  }

  get generationId() {
    return this.generation;
  }

  /** Same capture, new socket: what app.js does when only the websocket died. */
  resumeCaptureSession(generation: number, sampleCursor: number, packetSequence = 0) {
    this.generation = generation;
    this.sampleCursor = sampleCursor;
    this.packetSequence = packetSequence >>> 0;
  }

  get packetSequenceId() {
    return this.packetSequence;
  }

  /** Resolves on the first matching message, including ones already received. */
  waitFor(predicate: (message: JsonMessage) => boolean, timeoutMs = 5_000): Promise<JsonMessage> {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve: (message: JsonMessage) => {
          clearTimeout(timer);
          resolve(message);
        },
      };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(`Timed out after ${timeoutMs} ms. Saw: ${this.messages.map((m) => m.type).join(', ')}`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  waitForType(type: string, timeoutMs?: number) {
    return this.waitFor((message) => message.type === type, timeoutMs);
  }

  latest(type: string): JsonMessage | undefined {
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      if (this.messages[i].type === type) return this.messages[i];
    }
    return undefined;
  }

  close() {
    this.socket.close();
  }
}

export { sleep };

/**
 * Waits for a matching message received at or after `fromIndex`.
 *
 * `waitFor` also matches messages that already arrived, which is right for a
 * first answer and wrong after a retry: a status left behind by an earlier
 * request must not answer a later question.
 */
export async function waitForNewMessage(
  client: RelayClient,
  fromIndex: number,
  predicate: (message: JsonMessage) => boolean,
  timeoutMs = 5_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = client.messages.slice(fromIndex).find(predicate);
    if (found) return found;
    await sleep(10);
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for a new message. `
    + `Saw after index ${fromIndex}: ${client.messages.slice(fromIndex).map((m) => m.type).join(', ')}`,
  );
}

/**
 * Asks for content calibration and resolves once the room is really collecting.
 *
 * A refused start is not a slow start. `decideCalibrationStart` blocks on room
 * facts - most relevantly whether both capture timelines are still *streaming*
 * - and the server answers a refusal with a failed calibration status, never
 * with a later `collecting`. Waiting longer therefore cannot rescue a start the
 * room declined, which is exactly what a plain `waitFor(collecting)` turns into
 * an opaque timeout: on a loaded CI runner the primed frames can age past the
 * streaming window before the command is handled.
 *
 * So re-prime the timelines and ask again instead of waiting harder, and if the
 * room still will not admit the start, fail with the server's own reason rather
 * than with a list of message types.
 */
export async function startCalibrationCollecting(
  publisher: RelayClient,
  monitor: RelayClient,
  reprime: () => Promise<void>,
  { attempts = 3, timeoutMs = 5_000 }: { attempts?: number; timeoutMs?: number } = {},
): Promise<JsonMessage> {
  let refusal = 'no answer from the room';

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    // Only messages that arrive after this request can answer it; an earlier
    // calibration in the same session leaves its own settled status behind.
    const from = monitor.messages.length;
    publisher.send({ type: 'start-timing-calibration' });

    const deadline = Date.now() + timeoutMs;
    let answer: JsonMessage | undefined;
    while (!answer && Date.now() < deadline) {
      answer = monitor.messages.slice(from).find((message) => (
        (message.type === 'timing-calibration-status'
          && (message.state === 'collecting' || message.state === 'failed'))
        || message.type === 'calibration-command-rejected'
      ));
      if (!answer) await sleep(20);
    }

    if (answer?.type === 'timing-calibration-status' && answer.state === 'collecting') return answer;
    refusal = answer
      ? String(answer.error ?? answer.reason ?? answer.state ?? answer.type)
      : `no answer within ${timeoutMs} ms (saw: ${monitor.messages.slice(from).map((m) => m.type).join(', ')})`;

    if (attempt < attempts) await reprime();
  }

  throw new Error(`Calibration never reached collecting after ${attempts} attempts: ${refusal}`);
}

/** Deterministic PRNG so a failing calibration assertion is reproducible. */
function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/**
 * Percussive pulses at irregular intervals. The timing analyser matches short-term
 * energy envelopes, so it needs clear attacks, and irregular spacing keeps a
 * repeated beat from producing an ambiguous correlation peak.
 */
export function pulseTrain(samples: number, sampleRate: number, seed = 7) {
  const random = lcg(seed);
  const output = new Float64Array(samples);
  let cursor = Math.round(sampleRate * 0.05);

  while (cursor < samples) {
    const frequency = 200 + random() * 700;
    const amplitude = 0.35 + random() * 0.45;
    const decay = 25 + random() * 30;
    const length = Math.min(samples - cursor, Math.round(sampleRate * 0.18));

    for (let i = 0; i < length; i += 1) {
      const seconds = i / sampleRate;
      output[cursor + i] += Math.sin(2 * Math.PI * frequency * seconds) * amplitude * Math.exp(-seconds * decay);
    }

    cursor += Math.round(sampleRate * (0.08 + random() * 0.18));
  }

  return output;
}

/**
 * Percussive pulses at a *regular* interval, standing in for a musical beat.
 * Unlike `pulseTrain`, shifting this by the period leaves it looking almost
 * identical to itself - which is exactly the ambiguity a real song's beat
 * grid creates for the analyser.
 */
export function beatTrain(samples: number, sampleRate: number, periodMs: number, seed = 7) {
  const random = lcg(seed);
  const output = new Float64Array(samples);
  const periodSamples = Math.round((sampleRate * periodMs) / 1000);
  let cursor = Math.round(sampleRate * 0.05);

  while (cursor < samples) {
    const amplitude = 0.7 + random() * 0.2;
    const length = Math.min(samples - cursor, Math.round(sampleRate * 0.12));

    for (let i = 0; i < length; i += 1) {
      const seconds = i / sampleRate;
      output[cursor + i] += Math.sin(2 * Math.PI * 90 * seconds) * amplitude * Math.exp(-seconds * 40);
    }

    cursor += periodSamples;
  }

  return output;
}

export function toInt16(values: Float64Array, gain = 1, noise = 0, seed = 11) {
  const random = lcg(seed);
  const output = Buffer.alloc(values.length * 2);
  for (let i = 0; i < values.length; i += 1) {
    const noisy = values[i] * gain + (noise > 0 ? (random() - 0.5) * 2 * noise : 0);
    const clamped = Math.max(-1, Math.min(1, noisy));
    output.writeInt16LE(Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767), i * 2);
  }
  return output;
}

/** `seconds` of the seeded 48 kHz pulse train as Int16 PCM: stand-in Song or Mic audio. */
export function tone(seconds: number, gain = 0.6, seed = 5) {
  return toInt16(pulseTrain(Math.round(48_000 * seconds), 48_000, seed), gain);
}

/**
 * Builds a microphone/backing pair where the same events land `lagMs` later in
 * the microphone stream, which is the sign convention the server uses.
 */
export function laggedPair(seconds: number, sampleRate: number, lagMs: number, seed = 7) {
  const samples = Math.round(sampleRate * seconds);
  const lagSamples = Math.round((Math.abs(lagMs) * sampleRate) / 1000);
  const master = pulseTrain(samples + lagSamples, sampleRate, seed);

  const micStart = lagMs >= 0 ? 0 : lagSamples;
  const backingStart = lagMs >= 0 ? lagSamples : 0;

  return {
    mic: toInt16(master.subarray(micStart, micStart + samples), 0.45, 0.004),
    backing: toInt16(master.subarray(backingStart, backingStart + samples), 0.9),
  };
}

/**
 * Same shape as `laggedPair`, but built from a regular beat instead of
 * irregular pulses, with vocal-like broadband noise riding on top of the mic
 * side. A song is never *just* its beat grid; the noise is what a real match
 * has to key on that a beat-multiple alias does not share.
 */
export function laggedBeatPair(
  seconds: number,
  sampleRate: number,
  lagMs: number,
  periodMs: number,
  seed = 7,
) {
  const samples = Math.round(sampleRate * seconds);
  const lagSamples = Math.round((Math.abs(lagMs) * sampleRate) / 1000);
  const master = beatTrain(samples + lagSamples, sampleRate, periodMs, seed);

  const micStart = lagMs >= 0 ? 0 : lagSamples;
  const backingStart = lagMs >= 0 ? lagSamples : 0;

  const micBeat = master.subarray(micStart, micStart + samples);
  const random = lcg(seed + 1);
  const micWithVoice = new Float64Array(samples);
  for (let i = 0; i < samples; i += 1) {
    micWithVoice[i] = micBeat[i] + (random() - 0.5) * 0.15;
  }

  return {
    mic: toInt16(micWithVoice, 0.45, 0.004),
    backing: toInt16(master.subarray(backingStart, backingStart + samples), 0.9),
  };
}

export async function sendPcmInChunks(client: RelayClient, pcm: Buffer, frameSamples = 960) {
  const frameBytes = frameSamples * 2;
  for (let offset = 0; offset < pcm.byteLength; offset += frameBytes) {
    client.sendPcm(pcm.subarray(offset, Math.min(pcm.byteLength, offset + frameBytes)));
    // Yield so the socket drains instead of building a multi-megabyte backlog.
    if ((offset / frameBytes) % 50 === 0) await sleep(0);
  }
}

/**
 * Gets audio genuinely moving on both sides. Calibration refuses to start
 * against a registered-but-silent client, because that spends the whole window
 * receiving nothing and says only that progress stopped.
 */
export async function primeStreams(backing: RelayClient, mic: RelayClient) {
  await Promise.all([
    sendPcmInChunks(backing, tone(0.5, 0.8)),
    sendPcmInChunks(mic, tone(0.5, 0.4)),
  ]);
}

/** Relay's /statusz, as an operator would read it. */
export async function statusz(server: RelayServer): Promise<any> {
  return (await fetch(server.httpUrl('/statusz'))).json();
}
