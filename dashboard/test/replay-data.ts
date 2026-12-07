// Builders for replays (ADR-0024 §9) and rule sets, for the replay tests.
import type {
  ActiveRule,
  DeliveryReplay,
  DeliverySummary,
  Replay,
  ReplayFailure,
  ReplayItem,
  RuleSet,
} from "@koopla/spec/types";
import { iso, NOW } from "./data.js";
import { eventId, schemaMismatch } from "./events-data.js";

export const REPLAY_ID = "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S";

/** A replay of 3 calls to budget.add_row, all still pending. */
export function replay(patch: Partial<Replay> = {}): Replay {
  return {
    id: REPLAY_ID,
    at: iso(NOW - 60_000),
    actor: "operator",
    token: "tok_9c1e4be27a10c9d3",
    against: "original",
    select: { app: "budget" },
    count: 3,
    progress: { pending: 3, sending: 0, delivered: 0, failed: 0, untracked: 0 },
    failures: [],
    ...patch,
  };
}

/** A call of the replay that failed again on a schema mismatch. */
export function failure(patch: Partial<ReplayFailure> = {}): ReplayFailure {
  return {
    call: "call_01",
    event: eventId(2),
    app: "budget",
    action: "add_row",
    reason: "not_retryable",
    last: {
      attempt: 2,
      startedAt: iso(NOW - 30_000),
      durationMs: 40,
      outcome: "output_invalid",
    },
    ...patch,
  };
}

/** What a delivery says of the replay that moved it. */
export function deliveryReplay(
  patch: Partial<DeliveryReplay> = {},
): DeliveryReplay {
  return {
    id: REPLAY_ID,
    at: iso(NOW - 60_000),
    actor: "operator",
    against: "original",
    base: 1,
    ...patch,
  };
}

/**
 * The schema-mismatch call after a replay moved it: no reason, since only
 * a failed delivery has one, and the replay unless patched.
 */
export function replayedCall(
  patch: Partial<DeliverySummary> = {},
): DeliverySummary {
  const d: DeliverySummary = {
    ...schemaMismatch(),
    state: "pending",
    replay: deliveryReplay(),
    ...patch,
  };
  delete d.reason;
  return d;
}

/** A rule of a set, with its digest standing for its document. */
export function activeRule(
  rule: string,
  digest = `sha256:${rule}`,
  patch: Partial<ActiveRule> = {},
): ActiveRule {
  return {
    rule,
    on: "invoicer.invoice.created",
    call: "budget.add_row",
    source: `rules/${rule}.yaml`,
    digest,
    definition: { id: rule },
    ...patch,
  };
}

/** A rule set at a revision, applied a day before NOW unless patched. */
export function ruleSet(
  revision: number,
  rules: ActiveRule[],
  patch: Partial<RuleSet> = {},
): RuleSet {
  return {
    revision,
    appliedAt: iso(NOW - 24 * 60 * 60_000),
    commit: "main@4f2a91c",
    rules,
    ...patch,
  };
}

/** A planned call; skip null unless patched. */
export function item(patch: Partial<ReplayItem> = {}): ReplayItem {
  return {
    call: "call_01",
    event: eventId(2),
    receivedAt: iso(NOW - 120_000),
    rule: "invoice-to-budget",
    app: "budget",
    action: "add_row",
    ruleSet: { from: 3, to: 3 },
    reason: "not_retryable",
    attempts: 1,
    last: null,
    skip: null,
    ...patch,
  };
}
