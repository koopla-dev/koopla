// What a log line needs besides its transition (ADR-0036 §5): problems
// aren't in rows, so a failure that prints them, and an event that broke
// its contract, wait for GET /api/v1/events/{id}; a breaking version for
// its check's findings. The session reads them; a line whose read didn't
// arrive within 5 s prints without them.
import type {
  CallAttempt,
  CheckProblem,
  CompatFinding,
  DeliveryDetail,
  EventDetail,
} from "@koopla/spec/types";
import type { Transition } from "../model/index.js";

export interface Reads {
  /** The event's detail, for a delivery or an event that broke its contract. */
  readonly detail?: EventDetail;
  /** The breaking findings of a published version. */
  readonly findings?: readonly CompatFinding[];
}

/** Outcomes whose failure has problems to print. */
const WITH_PROBLEMS = new Set([
  "output_invalid",
  "input_invalid",
  "bad_response",
]);

/** Which read a transition's line waits for, if any. */
export function readFor(
  tr: Transition,
):
  | { readonly kind: "event"; readonly id: string }
  | { readonly kind: "check"; readonly app: string }
  | null {
  switch (tr.kind) {
    case "failed":
      return tr.delivery.reason === "mapping_error" ||
        WITH_PROBLEMS.has(tr.delivery.last?.outcome ?? "ok")
        ? { kind: "event", id: tr.event.id }
        : null;
    case "not-routed":
      return tr.why === "contract" ? { kind: "event", id: tr.event.id } : null;
    case "published":
      return tr.breaks.length > 0 ? { kind: "check", app: tr.app.app } : null;
    default:
      return null;
  }
}

/** The delivery's detail in the read, by its call. */
export function deliveryIn(
  reads: Reads,
  call: string,
): DeliveryDetail | undefined {
  return reads.detail?.deliveries.find((d) => d.call === call);
}

/** The newest attempt the read recorded, which has the full facts. */
export function lastAttempt(
  reads: Reads,
  call: string,
  attempt: number | undefined,
): CallAttempt | undefined {
  const calls = deliveryIn(reads, call)?.calls ?? [];
  return calls.find((c) => c.attempt === attempt) ?? calls.at(-1);
}

/** A delivery's problems: its map's, or its last attempt's. */
export function deliveryProblems(
  reads: Reads,
  call: string,
  attempt: number | undefined,
): readonly CheckProblem[] {
  return (
    deliveryIn(reads, call)?.problems ??
    lastAttempt(reads, call, attempt)?.problems ??
    []
  );
}
