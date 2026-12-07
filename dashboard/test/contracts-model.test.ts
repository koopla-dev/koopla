// The Contracts page's read model (ADR-0023 §4, §6, §8, §9): statuses and
// ranking, change groups, rule use and state, and the URL.
import { describe, expect, it } from "vitest";
import { appHealth } from "../src/features/apps/health.js";
import {
  changed,
  findingsOf,
  firstPart,
  groupChanges,
  onlyBreaking,
  partCounts,
  pathText,
  placeOf,
  whereText,
} from "../src/pages/contracts/changes.js";
import {
  rulesTitle,
  rulesUsing,
  pinGroups,
} from "../src/pages/contracts/ruleUse.js";
import { contractsSearch } from "../src/pages/contracts/search.js";
import {
  compareContracts,
  contractStatus,
  headerCounts,
  optionName,
  pillText,
  rowLine,
} from "../src/pages/contracts/status.js";
import {
  budgetComparison,
  budgetFindings,
  budgetManifest,
  defined,
  finding,
  pausedAt,
  running,
} from "./contracts-data.js";
import { anApp, aRule, iso, MIN, NOW } from "./data.js";

const contract = (breaking: number, paused: string[] = []) => ({
  contract: { version: "3.1.0", against: "3.0.2", breaking, paused },
});

describe("status: one per app, from App.contract (ADR-0023 §4, spec §1)", () => {
  const paused = anApp("budget", contract(4, ["a", "b"]));
  const breaking = anApp("ledger", contract(2));
  const passing = anApp("shop", contract(0));
  const first = anApp("notes");

  it("tells each row of §4", () => {
    expect(contractStatus(paused)).toBe("paused");
    expect(contractStatus(breaking)).toBe("breaking");
    expect(contractStatus(passing)).toBe("passing");
    expect(contractStatus(first)).toBe("first");
  });

  it("words each status", () => {
    const at = (a: typeof paused) => ({
      ...a,
      current: { ...a.current, publishedAt: iso(NOW - 18 * MIN) },
    });
    expect(rowLine(at(paused), NOW)).toBe("4 breaking changes · 18 min ago");
    expect(rowLine(at(breaking), NOW)).toBe("2 breaking · nothing paused");
    expect(rowLine(at(passing), NOW)).toBe("passing · changed 18 min ago");
    expect(rowLine(at(first), NOW)).toBe("first version · 18 min ago");
    expect(pillText(paused)).toBe("4 breaking changes");
    expect(pillText(breaking)).toBe("2 breaking changes, nothing paused");
    expect(pillText(passing)).toBe("Passing");
    expect(pillText(first)).toBe("First version");
    expect(optionName(at(paused), NOW)).toBe(
      "budget, v1.0.0, 4 breaking changes, 2 rules paused, published 18 min ago",
    );
    expect(optionName(at(breaking), NOW)).toBe(
      "ledger, v1.0.0, 2 breaking changes, nothing paused, published 18 min ago",
    );
  });

  it("ranks problems first, then most recently changed, then id", () => {
    const older = anApp("aaa", {
      ...contract(0),
      current: {
        ...passing.current,
        app: "aaa",
        publishedAt: iso(NOW - 60 * MIN),
      },
    });
    const newer = anApp("zzz", {
      current: { ...passing.current, app: "zzz", publishedAt: iso(NOW - MIN) },
    });
    const same = anApp("mmm", { ...contract(0), current: older.current });
    expect(
      [older, first, newer, breaking, same, paused]
        .sort(compareContracts)
        .map((a) => a.app),
    ).toEqual(["budget", "ledger", "zzz", "aaa", "mmm", "notes"]);
  });

  it("counts the header: breaking counts paused and breaking", () => {
    expect(headerCounts([paused, breaking, passing, first])).toEqual({
      apps: 4,
      passing: 2,
      breaking: 2,
      paused: 1,
    });
  });

  it("paused is the health state contract, so the badge agrees with Overview", () => {
    for (const a of [paused, breaking, passing, first])
      expect(contractStatus(a) === "paused").toBe(
        appHealth(a, undefined, NOW).state === "contract",
      );
  });
});

describe("changes: grouped by action and event (ADR-0023 §6)", () => {
  const report = budgetComparison().report;
  const from = budgetManifest("3.0.2");
  const to = budgetManifest("3.1.0");

  it("reads where a finding is from its at", () => {
    expect(placeOf("/actions/add_row/input")).toEqual({
      kind: "action",
      name: "add_row",
      part: "input",
    });
    expect(placeOf("/events/order.paid")).toEqual({
      kind: "event",
      name: "order.paid",
      part: "whole",
    });
    expect(placeOf("/schemas/X")).toBeUndefined();
    expect(placeOf("/actions/a/input/x")).toBeUndefined();
  });

  it("gives every action and event a group, broken first, then by kind and name", () => {
    const groups = groupChanges(report, from, to);
    expect(groups.map((g) => [g.kind, g.name, g.breaking, g.safe])).toEqual([
      ["action", "add_row", 3, 1],
      ["action", "sync_row", 1, 2],
      ["event", "row.added", 0, 0],
    ]);
    expect(groups.filter(changed)).toHaveLength(2);
  });

  it("before the documents arrive, only the groups with findings", () => {
    expect(
      groupChanges(report, undefined, undefined).map((g) => g.name),
    ).toEqual(["add_row", "sync_row"]);
  });

  it("orders safe-only groups after broken ones, events after actions", () => {
    const groups = groupChanges(
      {
        breaking: true,
        affected: [],
        findings: [
          finding("event_added", "safe", "/events/a.done", []),
          finding("field_added", "safe", "/actions/zeta/output", ["x"]),
          finding("field_removed", "breaking", "/events/b.done/payload", ["y"]),
        ],
      },
      undefined,
      undefined,
    );
    expect(groups.map((g) => g.name)).toEqual(["b.done", "zeta", "a.done"]);
  });

  it("breaking only keeps broken groups and their breaking findings", () => {
    const only = onlyBreaking(groupChanges(report, from, to));
    expect(only.map((g) => [g.name, g.breaking, g.safe])).toEqual([
      ["add_row", 3, 0],
      ["sync_row", 1, 0],
    ]);
    expect(
      findingsOf(defined(only[0])).every((f) => f.effect === "breaking"),
    ).toBe(true);
  });

  it("counts parts with whole findings in both, and opens the broken one", () => {
    const [g] = groupChanges(
      {
        breaking: true,
        affected: [],
        findings: [
          finding("field_added", "safe", "/actions/a/input", ["x"]),
          finding("field_removed", "breaking", "/actions/a/output", ["y"]),
        ],
      },
      undefined,
      undefined,
    );
    expect(partCounts(defined(g), "input")).toEqual({ breaking: 0, safe: 1 });
    expect(firstPart(defined(g))).toBe("output");
    const [w] = groupChanges(
      {
        breaking: false,
        affected: [],
        findings: [finding("action_added", "safe", "/actions/a", [])],
      },
      undefined,
      undefined,
    );
    expect(partCounts(defined(w), "output")).toEqual({ breaking: 0, safe: 1 });
    expect(firstPart(defined(w))).toBe("input");
  });

  it("writes where a change is as the CLI does, quoting odd names", () => {
    expect(whereText(defined(budgetFindings[0]))).toBe("input.amount");
    expect(
      whereText(finding("action_removed", "breaking", "/actions/a", [])),
    ).toBe("action");
    expect(
      whereText(finding("type_changed", "breaking", "/events/e.x/payload", [])),
    ).toBe("payload");
    expect(pathText(["metadata", "a.b", "has space", ""])).toBe(
      'metadata."a.b"."has space".""',
    );
  });
});

describe("rule use and state (ADR-0023 §8, spec §7)", () => {
  const rules = [
    aRule("invoice-to-budget", "invoicer.invoice.created", "budget.add_row"),
    aRule("expenses-to-budget", "shop.expense.added", "budget.add_row"),
    aRule("budget-to-mail", "budget.row.added", "mailer.send_email"),
    aRule("held-by-hand", "shop.order.paid", "budget.sync_row"),
    aRule("shop-broke-it", "shop.order.paid", "budget.sync_row"),
    aRule("pinned-one", "shop.refund.made", "budget.add_row"),
    aRule("unrelated", "shop.order.paid", "mailer.send_email"),
  ];
  const states = [
    pausedAt("invoice-to-budget", "budget", "3.0.2", 12),
    pausedAt("expenses-to-budget"),
    running("budget-to-mail"),
    running("held-by-hand", {
      state: "paused",
      pauses: [{ cause: "manual", at: iso(NOW), by: "tok_1" }],
    }),
    { ...pausedAt("shop-broke-it", "shop", "2.0.0"), rule: "shop-broke-it" },
    running("pinned-one", {
      pins: [{ app: "budget", version: "3.0.2", at: iso(NOW), by: "tok_1" }],
    }),
    running("unrelated"),
  ];
  const report = {
    ...budgetComparison().report,
    affected: ["budget-to-mail", "expenses-to-budget", "invoice-to-budget"],
  };

  it("reads each row of the state table, in the section's order", () => {
    const uses = rulesUsing("budget", rules, states, report);
    expect(uses.map((u) => [u.rule, u.line])).toEqual([
      ["expenses-to-budget", { kind: "pausedHere", good: "3.0.2", held: 0 }],
      ["invoice-to-budget", { kind: "pausedHere", good: "3.0.2", held: 12 }],
      ["pinned-one", { kind: "pinnedHere", version: "3.0.2", running: true }],
      ["budget-to-mail", { kind: "affected" }],
      ["held-by-hand", { kind: "manual" }],
      ["shop-broke-it", { kind: "pausedElsewhere", app: "shop" }],
    ]);
    expect(uses[1]?.fields).toEqual(["amount", "currency"]);
    expect(rulesTitle(uses, report)).toBe("Rules affected (6)");
  });

  it("titles a contract nothing affects by its use", () => {
    const uses = rulesUsing(
      "budget",
      rules.slice(2, 3),
      [running("budget-to-mail")],
      undefined,
    );
    expect(uses[0]?.line).toEqual({ kind: "compatible" });
    expect(rulesTitle(uses, undefined)).toBe("Rules using this contract (1)");
  });

  it("groups the pins by each pause's good version", () => {
    const uses = rulesUsing(
      "budget",
      rules,
      [
        pausedAt("invoice-to-budget"),
        pausedAt("expenses-to-budget", "budget", "2.9.0"),
        pausedAt("pinned-one"),
      ],
      report,
    );
    expect(pinGroups(uses)).toEqual([
      { version: "2.9.0", rules: ["expenses-to-budget"] },
      { version: "3.0.2", rules: ["invoice-to-budget", "pinned-one"] },
    ]);
  });
});

describe("contractsSearch: the URL (ADR-0023 §9)", () => {
  it("keeps valid values and drops the rest", () => {
    expect(
      contractsSearch({ from: "3.0.2", action: "add_row", only: "breaking" }),
    ).toEqual({
      from: "3.0.2",
      action: "add_row",
      event: undefined,
      only: "breaking",
    });
    expect(
      contractsSearch({ from: "latest", event: "row.added", only: "yes" }),
    ).toEqual({
      from: undefined,
      action: undefined,
      event: "row.added",
      only: undefined,
    });
    expect(
      contractsSearch({ from: 3, action: "Add Row", event: "nope" }),
    ).toEqual({
      from: undefined,
      action: undefined,
      event: undefined,
      only: undefined,
    });
    expect(contractsSearch({ from: "10.12.3-beta.4+build.77" }).from).toBe(
      "10.12.3-beta.4+build.77",
    );
  });

  it("keeps an action over an event", () => {
    expect(contractsSearch({ action: "a", event: "b.c" })).toMatchObject({
      action: "a",
      event: undefined,
    });
  });
});
