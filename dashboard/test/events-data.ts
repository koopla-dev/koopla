// Builders for the Events bodies (ADR-0015 §3, §5, §6), for the feed, page
// and panel tests.
import type {
  CallAttempt,
  DeliveryDetail,
  DeliverySummary,
  EventDetail,
  EventPage,
  EventStats,
  EventSummary,
} from "@koopla/spec/types";
import { iso, NOW } from "./data.js";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * An event id that sorts by n: evt_ and 26 characters. A larger n is a
 * newer event.
 */
export function eventId(n: number): string {
  let s = "";
  let v = n;
  for (let i = 0; i < 6; i++) {
    s = (CROCKFORD[v % 32] ?? "0") + s;
    v = Math.floor(v / 32);
  }
  return `evt_01M95W${s}${"0".repeat(14)}`;
}

/** A call id from a number: call_ and 32 hex characters. */
export const callId = (n: number) => `call_${n.toString(16).padStart(32, "0")}`;

/** A delivery, delivered first try in 38 ms unless patched. */
export function delivery(
  rule: string,
  call: string,
  patch: Partial<DeliverySummary> = {},
): DeliverySummary {
  const [app = "budget", action = "add_row"] = call.split(".");
  return {
    rule,
    call: callId(rule.length * 7919 + call.length),
    app,
    action,
    state: "delivered",
    attempts: 1,
    maxAttempts: 5,
    replay: null,
    last: {
      attempt: 1,
      outcome: "ok",
      startedAt: iso(NOW - 1_000),
      durationMs: 38,
    },
    ...patch,
  };
}

/** Event number n, received n seconds before NOW's minute ends, unless patched. */
export function event(
  n: number,
  patch: Partial<EventSummary> = {},
): EventSummary {
  return {
    id: eventId(n),
    app: "shop",
    event: "order.paid",
    receivedAt: iso(NOW - (1_000 - n) * 1_000),
    valid: true,
    status: "delivered",
    changes: 1,
    deliveries: [delivery("invoice-on-order", "invoicer.create_invoice")],
    ...patch,
  };
}

/** A page of events, newest first. */
export function page(
  events: EventSummary[],
  next: string | null = null,
): EventPage {
  return { events: [...events].sort((a, b) => (a.id < b.id ? 1 : -1)), next };
}

/** A failed delivery whose output broke the contract on its first attempt. */
export const schemaMismatch = (
  patch: Partial<DeliverySummary> = {},
): DeliverySummary =>
  delivery("invoice-to-budget", "budget.add_row", {
    state: "failed",
    reason: "not_retryable",
    last: {
      attempt: 1,
      outcome: "output_invalid",
      startedAt: iso(NOW - 2_000),
      durationMs: 38,
    },
    ...patch,
  });

/** A delivery waiting for its second attempt. */
export const retryingDelivery = (
  patch: Partial<DeliverySummary> = {},
): DeliverySummary =>
  delivery("notes-to-crm", "old-crm.upsert_contact", {
    state: "pending",
    attempts: 1,
    dueAt: iso(NOW + 42_000),
    last: {
      attempt: 1,
      outcome: "unreachable",
      startedAt: iso(NOW - 3_000),
      durationMs: 12,
    },
    ...patch,
  });

/**
 * A delivery held while its rule is paused: matched, not mapped, no
 * attempt (ADR-0022 §6).
 */
export const pausedDelivery = (
  patch: Partial<DeliverySummary> = {},
): DeliverySummary =>
  delivery("invoice-to-budget", "budget.add_row", {
    state: "paused",
    attempts: 0,
    last: null,
    ...patch,
  });

/** An attempt record, as the detail lists it. */
export function attempt(patch: Partial<CallAttempt> = {}): CallAttempt {
  return {
    attempt: 1,
    startedAt: iso(NOW - 1_000),
    durationMs: 38,
    outcome: "ok",
    httpStatus: 200,
    version: "3.1.0",
    response: { jsonrpc: "2.0", id: "x", result: { ok: true } },
    ...patch,
  };
}

/** The detail of a row: its payload, each delivery's input and attempts. */
export function detailOf(
  row: EventSummary,
  patch: Partial<EventDetail> = {},
  calls: (d: DeliverySummary) => CallAttempt[] = (d) =>
    d.last === null
      ? []
      : [
          attempt({
            attempt: d.last.attempt,
            outcome: d.last.outcome,
            durationMs: d.last.durationMs,
            startedAt: d.last.startedAt,
          }),
        ],
): EventDetail {
  return {
    ...row,
    version: "1.2.0",
    payload: { id: "INV-2041", amount: 129.9, currency: "EUR", paid: true },
    ruleSet: row.valid ? 3 : null,
    ...(!row.valid && {
      problems: [
        { code: "required", at: "/payload/id", message: "id is required" },
      ],
    }),
    deliveries: row.deliveries.map((d): DeliveryDetail => ({
      ...d,
      ...(d.reason === "mapping_error"
        ? {
            problems: [
              {
                code: "mapping_error",
                at: "/map/amount",
                message: "amount is not a number",
              },
            ],
          }
        : // A paused delivery waits to be mapped (ADR-0022 §6).
          d.state === "paused"
          ? {}
          : { input: { amount: 129.9 } }),
      calls: calls(d),
    })),
    ...patch,
  };
}

/** Stats for the last hour: 512 events, 4 failed, 98.9% first try. */
export function stats(patch: Partial<EventStats> = {}): EventStats {
  const buckets = Array.from({ length: 60 }, (_, i) => ({
    events: 8 + (i % 3),
    delivered: 8 + (i % 3) - (i % 15 === 0 ? 1 : 0),
    failed: i % 15 === 0 ? 1 : 0,
  }));
  return {
    at: iso(NOW),
    range: "1h",
    bucketSeconds: 60,
    buckets,
    events: 512,
    failed: 4,
    deliveredFirstTry: 0.98949,
    ...patch,
  };
}
