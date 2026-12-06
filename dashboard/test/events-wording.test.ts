// matches() on ADR-0015 §4's cases, and the status words of spec §1 and §5.
import type { EventSummary } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import type { EventsQuery } from "../src/api/queries.js";
import { matches } from "../src/features/events/matches.js";
import {
  attemptWords,
  deliveryPill,
  millis,
  newEvents,
  optionName,
  rowPill,
  stepSub,
} from "../src/features/events/wording.js";
import { NOW } from "./data.js";
import {
  attempt,
  callId,
  delivery,
  detailOf,
  event,
  retryingDelivery,
  schemaMismatch,
} from "./events-data.js";

const none = new Set<string>();

describe("matches (ADR-0015 §4)", () => {
  const row = event(1, {
    app: "shop",
    event: "order.paid",
    status: "failed",
    deliveries: [
      delivery("invoice-on-order", "invoicer.create_invoice", {
        call: callId(42),
      }),
    ],
  });
  it.each<[string, EventsQuery, boolean]>([
    ["no filter", {}, true],
    ["app: the app it came from", { app: "shop" }, true],
    ["app: an app it calls", { app: "invoicer" }, true],
    ["app: another app", { app: "budget" }, false],
    ["rule: one of its deliveries' rules", { rule: "invoice-on-order" }, true],
    ["rule: another rule", { rule: "notes-to-crm" }, false],
    ["status: listed", { status: ["failed", "retrying"] }, true],
    ["status: not listed", { status: ["delivered"] }, false],
    ["status: empty list", { status: [] }, true],
    ["q: part of app.event", { q: "shop.order" }, true],
    ["q: in upper case", { q: "SHOP.ORDER" }, true],
    ["q: the event's name alone", { q: "paid" }, true],
    ["q: no part of it", { q: "invoice" }, false],
    ["q: the event id", { q: row.id }, true],
    ["q: part of the event id", { q: row.id.slice(0, 10) }, false],
    ["q: a call id", { q: callId(42) }, true],
    ["app and status, both true", { app: "shop", status: ["failed"] }, true],
    ["app and status, one false", { app: "shop", status: ["retrying"] }, false],
  ])("%s", (_, filter, want) => {
    expect(matches(row, filter)).toBe(want);
  });
});

describe("millis", () => {
  it.each([
    [38, "38 ms"],
    [999, "999 ms"],
    [1_000, "1.0 s"],
    [1_249, "1.2 s"],
    [10_000, "10 s"],
    [12_400, "12 s"],
  ])("%d ms reads %s", (ms, want) => {
    expect(millis(ms)).toBe(want);
  });
});

describe("the list's status pill (spec §1)", () => {
  const pill = (row: EventSummary, offline: ReadonlySet<string> = none) => {
    const p = rowPill(row, offline);
    return `${p.glyph} ${p.text} | ${p.spoken}`;
  };

  it("names the slowest delivery for a delivered row", () => {
    expect(
      pill(
        event(1, {
          deliveries: [
            delivery("a", "x.y"),
            delivery("b", "x.z", {
              last: {
                attempt: 1,
                outcome: "ok",
                startedAt: "2026-12-06T15:00:00.000Z",
                durationMs: 1_250,
              },
            }),
          ],
        }),
      ),
    ).toBe("✓ 1.2 s | delivered in 1.2 s");
  });

  it("counts the attempt waited for while retrying", () => {
    expect(
      pill(event(1, { status: "retrying", deliveries: [retryingDelivery()] })),
    ).toBe("↻ retrying 2/5 | retrying, attempt 2 of 5");
    expect(
      pill(
        event(1, {
          status: "retrying",
          deliveries: [retryingDelivery({ state: "sending", attempts: 3 })],
        }),
      ),
    ).toBe("↻ retrying 3/5 | retrying, attempt 3 of 5");
  });

  it("says sending, or queued when every waiting call's app is offline", () => {
    const row = event(1, {
      status: "pending",
      deliveries: [
        delivery("a", "crm.upsert", {
          state: "pending",
          attempts: 0,
          dueAt: "2026-12-06T15:00:00.000Z",
          last: null,
        }),
      ],
    });
    expect(pill(row)).toBe("◌ sending | sending");
    expect(pill(row, new Set(["crm"]))).toBe("◌ queued | queued");
  });

  it("words unmatched and failed rows", () => {
    expect(pill(event(1, { status: "unmatched", deliveries: [] }))).toBe(
      "– no rule | no rule matched",
    );
    expect(
      pill(event(1, { status: "failed", deliveries: [schemaMismatch()] })),
    ).toBe("✕ failed | failed");
  });
});

describe("an Overview line's pill (spec §1)", () => {
  const pill = (...args: Parameters<typeof deliveryPill>) => {
    const p = deliveryPill(...args);
    return `${p.glyph} ${p.text}`;
  };

  it.each([
    ["not_retryable", "output_invalid", "schema mismatch"],
    ["attempts_exhausted", "timeout", "timeout"],
    ["not_retryable", "app_error", "app error"],
    ["not_retryable", "refused", "refused"],
  ] as const)("a %s %s reads %s", (reason, outcome, why) => {
    expect(
      pill(
        schemaMismatch({
          reason,
          last: {
            attempt: 1,
            outcome,
            startedAt: "2026-12-06T15:00:00.000Z",
            durationMs: 1,
          },
        }),
        none,
      ),
    ).toBe(`✕ ${why}`);
  });

  it("names a map, an expiry and an unknown outcome", () => {
    expect(
      pill(schemaMismatch({ reason: "mapping_error", last: null }), none),
    ).toBe("✕ map failed");
    expect(pill(schemaMismatch({ reason: "expired" }), none)).toBe("✕ expired");
    expect(pill(schemaMismatch({ reason: "outcome_unknown" }), none)).toBe(
      "✕ outcome unknown",
    );
  });
});

describe("an attempt's words (spec §5)", () => {
  it.each([
    [attempt(), "200 OK in 38 ms"],
    [attempt({ httpStatus: 202, durationMs: 12 }), "202 Accepted in 12 ms"],
    [attempt({ outcome: "output_invalid" }), "output breaks contract v3.1.0"],
    [
      attempt({ outcome: "input_invalid" }),
      "input breaks contract v3.1.0 · not sent",
    ],
    [
      attempt({ outcome: "app_error", errorCode: -32001 }),
      "app error -32001 in 38 ms",
    ],
    [
      attempt({ outcome: "bad_response", httpStatus: 502 }),
      "bad response (HTTP 502) in 38 ms",
    ],
    [
      attempt({ outcome: "timeout", durationMs: 10_000 }),
      "timed out after 10 s",
    ],
    [attempt({ outcome: "unreachable" }), "unreachable"],
    [attempt({ outcome: "interrupted" }), "interrupted by a hub restart"],
    [
      attempt({ outcome: "refused", reason: "not_serving" }),
      "refused: app isn't serving calls",
    ],
  ])("%#", (a, want) => {
    expect(attemptWords(a)).toBe(want);
  });
});

describe("a call step's sub line (spec §5)", () => {
  const clock = () => "19:04:02";
  const sub = (
    d: Parameters<typeof detailOf>[0]["deliveries"][number],
    offline = none,
  ) => {
    const detail = detailOf(event(1, { deliveries: [d] }));
    const first = detail.deliveries[0];
    if (!first) throw new Error("no delivery");
    return stepSub(first, offline, clock);
  };

  it("words each state", () => {
    expect(sub(delivery("a", "x.y"))).toBe("200 OK in 38 ms");
    expect(
      sub(
        delivery("a", "x.y", {
          attempts: 3,
          last: {
            attempt: 3,
            outcome: "ok",
            startedAt: "2026-12-06T15:00:00.000Z",
            durationMs: 38,
          },
        }),
      ),
    ).toBe("200 OK in 38 ms · attempt 3 of 5");
    expect(sub(retryingDelivery())).toBe(
      "unreachable · retry 2 of 5 at 19:04:02",
    );
    expect(sub(retryingDelivery(), new Set(["old-crm"]))).toBe(
      "target offline · retry 2 of 5 at 19:04:02",
    );
    expect(sub(schemaMismatch())).toBe(
      "output breaks contract v3.1.0 · attempt 1 of 5",
    );
    expect(
      sub(schemaMismatch({ reason: "attempts_exhausted", attempts: 5 })),
    ).toBe("output breaks contract v3.1.0 · gave up after 5 of 5");
    expect(
      sub(schemaMismatch({ reason: "mapping_error", attempts: 0, last: null })),
    ).toBe("the rule's map failed · nothing was sent");
    expect(sub(schemaMismatch({ reason: "expired", attempts: 3 }))).toBe(
      "expired after 72 h · 3 of 5 attempts made",
    );
    expect(
      sub(schemaMismatch({ reason: "outcome_unknown", attempts: 2 })),
    ).toBe("no record of attempt 2 · not retried, the action isn't idempotent");
    expect(
      sub(
        delivery("a", "crm.y", {
          state: "pending",
          attempts: 0,
          dueAt: "2026-12-06T15:00:00.000Z",
          last: null,
        }),
        new Set(["crm"]),
      ),
    ).toBe("target offline · queued");
    expect(
      sub(
        delivery("a", "crm.y", { state: "sending", attempts: 1, last: null }),
      ),
    ).toBe("sending · attempt 1 of 5");
  });
});

describe("an option's name (spec §7)", () => {
  it("reads time, event, app, rules and status, with the date for an earlier day", () => {
    const today = event(1, {
      receivedAt: new Date(NOW - 60_000).toISOString(),
      app: "invoicer",
      event: "invoice.created",
      status: "failed",
      deliveries: [schemaMismatch()],
    });
    expect(optionName(today, none, NOW)).toMatch(
      /^\d\d:\d\d:\d\d, invoicer\.invoice\.created, from invoicer, 1 rule, failed$/,
    );
    const earlier = {
      ...today,
      receivedAt: new Date(NOW - 3 * 86_400_000).toISOString(),
    };
    expect(optionName(earlier, none, NOW)).toMatch(/^Dec 3, /);
  });
});

it("counts new events up to 999+", () => {
  expect(newEvents(1)).toBe("1 new event");
  expect(newEvents(37)).toBe("37 new events");
  expect(newEvents(1_000)).toBe("999+ new events");
});
