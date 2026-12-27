import vm from 'node:vm';
// @ts-expect-error browser helper has no declaration file; the page uses the JS module directly.
import { shouldRequestAudioResume } from '../../public/audio-context-recovery.js';
import { CaptureClockRecovery } from '../../public/capture-clock-recovery.js';
import { classifyCaptureDispatch } from '../../public/capture-dispatch.js';
import { MicCaptureRecoveryWatchdog } from '../../public/mic-capture-recovery.js';
import { MicSilenceEvidence, type MicSilenceReport } from '../../public/mic-silence-evidence.js';
import type { MicCaptureGraph } from '../../public/mic-capture-graph.js';
import { PublisherSession } from '../../public/publisher-session.js';
import { FakeClock } from './fake-clock.js';
import { functionCode, readSourceContract, variableInitializerCode } from './source-contract.js';

const app = readSourceContract('public/app.js');
const STEP_MS = 10;
const CHUNK_MS = 20;

/** What the worklet of a graph sends for one 20 ms chunk. */
export type Capture = 'voice' | 'padding' | 'nothing';

export type PhoneContext = {
  /** Context seconds per wall-clock second, while it says it is running. */
  clockRate?: number;
  /** `false`: resume() is accepted and nothing follows. */
  starts?: boolean;
  /** `graphMs`: since the graph was installed. `graph`: 0 for the context's first. */
  capture: (graphMs: number, graph: number, nowMs: number) => Capture;
};

type Context = PhoneContext & {
  state: string;
  currentTime: number;
  sampleRate: number;
  graphs: number;
};
type Graph = MicCaptureGraph & { installedAtMs: number; index: number; gapMs: number };

/**
 * A phone whose Mic breaks on cue. The Mic page's own recovery code runs
 * unchanged (app.js functions and the modules they use) on a clock the test
 * advances; only the browser is made up.
 */
export async function micRecoveryPhone({ contexts: plan, listenLeavesAfterMs = 0, workletLoadsAfterMs = 0, listenClockRate = 1 }: {
  /** One entry per AudioContext the page makes; the last one repeats. */
  contexts: PhoneContext[];
  /** How long Listen takes to leave the shared output. */
  listenLeavesAfterMs?: number;
  workletLoadsAfterMs?: number;
  /** null: the page has no Listen. */
  listenClockRate?: number | null;
}) {
  const clock = new FakeClock();
  const journal: string[] = [];
  const silences: Array<MicSilenceReport & { repair: string }> = [];
  const contexts: Context[] = [];
  const track = { muted: false };
  const stream = { getTracks: () => [], getAudioTracks: () => [track] } as unknown as MediaStream;
  const session = new PublisherSession({ closeMedia() {} });
  // While something else has the phone's audio, no context runs.
  let audioTaken = false;
  let inCall = false;
  const note = (event: string) => { journal.push(`${clock.now} ${event}`); };

  class PhoneAudioContext extends EventTarget {
    state = 'suspended';
    currentTime = 0;
    sampleRate = 48_000;
    graphs = 0;
    audioWorklet = {
      addModule: () => new Promise<void>((loaded) => { clock.setTimeout(loaded, workletLoadsAfterMs); }),
    };
    constructor() {
      super();
      Object.assign(this, plan[Math.min(contexts.length, plan.length - 1)]);
      contexts.push(this as unknown as Context);
    }
    become(state: string) {
      if (this.state === state || this.state === 'closed') return;
      this.state = state;
      this.dispatchEvent(new Event('statechange'));
    }
    resume() {
      if ((this as unknown as Context).starts !== false && !audioTaken) {
        this.become('running');
        return Promise.resolve();
      }
      if (!inCall) return new Promise<void>(() => {});
      this.become('interrupted');
      return Promise.reject(new Error('no audio during a call'));
    }
    async close() { this.state = 'closed'; }
  }

  const page: Record<string, any> = {
    AudioContext: PhoneAudioContext,
    ArrayBuffer,
    MIC_CAPTURE_WATCHDOG_INTERVAL_MS: 250,
    captureInputGapSamples: 0,
    captureInputMuted: false,
    capturePacketSequence: 0,
    captureSampleCursor: 0,
    captureWatchdogTimer: null,
    latestLocalMicLevel: null,
    sampleSongCapture: null,
    captureClockRecovery: new CaptureClockRecovery(),
    micSilenceEvidence: new MicSilenceEvidence(),
    MicCaptureRecoveryWatchdog,
    publisherSession: session,
    micCodecConfig: { opus: false },
    document: { visibilityState: 'visible' },
    performance: { now: () => clock.now },
    console: { warn() {}, error() {} },
    ...{ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
    ...{ setInterval: clock.setInterval, clearInterval: clock.clearInterval },
    classifyCaptureDispatch,
    shouldRequestAudioResume,
    calibrationProbePlayback: { retire() {} },
    micBitratePolicy: { reset() {} },
    audioTransport: {
      resetStats() {}, noteSourceIneligibleBoundary() {},
      sendControlJson({ type, ...silence }: any) { if (type === 'mic-silent') silences.push(silence); },
    },
    captureGraphIsCurrent: (graph: Graph) => session.isCurrentGraph(graph),
    announceCaptureRecovered: () => note('recovered'),
    noteCaptureDispatch() {}, resetUplinkEvidence() {}, returnCaptureBuffer() {},
    sendAudioUplinkHealth() {}, submitMicVisualAnalysis() {},
    restartPublisherConnectionForGeneration() {},
    dispatchRelayEvent(type: string, detail: any) {
      if (type === 'relay-microphone-capture-generation') note(detail.reason);
      if (type === 'relay-listen-clock' && listenClockRate !== null) {
        detail.report({ state: 'running', seconds: clock.now * listenClockRate / 1_000 });
      }
      if (type === 'relay-release-audio-output') {
        detail.waitUntil(new Promise<void>((left) => { clock.setTimeout(left, listenLeavesAfterMs); }));
      }
    },
    installCaptureGraph(sessionEpoch: number, graphStream: MediaStream, context: Context) {
      const graph = {
        epoch: session.graphEpoch + 1, sessionEpoch, stream: graphStream, context,
        captureClockOriginContextTime: context.currentTime,
        installedAtMs: clock.now, index: context.graphs, gapMs: 0, dispose() {},
      } as unknown as Graph;
      context.graphs += 1;
      return session.adoptGraph(sessionEpoch, graph) ? graph : null;
    },
    async finishMicrophoneSession(reason: string) {
      note(`ended: ${reason}`);
      session.retire();
      page.stopCaptureWatchdog();
      page.micCaptureRecovery.stop();
    },
  };
  vm.createContext(page);
  page.micCaptureRecovery = vm.runInContext(variableInitializerCode(app, 'micCaptureRecovery'), page);
  for (const name of [
    'captureSnapshot', 'readListenClock', 'reportMicSilence', 'startCaptureWatchdog', 'stopCaptureWatchdog', 'advanceCaptureGeneration',
    'handleCaptureWorkletMessage', 'isCurrentPublisherSession', 'isCurrentPublisherCapture',
    'resumePublisherAudioContext', 'beginCaptureRecovery', 'recoverPublisherAudio',
    'notePublisherBackgrounded', 'rebuildPublisherAudioContext', 'rebuildPublisherCaptureGraph',
  ]) vm.runInContext(functionCode(app, name), page);
  vm.runInContext(`async ${functionCode(app, 'releaseSharedAudioOutput')}`, page);

  const settle = () => new Promise<void>((resolve) => { setImmediate(resolve); });
  const send = (data: object, graph: Graph) => page.handleCaptureWorkletMessage({ data }, graph);

  // The Mic opens on its first context, as startPublisher() leaves it.
  const first = new PhoneAudioContext();
  first.state = 'running';
  first.addEventListener('statechange', () => {
    if (session.context === first as unknown && shouldRequestAudioResume(first.state)) {
      page.beginCaptureRecovery(`context-${first.state}`);
    }
  });
  const epoch = session.activate(session.beginStartup(), {
    stream, context: first as unknown as AudioContext, encoder: { encode: () => true, reset() {}, setBitrate() {}, close() {} } as never,
  })!;
  page.micCaptureRecovery.start(page.captureSnapshot(), 'startup');
  page.installCaptureGraph(epoch, stream, first);
  page.startCaptureWatchdog(epoch, session.generation);

  function deliver() {
    const graph = session.graph as Graph | null;
    const context = session.context as unknown as Context | null;
    if (!graph || context?.state !== 'running') return;
    const sent = context.capture(clock.now - graph.installedAtMs, graph.index, clock.now);
    if (sent === 'nothing') return;
    // The worklet reports a missing input after about a second of padding, and
    // its return with the first voice.
    if (sent === 'padding') {
      graph.gapMs += CHUNK_MS;
      if (graph.gapMs % 1_060 === 0) send({ type: 'input-gap', quanta: 400, samples: 51_200, recovered: false }, graph);
    } else if (graph.gapMs > 0) {
      graph.gapMs = 0;
      send({ type: 'input-gap', quanta: 1, samples: 128, recovered: true }, graph);
    }
    send({ type: 'pcm', buffer: new ArrayBuffer(1_920), capturedAtContextTime: context.currentTime }, graph);
  }

  function takeAudio(taken: boolean) {
    audioTaken = taken;
    // Given back, a context waits for the page to resume it.
    const [from, to] = taken ? ['running', 'interrupted'] : ['interrupted', 'suspended'];
    for (const context of contexts) {
      if (context.state === from) (context as unknown as PhoneAudioContext).become(to);
    }
  }

  return {
    /** `<ms> <reason>` for every new capture, recovery and end of the Mic. */
    journal,
    /** What the page told Relay about each silence, before its repair. */
    silences,
    contexts,
    session,
    async run(ms: number) {
      for (const until = clock.now + ms; clock.now < until;) {
        for (const context of contexts) {
          if (context.state === 'running') context.currentTime += (STEP_MS / 1_000) * (context.clockRate ?? 1);
        }
        clock.advance(STEP_MS);
        await settle();
        if (clock.now % CHUNK_MS === 0) deliver();
      }
    },
    call(on: boolean) {
      inCall = on;
      takeAudio(on);
    },
    /** Behind another app. `playsOn`: the phone lets the page keep its audio. */
    background(on: boolean, { playsOn = false } = {}) {
      page.document.visibilityState = on ? 'hidden' : 'visible';
      if (on) page.notePublisherBackgrounded();
      if (!playsOn) takeAudio(on);
      if (!on) page.recoverPublisherAudio();
    },
    /** The phone mutes the track, as for Siri. */
    mute(on: boolean, { playsOn = false } = {}) {
      if (!playsOn) takeAudio(on);
      track.muted = on;
      page.captureInputMuted = on;
      page.beginCaptureRecovery(on ? 'input-muted' : 'input-unmuted');
    },
  };
}
