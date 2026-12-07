// One status per rule (ADR-0023 §6). The Rules page, Overview's Rules panel
// and Apps › Rule lanes all read it, so a rule a contract paused reads
// paused everywhere.
import type { RuleCall, RuleState, RuleStates } from "@koopla/spec/types";

/** A rule's status. Pinned and draft are marks beside it, not statuses. */
export type RuleStatus = "paused" | "failing" | "retrying" | "active";

/**
 * The first that holds: paused while the rule has a pause of any cause;
 * failing when its last call didn't end ok and isn't being retried;
 * retrying while it is; active otherwise, including a rule that hasn't run.
 */
export function ruleStatus(
  state: RuleState | undefined,
  lastCall: RuleCall | null | undefined,
): RuleStatus {
  if (state !== undefined && state.pauses.length > 0) return "paused";
  if (lastCall?.retrying === true) return "retrying";
  if (lastCall != null && lastCall.outcome !== "ok") return "failing";
  return "active";
}

/** GET /api/v1/rules/state by rule id. */
export function statesById(
  states: RuleStates | undefined,
): ReadonlyMap<string, RuleState> {
  return new Map(states?.rules.map((s) => [s.rule, s]));
}

/**
 * Overview's Rules panel order (dashboard-rules.md §13): failing, then
 * paused, then retrying, then active.
 */
export const STATUS_RANK: Record<RuleStatus, number> = {
  failing: 0,
  paused: 1,
  retrying: 2,
  active: 3,
};
