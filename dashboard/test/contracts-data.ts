// Builders for the Contracts page's tests: the board's Budget, findings,
// comparisons and rule states (Contracts.dc.html, ADR-0023).
import type {
  CompatFinding,
  ContractComparison,
  RuleState,
} from "@koopla/spec/types";
import type { Json } from "../src/pages/contracts/schemaDiff.js";

/** A finding at a part, used by the rules given. */
export function finding(
  code: CompatFinding["code"],
  effect: CompatFinding["effect"],
  at: string,
  path: string[],
  rules: CompatFinding["rules"] = [],
  reason = "changed",
): CompatFinding {
  return { code, effect, at, path, reason, rules };
}

/** The board's add_row input at v3.0.2 (Contracts.dc.html). */
export const budgetFrom: Json = {
  type: "object",
  properties: {
    id: { type: "string" },
    amount: { type: "number" },
    currency: { type: "string" },
    category: { type: "string" },
  },
  required: ["id", "amount"],
};

/** And at v3.1.0. */
export const budgetTo: Json = {
  type: "object",
  properties: {
    id: { type: "string" },
    amount: { type: "string" },
    category: { type: "string" },
    note: { type: "string" },
  },
  required: ["id", "amount", "category"],
};

const sync = (rowId: string, extra: Record<string, Json> = {}): Json => ({
  type: "object",
  properties: { rowId: { type: rowId }, values: { type: "object" }, ...extra },
});

/** Budget's manifests on the board: 2.9.0, 3.0.0, 3.0.2 and 3.1.0. */
export function budgetManifest(version: string): Record<string, Json> {
  const current = version === "3.1.0";
  return {
    koopla: "0.1",
    app: "budget",
    version,
    transport: { kind: "http", url: "https://budget.example/koopla" },
    actions: {
      add_row: {
        input: current ? budgetTo : budgetFrom,
        output: { type: "object", properties: { id: { type: "string" } } },
      },
      sync_row: {
        input: current
          ? sync("integer", {
              updatedAt: { type: "string" },
              dryRun: { type: "boolean" },
            })
          : sync("string"),
        output: { type: "object" },
      },
    },
    events: {
      "row.added": {
        payload: { type: "object", properties: { id: { type: "string" } } },
      },
    },
  };
}

const IN = "/actions/add_row/input";
const SYNC = "/actions/sync_row/input";
const both = [
  { rule: "expenses-to-budget", fields: ["amount"] },
  { rule: "invoice-to-budget", fields: ["amount"] },
];

/** The board's 4 breaking and 3 safe changes, 3.0.2 → 3.1.0. */
export const budgetFindings: CompatFinding[] = [
  finding("type_changed", "breaking", IN, ["amount"], both, "number → string"),
  finding("required_added", "breaking", IN, ["category"], [], "now required"),
  finding(
    "field_removed",
    "breaking",
    IN,
    ["currency"],
    [{ rule: "invoice-to-budget", fields: ["currency"] }],
    "removed",
  ),
  finding("field_added", "safe", IN, ["note"], [], "added"),
  finding("field_added", "safe", SYNC, ["dryRun"], [], "added"),
  finding("type_changed", "breaking", SYNC, ["rowId"], [], "string → integer"),
  finding("field_added", "safe", SYNC, ["updatedAt"], [], "added"),
];

export function budgetComparison(
  from = "3.0.2",
  findings = budgetFindings,
  revision = 14,
): ContractComparison {
  const breaking = findings.filter((f) => f.effect === "breaking");
  return {
    app: "budget",
    from,
    to: "3.1.0",
    revision,
    report: {
      breaking: breaking.length > 0,
      affected: [
        ...new Set(breaking.flatMap((f) => f.rules.map((r) => r.rule))),
      ].sort(),
      findings,
    },
  };
}

/** A rule paused by budget's contract, last working with good. */
export function pausedAt(
  rule: string,
  app = "budget",
  good = "3.0.2",
  held = 0,
): RuleState {
  return {
    rule,
    state: "paused",
    pauses: [
      {
        cause: "contract",
        app,
        good,
        broken: "3.1.0",
        findings: [
          finding(
            "type_changed",
            "breaking",
            IN,
            ["amount"],
            [{ rule, fields: ["amount"] }],
          ),
        ],
        at: "2026-12-06T15:02:00.000Z",
        by: null,
      },
    ],
    pins: [],
    held,
  };
}

export function running(
  rule: string,
  patch: Partial<RuleState> = {},
): RuleState {
  return { rule, state: "running", pauses: [], pins: [], held: 0, ...patch };
}

/** The value, or a failed test when it is missing. */
export function defined<T>(v: T | undefined): T {
  if (v === undefined) throw new Error("expected a value");
  return v;
}
