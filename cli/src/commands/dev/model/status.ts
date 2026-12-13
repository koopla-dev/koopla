// Where a delivery stands, as data (spec cli-dev §6.2): copy.ts words it.
// Derived from its stored state as the Events page derives it
// (dashboard-events §1), counting the current run (ADR-0024 §9).
import type {
  CallOutcome,
  DeliverySummary,
  EventSummary,
} from "@koopla/spec/types";
import { runAttempts, type FailReason } from "../copy.js";

export type RowStatus =
  | { readonly kind: "delivered"; readonly ms: number | null }
  | { readonly kind: "retrying"; readonly attempt: number; readonly of: number }
  | { readonly kind: "sending" }
  | { readonly kind: "queued" }
  | { readonly kind: "paused" }
  | { readonly kind: "no-rule" }
  | { readonly kind: "contract" }
  | {
      readonly kind: "failed";
      readonly reason: FailReason;
      readonly outcome: CallOutcome | null;
    };

/**
 * A delivery's status. Retrying is a second or later attempt of its run,
 * waited for or in flight, numbered as the attempt being made or waited
 * for. A first attempt waiting for an offline app is queued.
 */
export function deliveryStatus(
  d: DeliverySummary,
  offline: boolean,
): RowStatus {
  const run = runAttempts(d);
  switch (d.state) {
    case "delivered":
      return { kind: "delivered", ms: d.last?.durationMs ?? null };
    case "failed":
      return {
        kind: "failed",
        reason: d.reason ?? "not_retryable",
        outcome: d.last?.outcome ?? null,
      };
    case "paused":
      return { kind: "paused" };
    case "pending":
      if (run >= 1)
        return { kind: "retrying", attempt: run + 1, of: d.maxAttempts };
      return offline ? { kind: "queued" } : { kind: "sending" };
    case "sending":
      return run >= 2
        ? { kind: "retrying", attempt: run, of: d.maxAttempts }
        : { kind: "sending" };
  }
}

/** The status of an event's one row when it has no delivery. */
export function eventStatus(e: EventSummary): RowStatus {
  return e.valid ? { kind: "no-rule" } : { kind: "contract" };
}
