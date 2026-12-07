// The e2e fake hub moves a replayed call on as the hub would (BORG-485):
// sending starts the run's next attempt and the outcome after it ends that
// same attempt, so the screenshots count attempts as the product does.
import type { CallAttempt, DeliverySummary } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import { settleDelivery, type Settle } from "../e2e/fake-hub.ts";
import { stepSub } from "../src/features/events/wording.js";
import { iso, NOW } from "./data.js";
import { detailOf, event } from "./events-data.js";
import { replayedCall } from "./replay-data.js";

const none = new Set<string>();

/** Runs settle() steps on a fresh replay of a call tried once before. */
function run(...steps: Settle[]) {
  let d = replayedCall();
  const calls: CallAttempt[] = [];
  steps.forEach((how, i) => {
    const settled = settleDelivery(d, how, iso(NOW + i * 1_000));
    d = settled.delivery;
    calls.push(...settled.added);
  });
  return { d, calls, sub: sub(d, calls) };
}

/** The call step's sub line in the detail's timeline. */
function sub(d: DeliverySummary, calls: CallAttempt[]): string {
  const detail = detailOf(event(2, { deliveries: [d] }), {}, () => calls)
    .deliveries[0];
  if (!detail) throw new Error("no delivery");
  return stepSub(detail, none);
}

describe("the fake hub's settle()", () => {
  it("delivered after sending is the run's first attempt", () => {
    const { d, calls, sub } = run("sending", "delivered");
    expect(d.state).toBe("delivered");
    expect(d.attempts).toBe(2);
    expect(d.last?.attempt).toBe(2);
    expect(calls.map((c) => c.attempt)).toEqual([2]);
    expect(sub).toBe("200 OK in 64 ms");
  });

  it("sending records no attempt and reads attempt 1 of the run", () => {
    const { d, calls, sub } = run("sending");
    expect(d.state).toBe("sending");
    expect(d.attempts).toBe(2);
    expect(calls).toEqual([]);
    expect(sub).toBe("sending · attempt 1 of 5");
  });

  it("delivered with no sending before it is one attempt too", () => {
    const { d, calls, sub } = run("delivered");
    expect(d.attempts).toBe(2);
    expect(calls).toHaveLength(1);
    expect(sub).toBe("200 OK in 64 ms");
  });

  it("delivered after a retry is the run's second attempt", () => {
    const { d, calls, sub } = run(
      "sending",
      "retrying",
      "sending",
      "delivered",
    );
    expect(d.attempts).toBe(3);
    expect(calls.map((c) => [c.attempt, c.outcome])).toEqual([
      [2, "unreachable"],
      [3, "ok"],
    ]);
    expect(sub).toBe("200 OK in 64 ms · attempt 2 of 5");
  });

  it("failed after sending ends the same attempt", () => {
    const { d, calls } = run("sending", "failed");
    expect(d.state).toBe("failed");
    expect(d.reason).toBe("not_retryable");
    expect(d.attempts).toBe(2);
    expect(calls.map((c) => c.attempt)).toEqual([2]);
  });
});
