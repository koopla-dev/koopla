// A small dev hub for the model's key and update tests: three apps, two
// rules from one file, and three events, the newest on top.
import type { EventSummary } from "@koopla/spec/types";
import type { RuleFileInfo } from "../../../src/commands/dev/model/index.js";
import {
  RPL,
  Run,
  T0,
  app,
  attempt,
  config,
  delivery,
  event,
  evt,
  iso,
  ruleSet,
} from "./fixtures.js";

export const invoiceOnOrder = delivery({
  rule: "invoice-on-order",
  app: "invoicer",
  action: "create_invoice",
});
export const invoiceToBudget = delivery({
  rule: "invoice-to-budget",
  app: "budget",
  action: "add_row",
});

export const FILE: RuleFileInfo = {
  path: "rules/invoices.yaml",
  file: "/work/shop/rules/invoices.yaml",
  rules: [
    { id: "invoice-on-order", line: 1 },
    { id: "invoice-to-budget", line: 9 },
  ],
  problems: [],
};

export const RULES = ruleSet([
  {
    id: "invoice-on-order",
    on: "shop.order.paid",
    call: "invoicer.create_invoice",
    source: FILE.file,
  },
  {
    id: "invoice-to-budget",
    on: "invoicer.invoice.created",
    call: "budget.add_row",
    source: FILE.file,
  },
]);

export const delivered = event({
  id: evt(1),
  changes: 1,
  status: "delivered",
  deliveries: [
    {
      ...invoiceOnOrder,
      state: "delivered",
      attempts: 1,
      last: attempt(1, T0 + 1000),
    },
  ],
});

export const failed = event({
  id: evt(2),
  app: "invoicer",
  event: "invoice.created",
  receivedAt: new Date(T0 + 2000).toISOString(),
  changes: 5,
  status: "failed",
  deliveries: [
    {
      ...invoiceToBudget,
      state: "failed",
      attempts: 5,
      reason: "attempts_exhausted",
      last: attempt(5, T0 + 2100, { outcome: "output_invalid" }),
    },
  ],
});

export const unmatched = event({
  id: evt(3),
  event: "stock.low",
  receivedAt: new Date(T0 + 3000).toISOString(),
});

export { RPL };

/** The world at T0 + 5 s, with nothing collected yet. */
export function world(more: Parameters<typeof config>[0] = {}): Run {
  const run = new Run(
    config({ paired: { app: "shop", at: T0 - 5000 }, ...more }),
  ).at(T0 + 5000);
  run.send(
    {
      type: "apps",
      apps: [
        app("shop"),
        app("invoicer"),
        app("budget", { transport: { kind: "websocket" } }),
      ],
    },
    {
      type: "rules",
      set: RULES,
      states: [],
    },
    {
      type: "applied",
      outcome: { kind: "unchanged", files: [FILE] },
    },
  );
  run.activity(delivered, failed, unmatched);
  run.take();
  return run;
}

/**
 * Event n of a busy minute (ADR-0033 §13), received at ms, with two
 * deliveries: one delivered, one queued.
 */
export function busy(n: number, ms: number): EventSummary {
  return event({
    id: evt(1000 + n),
    receivedAt: iso(ms),
    changes: 1,
    status: "pending",
    deliveries: [
      {
        ...invoiceOnOrder,
        state: "delivered",
        attempts: 1,
        last: attempt(1, ms + 5),
      },
      { ...invoiceToBudget, state: "pending", dueAt: iso(ms + 1000) },
    ],
  });
}

/**
 * A minute at 50 events a second from start, as the stream sends it: four
 * activity messages a second of 12 or 13 events each.
 */
export function busyMinute(
  start: number,
  seconds = 60,
): { readonly at: number; readonly events: EventSummary[] }[] {
  const batches: { at: number; events: EventSummary[] }[] = [];
  let n = 0;
  for (let s = 0; s < seconds; s++)
    for (let m = 0; m < 4; m++) {
      const at = start + s * 1000 + m * 250;
      const size = m % 2 === 0 ? 13 : 12;
      batches.push({
        at,
        events: Array.from({ length: size }, () => busy(n++, at)),
      });
    }
  return batches;
}
