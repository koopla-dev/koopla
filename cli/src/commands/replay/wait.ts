// Asks the hub for a replay until its calls settle or the wait ends
// (ADR-0021 §10 step 6, spec cli-replay §4). Waiting on the client means a
// call held for an offline app never ties up a request on the hub.
import type { Replay } from "@koopla/spec/types";
import { HubError } from "../../hub/index.js";
import { HubUnreachableError, type Step } from "../../kit/index.js";
import { readRetry, waitingLabel } from "./copy.js";

/** How often the replay is read, and for how long (ADR-0021 §10). */
export const WAIT = {
  every: 500,
  for: 30_000,
  /** Reads that fail in a row before the wait gives up on the hub. */
  failures: 3,
} as const;

export interface Waited {
  /** The last replay read, or undefined when no read answered. */
  readonly replay: Replay | undefined;
  /** Nothing is pending or sending any more. */
  readonly settled: boolean;
  /** The last reads failed: the hub stopped answering. */
  readonly lost: boolean;
  /** From the start to the last read that answered, in ms. */
  readonly took: number;
}

export interface Waiter {
  /** GET /api/v1/replays/{id}. */
  readonly read: () => Promise<Replay>;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** The spinner's step: its label and its retry lines. */
  readonly step: Step;
  /** The hub's name, for the retry line. */
  readonly hub: string;
  /** How many calls the replay took. */
  readonly calls: number;
  /** When the replay started, on the same clock as now. */
  readonly started: number;
}

/** The calls still to settle: the hub's pending and sending. */
export const running = (r: Replay): number =>
  r.progress.pending + r.progress.sending;

/**
 * Reads the replay every 500 ms for up to 30 s, until nothing is pending or
 * sending. A read that fails prints a retry line; 3 in a row end the wait.
 */
export async function waitFor(w: Waiter): Promise<Waited> {
  const deadline = w.started + WAIT.for;
  let replay: Replay | undefined;
  let took = 0;
  let failures = 0;
  for (;;) {
    await w.sleep(WAIT.every);
    try {
      replay = await w.read();
      failures = 0;
      took = w.now() - w.started;
      const { progress } = replay;
      w.step.progress(
        waitingLabel(w.calls, {
          delivered: progress.delivered,
          failed: progress.failed,
          running: running(replay),
          untracked: progress.untracked,
        }),
      );
      if (running(replay) === 0)
        return { replay, settled: true, lost: false, took };
    } catch (error) {
      if (!(error instanceof HubUnreachableError || error instanceof HubError))
        throw error;
      failures++;
      if (failures >= WAIT.failures)
        return { replay, settled: false, lost: true, took };
      w.step.retrying(readRetry(w.hub, failures + 1, WAIT.failures));
    }
    if (w.now() >= deadline)
      return { replay, settled: false, lost: false, took };
  }
}
