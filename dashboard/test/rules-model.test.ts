// The Rules page's pure parts: one status per rule (ADR-0026 §6), its words
// (dashboard-rules.md §1), the list's order, filters and counts (§3), the
// form's definition (§6.2), where problems go (§5.1), and the YAML export
// read back with the CLI's own parse options (§7).
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { checkHubAPI } from "@koopla/spec/validate";
import { parseDocument } from "yaml";
import { describe, expect, it } from "vitest";
import { ruleStatus } from "../src/features/rules/status.js";
import { listMeta, pillText } from "../src/features/rules/wording.js";
import {
  answerOf,
  idProblem,
  startEdit,
  withForm,
} from "../src/pages/rules/edit.js";
import {
  definitionOf,
  emptyRow,
  formOf,
  newForm,
  rowProblems,
} from "../src/pages/rules/form.js";
import {
  countsOf,
  diffOf,
  itemsOf,
  mapRows,
  passesFilter,
  passesSearch,
} from "../src/pages/rules/model.js";
import { fieldOf, place } from "../src/pages/rules/problems.js";
import { inMapOrder } from "../src/pages/rules/TestRunTab.js";
import { rulesSearch } from "../src/pages/rules/search.js";
import { pullCommand, toYaml } from "../src/pages/rules/yaml.js";
import { ApiError } from "../src/api/errors.js";
import { aCall, aRule, MIN, NOW, ruleTraffic, trafficOf } from "./data.js";
import {
  aContractPause,
  aDraft,
  aPreview,
  aRevision,
  aState,
  pausedState,
} from "./rules-api.js";

describe("ruleStatus (ADR-0026 §6)", () => {
  const failed = aCall({ outcome: "timeout" });
  const retrying = aCall({ outcome: "unreachable", retrying: true });
  it.each([
    ["a contract pause", pausedState("r"), failed, "paused"],
    [
      "a manual pause",
      aState("r", {
        state: "paused",
        pauses: [{ cause: "manual", at: "2026-12-06T15:00:00.000Z", by: "t" }],
      }),
      aCall(),
      "paused",
    ],
    ["a last call that failed and won't retry", aState("r"), failed, "failing"],
    ["a last call being retried", aState("r"), retrying, "retrying"],
    ["a last call that worked", aState("r"), aCall(), "active"],
    ["a rule that never ran", aState("r"), null, "active"],
    ["traffic still loading", aState("r"), undefined, "active"],
    ["no state yet, a failed call", undefined, failed, "failing"],
  ] as const)("%s", (_, state, call, status) => {
    expect(ruleStatus(state, call)).toBe(status);
  });

  it("puts pinned and draft beside the status, not in it", () => {
    const pinned = aState("r", {
      pins: [
        {
          app: "invoicer",
          version: "3.0.2",
          at: "2026-12-06T15:00:00.000Z",
          by: "t",
        },
      ],
    });
    expect(ruleStatus(pinned, aCall())).toBe("active");
  });
});

describe("the words for a status (spec §1)", () => {
  it("writes the list's meta", () => {
    expect(listMeta("active", { callsPerMinute: 148, lastCall: aCall() })).toBe(
      "148/m",
    );
    expect(listMeta("active", { callsPerMinute: 0, lastCall: null })).toBe(
      "no runs",
    );
    expect(
      listMeta("active", { callsPerMinute: undefined, lastCall: undefined }),
    ).toBe("–");
    expect(listMeta("retrying", { callsPerMinute: 3, lastCall: aCall() })).toBe(
      "↻ retrying",
    );
    expect(listMeta("paused", { callsPerMinute: 3, lastCall: aCall() })).toBe(
      "❚❚ paused",
    );
  });

  it("writes the detail's pill", () => {
    const runs = { callsPerMinute: 148, lastCall: aCall() };
    expect(pillText("active", runs, undefined, NOW)).toBe(
      "Active · 148 runs/min",
    );
    expect(
      pillText("active", { callsPerMinute: 0, lastCall: null }, undefined, NOW),
    ).toBe("Active · no runs yet");
    expect(
      pillText(
        "active",
        {
          callsPerMinute: 0,
          lastCall: aCall({ at: new Date(NOW - 180 * MIN).toISOString() }),
        },
        undefined,
        NOW,
      ),
    ).toBe("Active · last ran 3 h ago");
    expect(pillText("paused", runs, pausedState("r"), NOW)).toBe(
      "Paused by a contract",
    );
    expect(
      pillText(
        "paused",
        runs,
        aState("r", {
          pauses: [
            { cause: "manual", at: "2026-12-06T15:00:00.000Z", by: "t" },
          ],
        }),
        NOW,
      ),
    ).toBe("Paused");
  });
});

const rules = [
  aRule("invoice-on-order", "shop.order.paid", "invoicer.create_invoice"),
  aRule("notes-to-crm", "shop.customer.created", "crm.upsert_contact"),
  aRule("receipt-on-paid", "invoicer.invoice.paid", "mailer.send_receipt"),
  aRule("refund-on-cancel", "shop.order.cancelled", "invoicer.refund"),
];
const traffic = trafficOf(
  [],
  [
    ruleTraffic("invoice-on-order", { callsPerMinute: 12, lastCall: aCall() }),
    ruleTraffic("receipt-on-paid", {
      callsPerMinute: 41,
      lastCall: aCall({ outcome: "output_invalid" }),
    }),
    ruleTraffic("notes-to-crm", {
      callsPerMinute: 0.2,
      lastCall: aCall({ outcome: "unreachable", retrying: true }),
    }),
  ],
);
const states = new Map([
  ["refund-on-cancel", pausedState("refund-on-cancel")],
  [
    "invoice-on-order",
    aState("invoice-on-order", {
      pins: [
        {
          app: "invoicer",
          version: "3.0.2",
          at: "2026-12-06T15:00:00.000Z",
          by: "t",
        },
      ],
    }),
  ],
]);
const drafts = [
  aDraft("invoice-on-order", { rule: "invoice-on-order" }),
  aDraft(
    "late-fee",
    { rule: "late-fee", on: "shop.order.late", call: "invoicer.fee" },
    {
      base: null,
      savedAt: new Date(NOW - 2 * MIN).toISOString(),
    },
  ),
  aDraft("old-draft", { rule: "old-draft" }, { base: null, stale: false }),
];
const items = itemsOf({ rules, states, traffic, drafts });

describe("the list (spec §3)", () => {
  it("puts new-rule drafts first, newest saved first, then busiest first, then by id", () => {
    expect(items.map((i) => i.id)).toEqual([
      "late-fee",
      "old-draft",
      "receipt-on-paid",
      "invoice-on-order",
      "notes-to-crm",
      "refund-on-cancel",
    ]);
  });

  it("gives each row its status and marks", () => {
    const by = (id: string) => items.find((i) => i.id === id);
    expect(by("invoice-on-order")?.marks).toEqual(["pinned", "draft"]);
    expect(by("late-fee")?.marks).toEqual(["new"]);
    expect(by("late-fee")?.status).toBeUndefined();
    expect(by("refund-on-cancel")?.status).toBe("paused");
    expect(by("notes-to-crm")?.status).toBe("retrying");
    expect(by("receipt-on-paid")?.status).toBe("failing");
  });

  it("has no status while rules/state loads", () => {
    const loading = itemsOf({
      rules,
      states: undefined,
      traffic,
      drafts: undefined,
    });
    expect(loading.every((i) => i.status === undefined)).toBe(true);
  });

  it.each([
    [undefined, 6],
    ["active", 1],
    ["paused", 1],
    ["failing", 2],
    ["drafts", 3],
  ] as const)("filters by %s", (filter, n) => {
    expect(items.filter((i) => passesFilter(i, filter))).toHaveLength(n);
  });

  it("searches any part of the id, on or call, without case", () => {
    const ids = (q: string) =>
      items.filter((i) => passesSearch(i, q)).map((i) => i.id);
    expect(ids("CRM")).toEqual(["notes-to-crm"]);
    expect(ids("order.")).toEqual([
      "late-fee",
      "invoice-on-order",
      "refund-on-cancel",
    ]);
    expect(ids("mailer.send")).toEqual(["receipt-on-paid"]);
  });

  it("counts the header's numbers", () => {
    expect(countsOf(items)).toEqual({
      rules: 4,
      paused: 1,
      failing: 1,
      retrying: 1,
      drafts: 3,
      stale: 0,
    });
  });
});

describe("the URL (spec §2)", () => {
  it("keeps only what it knows, and drops rule with new", () => {
    expect(
      rulesSearch({
        rule: "x",
        filter: "nope",
        tab: "yaml",
        version: "draft",
        q: "",
      }),
    ).toEqual({ rule: "x", tab: "yaml", version: "draft" });
    expect(rulesSearch({ rule: "x", new: "1" })).toEqual({ new: 1 });
  });
});

describe("the form (spec §6.2)", () => {
  const deployed = {
    rule: "invoice-on-order",
    on: "shop.order.paid",
    call: "invoicer.create_invoice",
    map: { billTo: "$.customer.email", amount: "$.total" },
    retry: { attempts: 5, backoff: "exponential" },
    description: "kept",
  };

  it("gives back the definition it started from, in its key order", () => {
    const form = formOf(deployed, "rules/a.yaml", "d");
    expect(JSON.stringify(definitionOf(form))).toBe(JSON.stringify(deployed));
  });

  it("drops empty and half-filled rows, and leaves attempts out when empty", () => {
    const form = formOf(deployed, "rules/a.yaml", "d");
    form.rows.push(emptyRow(), { ...emptyRow("currency") });
    form.attempts = "";
    const def = definitionOf(form);
    expect(def["map"]).toEqual(deployed.map);
    expect(def["retry"]).toEqual({ backoff: "exponential" });
  });

  it("finds half-filled and repeated rows", () => {
    const rows = [
      { key: 1, field: "billTo", expr: "$.a" },
      { key: 2, field: "billTo", expr: "$.b" },
      { key: 3, field: "", expr: "$.c" },
      { key: 4, field: "amount", expr: "" },
      { key: 5, field: "", expr: "" },
    ];
    expect([...rowProblems(rows)]).toEqual([
      [2, "duplicate"],
      [3, "field"],
      [4, "expr"],
    ]);
  });

  it("makes a new rule's file follow its id until the file is typed in", () => {
    const [item] = itemsOf({ rules, states, traffic, drafts });
    if (item === undefined) throw new Error("no rows");
    expect(item.id).toBe("late-fee");
    let edit = startEdit(item, true);
    expect(edit.form.isNew).toBe(true);
    edit = withForm({ ...edit, form: newForm() }, { id: "late-fees" });
    expect(edit.form.source).toBe("rules/late-fees.yaml");
    edit = withForm(edit, { source: "rules/x.yaml", sourceEdited: true });
    edit = withForm(edit, { id: "y" });
    expect(edit.form.source).toBe("rules/x.yaml");
  });

  it("checks a new rule's id against the pattern, git and the other drafts", () => {
    const taken = { rules: new Set(["a-rule"]), drafts: new Set(["b-draft"]) };
    const id = (v: string, from?: string) =>
      idProblem({ ...newForm(), id: v }, from, taken);
    expect(id("Bad_Id")).toBe("pattern");
    expect(id("a-rule")).toBe("exists");
    expect(id("b-draft")).toBe("exists");
    expect(id("b-draft", "b-draft")).toBeUndefined();
    expect(id("fresh")).toBeUndefined();
  });

  it("reads Save's answers (spec §6.4)", () => {
    const err = (status: number, code: string, extra = {}) =>
      new ApiError(status, {
        type: "t",
        title: code,
        status,
        detail: code,
        code,
        ...extra,
      });
    expect(answerOf(err(409, "draft_stale", { digest: null }))).toEqual({
      kind: "stale",
      digest: null,
    });
    expect(answerOf(err(409, "too_many_drafts"))).toEqual({ kind: "tooMany" });
    expect(
      answerOf(
        err(422, "rules_invalid", {
          problems: [{ code: "draft_unchanged", at: "/rule", message: "same" }],
        }),
      ),
    ).toEqual({ kind: "unchanged" });
    expect(
      answerOf(
        err(422, "rules_invalid", {
          problems: [
            { code: "source_not_found", at: "/rule/map/billTo", message: "m" },
          ],
        }),
      ),
    ).toEqual({
      kind: "invalid",
      problems: [{ code: "source_not_found", at: "/map/billTo", message: "m" }],
    });
  });
});

describe("a draft against what's deployed (spec §4.2)", () => {
  it("marks changed and added rows, and lists removed ones", () => {
    const diff = diffOf(
      { on: "a.b.c", call: "x.y", map: { billTo: "$.x", currency: '"EUR"' } },
      { on: "a.b.c", call: "x.z", map: { billTo: "$.y", lines: "$.l" } },
    );
    expect([...diff.rows]).toEqual([
      ["billTo", "changed"],
      ["currency", "added"],
    ]);
    expect(diff.removed).toEqual(["lines"]);
    expect([diff.on, diff.call, diff.retry]).toEqual([false, true, false]);
  });
});

describe("problems (spec §5.1)", () => {
  it("puts each on its field, decoding the pointer", () => {
    expect(fieldOf("/map/billTo")).toBe("billTo");
    expect(fieldOf("/input/a~1b~0c/x")).toBe("a/b~c");
    expect(fieldOf("/on")).toBeUndefined();
    const placed = place(
      aPreview({
        check: {
          problems: [
            { code: "source_not_found", at: "/map/billTo", message: "m" },
            { code: "event_not_found", at: "/on", message: "n" },
          ],
        },
      }),
      [{ code: "source_not_found", at: "/map/billTo", message: "m" }],
    );
    expect(placed.count).toBe(2);
    expect(placed.byField.get("billTo")).toHaveLength(1);
    expect(placed.general.map((p) => p.code)).toEqual(["event_not_found"]);
  });

  it("shows a problem at /input only while no /map problem explains it", () => {
    const required = { code: "schema", at: "/input", message: "missing" };
    const row = { code: "source_not_found", at: "/map/billTo", message: "m" };
    const explained = place(
      aPreview({
        check: { problems: [row] },
        run: { input: {}, missing: ["billTo"], problems: [required] },
      }),
      [],
    );
    expect(explained.count).toBe(1);
    expect(explained.general).toEqual([]);
    const alone = place(
      aPreview({ run: { input: {}, missing: [], problems: [required] } }),
      [],
    );
    expect(alone.count).toBe(1);
    expect(alone.general).toEqual([required]);
  });
});

describe("Test run's input", () => {
  it("follows the map's order, with fields it doesn't name last", () => {
    const def = { map: { billTo: "$.a", amount: "$.b", currency: "$.c" } };
    const input = { amount: 1, billTo: "a", currency: "EUR", extra: true };
    expect(Object.keys(inMapOrder(input, def))).toEqual([
      "billTo",
      "amount",
      "currency",
      "extra",
    ]);
    expect(Object.keys(inMapOrder({ currency: "EUR" }, def))).toEqual([
      "currency",
    ]);
  });
});

describe("the builders", () => {
  it("make bodies the schema accepts", () => {
    expect(checkHubAPI("RuleState", pausedState("r"))).toEqual([]);
    expect(checkHubAPI("RulePause", aContractPause())).toEqual([]);
    expect(checkHubAPI("RuleDraft", drafts[1])).toEqual([]);
    expect(checkHubAPI("RuleRevision", aRevision(3))).toEqual([]);
    expect(checkHubAPI("RulePreview", aPreview())).toEqual([]);
  });
});

// spec/fixtures/rules/valid, found through the package's export.
const require = createRequire(import.meta.url);
const validDir = join(
  dirname(require.resolve("@koopla/spec/fixtures/README.md")),
  "rules",
  "valid",
);
const fixtures = readdirSync(validDir).filter((f) => f.endsWith(".json"));

describe("the pull command (cli-rules-pull.md §11)", () => {
  it.each([
    ["rules/invoice-on-order.yaml", "npx koopla rules pull"],
    ["rules/billing/invoice-on-order.yaml", "npx koopla rules pull"],
    ["config/rules/sync.yaml", "npx koopla rules pull config/rules"],
    ["sync.yaml", "npx koopla rules pull ."],
    ["my rules/invoice-on-order.yaml", 'npx koopla rules pull "my rules"'],
    ['it\'s "$x"/a.yaml', 'npx koopla rules pull "it\'s \\"\\$x\\""'],
  ])("%s → %s", (source, command) => {
    expect(pullCommand(source)).toBe(command);
  });
});

describe("the YAML export (spec §7, ADR-0026 §3)", () => {
  it("has fixtures to read", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  it.each(fixtures)(
    "%s reads back equal, in its key order, with the CLI's parse options",
    async (file) => {
      const doc = JSON.parse(
        readFileSync(join(validDir, file), "utf8"),
      ) as Record<string, unknown>;
      const text = await toYaml(doc);
      const parsed = parseDocument(text, {
        version: "1.2",
        schema: "core",
        uniqueKeys: true,
      });
      expect(parsed.errors).toEqual([]);
      const back = parsed.toJS({ maxAliasCount: 100 }) as unknown;
      expect(back).toEqual(doc);
      expect(JSON.stringify(back)).toBe(JSON.stringify(doc));
    },
  );

  it("keeps the map in the author's order", () => {
    expect(
      mapRows({ map: { billTo: "$.a", amount: "$.b", currency: '"EUR"' } }).map(
        (r) => r.field,
      ),
    ).toEqual(["billTo", "amount", "currency"]);
  });

  it("quotes keys YAML would read as something else", async () => {
    const text = await toYaml({ map: { on: "$.a", "1x": "$.b", yes: "$.c" } });
    const back = parseDocument(text, {
      version: "1.2",
      schema: "core",
    }).toJS() as unknown;
    expect(back).toEqual({ map: { on: "$.a", "1x": "$.b", yes: "$.c" } });
  });
});
