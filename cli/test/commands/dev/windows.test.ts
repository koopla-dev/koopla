// The view's counts (ADR-0036 §5) on a fake clock: one-second buckets over
// 300 s, /m, the sparklines, ev/s and LAST 5 MIN's p95 (nearest rank).
import { describe, expect, it } from "vitest";
import type { DeliveryTransition } from "../../../src/commands/dev/model/index.js";
import {
  emptyWindows,
  lastFive,
  percentile,
  record,
  spark,
  total,
} from "../../../src/commands/dev/model/windows.js";
import { T0, attempt, delivery, event, evt } from "./fixtures.js";

const toBudget = delivery({
  rule: "invoice-to-budget",
  app: "budget",
  action: "add_row",
});

function received(at: number, app = "shop"): DeliveryTransition {
  return {
    kind: "received",
    at,
    event: event({
      id: evt(at - T0),
      app,
      receivedAt: new Date(at).toISOString(),
    }),
  };
}

function call(
  kind: "delivered" | "failed" | "retrying",
  at: number,
  durationMs: number,
  outcome: "ok" | "output_invalid" | "input_invalid" = "ok",
): DeliveryTransition {
  const d = {
    ...toBudget,
    state: kind === "retrying" ? ("pending" as const) : kind,
    attempts: 1,
    last: attempt(1, at - durationMs, { durationMs, outcome }),
  };
  const e = event({ id: evt(at - T0), deliveries: [d] });
  return kind === "retrying"
    ? { kind, at, event: e, delivery: d, attempt: 1 }
    : { kind, at, event: e, delivery: d };
}

describe("windows", () => {
  it("counts an app's events and the calls to it, per second, at the hub's times", () => {
    const now = T0 + 60_000;
    const w = record(
      emptyWindows,
      [
        received(T0 + 1_500),
        received(T0 + 59_999),
        call("delivered", T0 + 30_000, 40),
        call("failed", T0 + 59_000, 900),
      ],
      now,
    );
    expect(total(w.apps.get("shop"), now, 60, ["events"])).toBe(2);
    expect(total(w.apps.get("budget"), now, 60, ["calls"])).toBe(2);
    expect(total(w.rules.get("invoice-to-budget"), now, 60, ["ok"])).toBe(1);
    expect(total(w.rules.get("invoice-to-budget"), now, 60, ["failed"])).toBe(
      1,
    );
    // The last 10 s hold one event and one call.
    expect(total(w.apps.get("shop"), now, 10, ["events", "calls"])).toBe(1);
  });

  it("forgets what is older than 300 s, and counts a time ahead of the clock as now", () => {
    const now = T0 + 400_000;
    const w = record(emptyWindows, [received(T0), received(now + 2_000)], now);
    expect(total(w.hub, now, 300, ["events"])).toBe(1);
    expect(total(w.hub, now, 1, ["events"])).toBe(1);
    // A slot reused after 300 s no longer counts the second it held before.
    const later = record(w, [received(now + 300_000)], now + 300_000);
    expect(total(later.hub, now + 300_000, 300, ["events"])).toBe(1);
  });

  it("splits sparklines into buckets, oldest first, the last ending now", () => {
    const now = T0 + 70_000 - 1;
    const w = record(
      emptyWindows,
      [
        received(T0),
        received(T0 + 9_999),
        received(T0 + 10_000),
        received(now),
      ],
      now,
    );
    expect(spark(w.hub, now, 7, 10, ["events"])).toEqual([2, 1, 0, 0, 0, 0, 1]);
    // ev/s: the last 5 s, averaged; 12 buckets of 5 s.
    expect(total(w.hub, now, 5, ["events"]) / 5).toBe(0.2);
    expect(spark(w.hub, now, 12, 5, ["events"])).toHaveLength(12);
  });

  it("takes LAST 5 MIN's p95 by nearest rank, leaving out attempts that sent nothing", () => {
    const now = T0 + 100_000;
    const transitions = Array.from({ length: 20 }, (_, i) =>
      call(i < 18 ? "delivered" : "failed", T0 + i * 1000, (i + 1) * 10),
    );
    transitions.push(call("failed", T0 + 50_000, 0, "input_invalid"));
    const five = lastFive(
      record(emptyWindows, transitions, now).rules.get("invoice-to-budget"),
      now,
    );
    expect(five).toEqual({ ok: 18, failed: 3, p95: 190 });
    expect(lastFive(undefined, now)).toEqual({ ok: 0, failed: 0, p95: null });
  });

  it.each([
    [[41], 41],
    [[1, 2, 3, 4], 4],
    [Array.from({ length: 100 }, (_, i) => i + 1), 95],
    [[], null],
  ])("percentile(%j, 95) is %s", (values, p95) => {
    expect(percentile(values, 95)).toBe(p95);
  });
});
