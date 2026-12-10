import { youtubeErrorMeansUnplayable } from '../shared/robot-player-errors.js';
import type { RobotPlayerError } from './relay-status-projection.js';

/**
 * How long an "unplayable" YouTube error must stand before the room is told.
 *
 * A Robot reload after an HTML5 player fault (errorCode 5) can report
 * errorCode 2 on the same video for a moment, and 2 reads as unplayable:
 * every page showed the critical "the Robot cannot play this video, change
 * the song" issue and cleared it within the same second (3 times in 30 days
 * to 2026-12-06, once in a 9-singer session). A video that really cannot be
 * played keeps reporting it, so it is shown 2.5 s later instead.
 */
export const UNPLAYABLE_STEADY_MS = 2_500;

type Timers = {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const same = (a: RobotPlayerError | null, b: RobotPlayerError | null) => (
  a === b || (a !== null && b !== null && a.videoId === b.videoId && a.code === b.code)
);

/**
 * What the room is told about the Robot player's error. Anything else, and
 * the error clearing, is published at once; an unplayable error only after
 * it has stood for UNPLAYABLE_STEADY_MS.
 */
export class RobotPlayerErrorReport {
  #published: RobotPlayerError | null = null;
  #held: { error: RobotPlayerError; handle: unknown } | null = null;

  constructor(
    private readonly publish: (error: RobotPlayerError | null) => void,
    private readonly timers: Timers = {
      setTimeout: (callback, ms) => {
        const handle = setTimeout(callback, ms);
        handle.unref?.();
        return handle;
      },
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    },
    private readonly steadyMs = UNPLAYABLE_STEADY_MS,
  ) {}

  /** What the room has been told. */
  get current() {
    return this.#published;
  }

  note(next: RobotPlayerError | null) {
    if (this.#held && same(next, this.#held.error)) return;
    if (this.#held) {
      this.timers.clearTimeout(this.#held.handle);
      this.#held = null;
    }
    if (same(next, this.#published)) return;
    if (next !== null && youtubeErrorMeansUnplayable(next.code)) {
      const error = next;
      this.#held = {
        error,
        handle: this.timers.setTimeout(() => {
          this.#held = null;
          this.#set(error);
        }, this.steadyMs),
      };
      return;
    }
    this.#set(next);
  }

  #set(error: RobotPlayerError | null) {
    this.#published = error;
    this.publish(error);
  }
}
