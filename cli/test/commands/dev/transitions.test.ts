// Transitions (ADR-0033 §5): each once per call id and run attempt, a
// coalesced copy emits only what it shows, and a replay's run starts again.
import type { DeliveryReplay } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import type { DeliveryTransition } from "../../../src/commands/dev/model/index.js";
import { emptyRows, upsert } from "../../../src/commands/dev/model/rows.js";
import {
  RPL,
  T0,
  attempt,
  delivery,
  event,
  evt,
  iso,
  moved,
} from "./fixtures.js";

const base = delivery({
  rule: "notes-to-crm",
  app: "crm",
  action: "upsert_contact",
});

/** Feeds the copies one message each and returns what each emitted. */
function feed(...copies: Parameters<typeof event>[0][]): string[][] {
  let store = emptyRows;
  return copies.map((copy) => {
    const out = upsert(store, [event(copy)]);
    store = out.store;
    return out.transitions.map(label);
  });
}

function label(t: DeliveryTransition): string {
  return t.kind === "retrying" ? `retrying ${String(t.attempt)}` : t.kind;
}

const unreachable = (n: number) =>
  attempt(n, T0 + n * 1000, { outcome: "unreachable", durationMs: 0 });

describe("transitions", () => {
  it("emits received, then each failed attempt, then delivered, once each", () => {
    const id = evt(1);
    expect(
      feed(
        { id, changes: 0, deliveries: [base] },
        {
          id,
          changes: 1,
          deliveries: [{ ...base, state: "sending", attempts: 1 }],
        },
        {
          id,
          changes: 2,
          deliveries: [
            {
              ...base,
              attempts: 1,
              last: unreachable(1),
              dueAt: iso(T0 + 30_000),
            },
          ],
        },
        // The same copy again, and an older one: nothing new.
        {
          id,
          changes: 2,
          deliveries: [{ ...base, attempts: 1, last: unreachable(1) }],
        },
        {
          id,
          changes: 3,
          deliveries: [
            { ...base, state: "sending", attempts: 2, last: unreachable(1) },
          ],
        },
        {
          id,
          changes: 4,
          deliveries: [
            {
              ...base,
              state: "delivered",
              attempts: 2,
              last: attempt(2, T0 + 31_000),
            },
          ],
        },
      ),
    ).toEqual([["received"], [], ["retrying 1"], [], [], ["delivered"]]);
  });

  it("emits only what a coalesced copy shows: nothing is invented", () => {
    const id = evt(2);
    expect(
      feed(
        { id, changes: 0, deliveries: [base] },
        {
          id,
          changes: 9,
          deliveries: [
            {
              ...base,
              state: "failed",
              attempts: 5,
              reason: "attempts_exhausted",
              last: unreachable(5),
            },
          ],
        },
      ),
    ).toEqual([["received"], ["failed"]]);
  });

  it("names an event that matched no rule or broke its contract, once", () => {
    expect(feed({ id: evt(3) }, { id: evt(3), changes: 1 })).toEqual([
      ["received", "not-routed"],
      [],
    ]);
    const out = upsert(emptyRows, [
      event({ id: evt(4), valid: false, status: "failed" }),
    ]);
    expect(
      out.transitions.map((t) => (t.kind === "not-routed" ? t.why : t.kind)),
    ).toEqual(["received", "contract"]);
  });

  it("starts a replay's run again: its attempts count from replay.base", () => {
    const id = evt(5);
    const replay: DeliveryReplay = {
      id: RPL,
      at: iso(T0 + 60_000),
      actor: "operator",
      against: "current",
      base: 5,
    };
    const failed = {
      ...base,
      state: "failed" as const,
      attempts: 5,
      reason: "attempts_exhausted" as const,
      last: unreachable(5),
    };
    expect(
      feed(
        { id, changes: 5, deliveries: [failed] },
        // Replayed: the old run's last attempt isn't this run's.
        {
          id,
          changes: 6,
          deliveries: [{ ...moved(failed, "pending"), replay }],
        },
        {
          id,
          changes: 7,
          deliveries: [
            {
              ...moved(failed, "pending"),
              attempts: 6,
              last: unreachable(6),
              replay,
            },
          ],
        },
        {
          id,
          changes: 8,
          deliveries: [
            {
              ...moved(failed, "delivered"),
              attempts: 7,
              last: attempt(7, T0 + 70_000),
              replay,
            },
          ],
        },
      ),
    ).toEqual([["received", "failed"], [], ["retrying 1"], ["delivered"]]);
  });

  it("times an attempt at its end on the hub: startedAt + durationMs", () => {
    const { transitions } = upsert(emptyRows, [
      event({
        id: evt(6),
        deliveries: [
          {
            ...base,
            state: "delivered",
            attempts: 1,
            last: attempt(1, T0 + 3214, { durationMs: 41 }),
          },
        ],
      }),
    ]);
    expect(transitions.map((t) => t.at)).toEqual([T0, T0 + 3255]);
  });
});
