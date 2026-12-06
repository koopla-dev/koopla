// The rules read model (ADR-0012 §9): membership and connections from the
// rule set, numbers from traffic, and how each rule and last call reads.
import { describe, expect, it } from "vitest";
import {
  connectionsOf,
  joinRules,
  lastCallText,
  neighbours,
  problemsFirst,
  rulesOf,
  type RuleView,
} from "../src/features/apps/rules.js";
import { joinApps } from "../src/features/apps/view.js";
import {
  aCall,
  anApp,
  aRule,
  iso,
  MIN,
  NOW,
  ruleTraffic,
  someTraffic,
  trafficOf,
} from "./data.js";

const apps = [
  anApp("shop"),
  anApp("invoicer"),
  anApp("mailer"),
  anApp("crm", {
    presence: { status: "offline", lastSeenAt: iso(NOW - 12 * MIN) },
  }),
];
const rules = [
  aRule("invoice-on-order", "shop.order.paid", "invoicer.create_invoice"),
  aRule("receipt-on-paid", "invoicer.invoice.paid", "mailer.send_receipt"),
  aRule("notes-to-crm", "shop.customer.created", "crm.upsert_contact"),
  aRule("invoice-to-budget", "invoicer.invoice.created", "budget.add_row"),
  aRule("retry-receipt", "shop.order.paid", "mailer.send_receipt"),
  aRule("self-sync", "shop.stock.changed", "shop.sync_stock"),
];
const traffic = trafficOf(
  [
    someTraffic("shop"),
    someTraffic("invoicer", { failingCalls: 2 }),
    someTraffic("mailer", { callsPerMinute: 1 }),
    someTraffic("crm", { callsPerMinute: 0 }),
  ],
  [
    ruleTraffic("invoice-on-order", {
      callsPerMinute: 12.4,
      lastCall: aCall(),
    }),
    ruleTraffic("invoice-to-budget", {
      callsPerMinute: 0.4,
      lastCall: aCall({ outcome: "output_invalid" }),
    }),
    ruleTraffic("retry-receipt", {
      callsPerMinute: 3,
      lastCall: aCall({ outcome: "timeout", retrying: true }),
    }),
    ruleTraffic("notes-to-crm", {
      lastCall: aCall({ outcome: "unreachable", retrying: true }),
    }),
  ],
);
const views = joinApps(apps, traffic, [], NOW);
const joined = joinRules(rules, traffic, views);
const byId = (id: string): RuleView => {
  const r = joined.find((v) => v.id === id);
  if (r === undefined) throw new Error(`no rule ${id}`);
  return r;
};

describe("joinRules", () => {
  it("splits each address into its app and name", () => {
    expect(byId("invoice-on-order")).toMatchObject({
      on: { app: "shop", event: "order.paid" },
      call: { app: "invoicer", action: "create_invoice" },
    });
  });

  it("takes each rule's numbers from traffic, and zeros when traffic has none", () => {
    expect(byId("invoice-on-order").callsPerMinute).toBe(12.4);
    expect(byId("receipt-on-paid")).toMatchObject({
      callsPerMinute: 0,
      lastCall: null,
    });
    const loading = joinRules(rules, undefined, views);
    expect(loading[0]).toMatchObject({
      callsPerMinute: undefined,
      lastCall: undefined,
    });
  });

  it("calls a rule failing when its last call failed and won't be retried", () => {
    expect(byId("invoice-to-budget").state).toBe("failing");
    expect(byId("invoice-on-order").state).toBe("ok");
    expect(byId("retry-receipt").state).toBe("ok");
  });

  it("marks a rule whose target is offline, unless it is failing", () => {
    expect(byId("notes-to-crm").state).toBe("offline");
  });
});

describe("problemsFirst", () => {
  it("puts failing rules first, then rules whose target is offline, then the busiest", () => {
    expect([...joined].sort(problemsFirst).map((r) => r.id)).toEqual([
      "invoice-to-budget",
      "notes-to-crm",
      "invoice-on-order",
      "retry-receipt",
      "receipt-on-paid",
      "self-sync",
    ]);
  });
});

describe("rulesOf", () => {
  it("lists the rules that send from or call an app, in the set's order", () => {
    expect(rulesOf("invoicer", joined).map((r) => r.id)).toEqual([
      "invoice-on-order",
      "receipt-on-paid",
      "invoice-to-budget",
    ]);
    expect(rulesOf("nobody", joined)).toEqual([]);
  });
});

describe("connectionsOf", () => {
  it("lists apps that send to it, then apps it calls, each by the ranking", () => {
    const c = connectionsOf("shop", joined, views);
    expect(c.map((x) => `${x.dir} ${x.app} ${x.rule.id}`)).toEqual([
      // crm is offline, so it ranks first among shop's targets.
      "out crm notes-to-crm",
      "out invoicer invoice-on-order",
      "out shop self-sync",
      "out mailer retry-receipt",
    ]);
    expect(
      connectionsOf("mailer", joined, views).map((x) => `${x.dir} ${x.app}`),
    ).toEqual(["in invoicer", "in shop"]);
  });

  it("draws one node per app on each side, and none for the app itself", () => {
    const c = connectionsOf("shop", joined, views);
    expect(neighbours(c, "out").map((n) => n.app)).toEqual([
      "crm",
      "invoicer",
      "mailer",
    ]);
    expect(neighbours(c, "in")).toEqual([]);
    const both = connectionsOf("invoicer", joined, views);
    expect(neighbours(both, "in").map((n) => n.app)).toEqual(["shop"]);
    // budget isn't registered: it still gets a node, without a view.
    const out = neighbours(both, "out");
    expect(out.map((n) => [n.app, n.view?.id])).toEqual([
      ["mailer", "mailer"],
      ["budget", undefined],
    ]);
  });
});

describe("lastCallText", () => {
  it("reads as the connections table writes it (spec §3)", () => {
    expect(lastCallText(aCall())).toEqual({ text: "✓ 59 ms", tone: "ok" });
    expect(lastCallText(aCall({ outcome: "output_invalid" }))).toEqual({
      text: "✕ schema",
      tone: "failing",
    });
    expect(
      lastCallText(aCall({ outcome: "refused", durationMs: null })),
    ).toEqual({ text: "✕ refused", tone: "failing" });
    expect(lastCallText(aCall({ outcome: "timeout", retrying: true }))).toEqual(
      { text: "↻ retrying", tone: "retrying" },
    );
    expect(lastCallText(null)).toEqual({
      text: "– no calls yet",
      tone: "none",
    });
    expect(lastCallText(undefined)).toEqual({ text: "–", tone: "none" });
  });
});
