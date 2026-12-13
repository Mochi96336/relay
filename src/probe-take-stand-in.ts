import { isDeepStrictEqual } from 'node:util';

import type { BootProbeContext } from './boot-probe-runtime.js';

export type ProbeTakeEvidence = {
  context: BootProbeContext;
  /** A Take is recording, so no test chime may be played. */
  takeActive: boolean;
  /** No chime is out, and none is being analysed. */
  probeIdle: boolean;
  /** The probe measured this path, or gave up on it. */
  probeFinished: boolean;
  /** Content is collecting windows now. */
  contentCollecting: boolean;
  /** A content result is confirmed for the arrangement as it is. */
  contentConfirmed: boolean;
  /** Anything is applied, confirmed or provisional. */
  hasResult: boolean;
};

/**
 * Lets content calibrate a Take that began before the probe could.
 *
 * Content waits for the probe to finish, and the probe waits for the Take to
 * end. Recording about a second after taking the Mic, before the phone's clock
 * and a pause in the voice have let the chime out, therefore left the whole
 * Take on the estimate: 200 ms off in a simulated room where content, not kept
 * waiting, confirmed in 19 s.
 *
 * What content starts in the Take it may finish after it, and a result it
 * confirmed stands until the song or the capture changes: the end of a Take is
 * no reason to withdraw it. Without one, the probe has its turn.
 */
export class ProbeTakeStandIn {
  private context: BootProbeContext | null = null;

  /** Once per tick, before anything asks whether the probe is finished. */
  observe(evidence: ProbeTakeEvidence) {
    if (this.context !== null) {
      if (this.standsIn(evidence)) return;
      this.context = null;
    }
    // A result from before the Robot joined is retired first, as it always was.
    if (evidence.takeActive && evidence.probeIdle && !evidence.probeFinished && !evidence.hasResult) {
      this.context = { ...evidence.context };
    }
  }

  active(context: BootProbeContext) {
    return this.context !== null && isDeepStrictEqual(this.context, context);
  }

  private standsIn(evidence: ProbeTakeEvidence) {
    return !evidence.probeFinished && this.active(evidence.context)
      && (evidence.takeActive || evidence.contentCollecting || evidence.contentConfirmed);
  }
}
