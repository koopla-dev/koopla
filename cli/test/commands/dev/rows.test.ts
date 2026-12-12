// Rows (ADR-0033 §5, spec cli-dev §6.1): upserts by changes, one row per
// delivery in arrival order, replays as new rows, at most 5,000.
import { describe, expect, it } from "vitest";
import {
  MAX_ROWS,
  deliveryOf,
  eventOf,
} from "../../../src/commands/dev/model/index.js";
import { emptyRows, upsert } from "../../../src/commands/dev/model/rows.js";
import { RPL, T0, attempt, delivery, event, evt, iso } from "./fixtures.js";

const toBudget = delivery({
  rule: "invoice-to-budget",
  app: "budget",
  action: "add_row",
});
const toInvoicer = delivery({
  rule: "invoice-on-order",
  app: "invoicer",
  action: "create_invoice",
});

describe("upsert", () => {
  it("keeps the copy with more changes, whatever order they arrive in", () => {
    const sent = event({
      id: evt(1),
      changes: 1,
      deliveries: [{ ...toInvoicer, state: "sending", attempts: 1 }],
    });
    const done = event({
      id: evt(1),
      changes: 2,
      deliveries: [
        {
          ...toInvoicer,
          state: "delivered",
          attempts: 1,
          last: attempt(1, T0),
        },
      ],
    });
    const newer = upsert(upsert(emptyRows, [done]).store, [sent]).store;
    expect(eventOf(newer, evt(1))?.changes).toBe(2);
    const inOrder = upsert(upsert(emptyRows, [sent]).store, [done]).store;
    expect(eventOf(inOrder, evt(1))?.changes).toBe(2);
    expect(inOrder.rows).toHaveLength(1);
  });

  it("gives each delivery a row, in rule order from the top, and an event with none one row", () => {
    const { store } = upsert(emptyRows, [
      event({ id: evt(1), deliveries: [toInvoicer, toBudget] }),
      event({ id: evt(2), event: "stock.low" }),
    ]);
    // Shown newest first: the last row is the top one.
    const top = [...store.rows].reverse().map((r) => [r.event, r.call]);
    expect(top).toEqual([
      [evt(2), null],
      [evt(1), toInvoicer.call],
      [evt(1), toBudget.call],
    ]);
  });

  it("never reorders a row when its event changes", () => {
    let { store } = upsert(emptyRows, [
      event({ id: evt(1), deliveries: [toInvoicer] }),
      event({ id: evt(2), deliveries: [toBudget] }),
    ]);
    const before = store.rows.map((r) => r.key);
    store = upsert(store, [
      event({
        id: evt(1),
        changes: 3,
        deliveries: [
          {
            ...toInvoicer,
            state: "delivered",
            attempts: 1,
            last: attempt(1, T0),
          },
        ],
      }),
    ]).store;
    expect(store.rows.map((r) => r.key)).toEqual(before);
    const [first] = store.rows;
    if (first === undefined) throw new Error("no row");
    expect(deliveryOf(store, first)?.state).toBe("delivered");
  });

  it("puts a replayed call on a new row at the top with the replay's time, the old row keeping its failure", () => {
    const failed = {
      ...toBudget,
      state: "failed" as const,
      attempts: 5,
      reason: "attempts_exhausted" as const,
      last: attempt(5, T0, { outcome: "output_invalid" }),
    };
    let { store } = upsert(emptyRows, [
      event({ id: evt(1), changes: 5, status: "failed", deliveries: [failed] }),
      event({ id: evt(2), deliveries: [toInvoicer] }),
    ]);
    const replayedAt = T0 + 60_000;
    store = upsert(store, [
      event({
        id: evt(1),
        changes: 6,
        deliveries: [
          {
            ...toBudget,
            state: "sending",
            attempts: 6,
            replay: {
              id: RPL,
              at: iso(replayedAt),
              actor: "operator",
              against: "current",
              base: 5,
            },
          },
        ],
      }),
    ]).store;
    expect(store.rows).toHaveLength(3);
    const top = store.rows.at(-1);
    expect(top?.run).toBe(RPL);
    expect(top?.at).toBe(replayedAt);
    const old = store.rows[0];
    if (old === undefined || top === undefined) throw new Error("no rows");
    expect(deliveryOf(store, old)?.state).toBe("failed");
    expect(deliveryOf(store, top)?.state).toBe("sending");
  });

  it("stops at 5,000 rows, dropping the oldest", () => {
    let store = emptyRows;
    for (let n = 0; n < MAX_ROWS + 30; n += 10)
      store = upsert(
        store,
        Array.from({ length: 10 }, (_, i) => event({ id: evt(n + i) })),
      ).store;
    expect(store.rows).toHaveLength(MAX_ROWS);
    expect(store.rows[0]?.event).toBe(evt(30));
    expect(store.events.get(evt(0))?.rows).toBe(0);
  });
});
