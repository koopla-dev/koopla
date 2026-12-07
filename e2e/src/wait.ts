import { setTimeout as sleep } from "node:timers/promises";
import type { Child } from "./child.ts";

/** Every wait polls this often (ADR-0018 §4). */
const pollMs = 100;

/** One look at what a wait waits for. */
export type Probe<T> =
  | { readonly done: true; readonly value: T }
  | { readonly done: false; readonly seen: string };

/**
 * Polls until the probe is done, and returns its value. It fails when the
 * time runs out, or as soon as a watched child exits, naming the step and
 * what it last saw. A probe that throws counts as not done.
 */
export async function until<T>(
  step: string,
  timeoutMs: number,
  probe: () => Promise<Probe<T>>,
  watched: readonly Child[] = [],
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let seen: string;
  for (;;) {
    try {
      const result = await probe();
      if (result.done) return result.value;
      seen = result.seen;
    } catch (error) {
      seen = describe(error);
    }
    const exited = watched.find((child) => child.exited !== undefined);
    if (exited !== undefined) {
      throw new Error(`${step}: ${String(exited.exited)}. Last seen: ${seen}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `${step}: still waiting after ${String(timeoutMs / 1000)} s. Last seen: ${seen}`,
      );
    }
    await sleep(pollMs);
  }
}

/** An error and its cause, such as fetch's ECONNREFUSED. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}
