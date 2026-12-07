// koopla test's pure parts (ADR-0021 §10 step 6): the token, the lines and
// the locations.
import { join } from "node:path";
import type { CompatFinding, ContractCheck } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import {
  brokenRules,
  COLLAPSE_ABOVE,
  linesOf,
  placeOf,
} from "../../src/commands/test/lines.js";
import { fileOf, pointerOf } from "../../src/commands/test/locations.js";
import { tokenOf } from "../../src/commands/test/token.js";
import type { JsonObject } from "../../src/kit/index.js";

const APP = `kpl_live_${"3f".repeat(32)}`;
const CI = `kpl_ci_${"55".repeat(32)}`;

describe("tokenOf: KOOPLA_TOKEN, then .env.local (ADR-0021 §4.1)", () => {
  it("takes an app token or a CI token, the environment first", () => {
    expect(tokenOf({ KOOPLA_TOKEN: APP }, { KOOPLA_TOKEN: CI })).toEqual({
      ok: true,
      secret: APP,
      kind: "app",
      source: "env",
    });
    expect(tokenOf({}, { KOOPLA_TOKEN: CI })).toEqual({
      ok: true,
      secret: CI,
      kind: "ci",
      source: "env_file",
    });
  });

  it("skips an empty variable, and is missing with neither", () => {
    expect(
      tokenOf({ KOOPLA_TOKEN: "  " }, { KOOPLA_TOKEN: APP }),
    ).toMatchObject({ ok: true, source: "env_file" });
    expect(tokenOf({}, {})).toEqual({ ok: false, problem: "missing" });
  });

  it("says what a token that isn't one looks like, and nothing more", () => {
    expect(tokenOf({ KOOPLA_TOKEN: `kpl_op_${"a1".repeat(32)}` }, {})).toEqual({
      ok: false,
      problem: "operator",
      source: "env",
    });
    for (const secret of [
      `kpl_live_${"3f".repeat(31)}`,
      `kpl_ci_${"55".repeat(32)}0`,
      `kpl_live_${"3F".repeat(32)}`,
      "ghp_0123456789",
    ])
      expect(tokenOf({}, { KOOPLA_TOKEN: secret })).toEqual({
        ok: false,
        problem: "other",
        source: "env_file",
      });
  });

  it("never reads KOOPLA_OPERATOR_TOKEN", () => {
    expect(tokenOf({ KOOPLA_OPERATOR_TOKEN: APP }, {})).toEqual({
      ok: false,
      problem: "missing",
    });
  });
});

function finding(
  at: string,
  path: readonly string[],
  code: CompatFinding["code"],
  effect: CompatFinding["effect"],
  rules: Readonly<Record<string, readonly string[]>> = {},
): CompatFinding {
  return {
    code,
    effect,
    at,
    path: [...path],
    reason: code,
    rules: Object.entries(rules).map(([rule, fields]) => ({
      rule,
      fields: [...fields],
    })),
  };
}

function check(
  findings: readonly CompatFinding[],
  rules: ContractCheck["rules"] = [],
): ContractCheck {
  return {
    app: "budget",
    version: "3.1.0",
    hub: { name: "hub.local" },
    live: {
      app: "budget",
      version: "3.0.2",
      digest: `sha256:${"0".repeat(64)}`,
      publishedAt: "2026-12-01T09:12:44.120Z",
      actions: 2,
      events: 1,
    },
    publish: "new",
    nextVersion: null,
    using: rules.length,
    report: {
      breaking: findings.some((f) => f.effect === "breaking"),
      affected: [],
      findings: [...findings],
    },
    rules: [...rules],
  };
}

const MANIFEST: JsonObject = {
  app: "budget",
  actions: { add_row: {}, sync_row: {}, export_csv: {} },
  events: { "row.added": {} },
};

describe("linesOf: one line per part (spec §1.3, §5)", () => {
  it("lists every part in the report's order, a broken part per finding", () => {
    const { lines, passed, breaking } = linesOf(
      MANIFEST,
      check([
        finding(
          "/actions/add_row/input",
          ["amount"],
          "type_changed",
          "breaking",
          {
            r: ["amount"],
          },
        ),
        finding("/actions/add_row/input", ["note"], "field_added", "safe"),
        finding("/actions/export_csv", [], "action_added", "safe"),
        finding("/actions/sync_row/output", ["at"], "field_added", "safe"),
        finding("/actions/sync_row/output", ["by"], "required_removed", "safe"),
        finding(
          "/events/row.added/payload",
          ["total"],
          "type_changed",
          "breaking",
        ),
      ]),
    );
    expect(
      lines.map((line) =>
        line.kind === "collapsed"
          ? `${String(line.count)} more`
          : line.kind === "passed"
            ? `${line.place.name} ${line.place.part} ${line.says.kind}`
            : `${line.place.name} ${line.place.part}.${line.place.path.join(".")} ${line.verdict}`,
      ),
    ).toEqual([
      "add_row input.amount breaks",
      "add_row input.note safe",
      "add_row output matches",
      "export_csv action added",
      "sync_row input matches",
      "sync_row output safe",
      "row.added payload.total unused",
    ]);
    expect(passed).toBe(4);
    expect(breaking).toBe(2);
    const safe = lines[5];
    expect(safe?.kind === "passed" && safe.says).toEqual({
      kind: "safe",
      count: 2,
      additions: false,
    });
  });

  it("lists a removed action once, with no part lines", () => {
    const { lines } = linesOf(
      { actions: {} },
      check([
        finding("/actions/close_month", [], "action_removed", "breaking"),
      ]),
    );
    expect(lines).toEqual([
      expect.objectContaining({
        kind: "finding",
        place: { name: "close_month", part: "action", path: [] },
      }),
    ]);
  });

  it(`collapses matching parts above ${String(COLLAPSE_ABOVE)}, last`, () => {
    const actions = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`a${String(i)}`, {}]),
    );
    const { lines, passed } = linesOf(
      { actions },
      check([finding("/actions/a1/input", ["x"], "field_removed", "breaking")]),
    );
    expect(lines.map((line) => line.kind)).toEqual(["finding", "collapsed"]);
    expect(lines.at(-1)).toEqual({ kind: "collapsed", count: 9 });
    expect(passed).toBe(9);
  });

  it("keeps every part at 8 or fewer", () => {
    const actions = Object.fromEntries(
      Array.from({ length: 4 }, (_, i) => [`a${String(i)}`, {}]),
    );
    expect(linesOf({ actions }, check([])).lines).toHaveLength(8);
  });

  it("has no lines when nothing is live (spec §2)", () => {
    expect(linesOf(MANIFEST, { ...check([]), live: null })).toEqual({
      lines: [],
      passed: 0,
      breaking: 0,
    });
  });

  it("sorts by UTF-8 bytes, as the hub does", () => {
    const { lines } = linesOf({ actions: { b: {}, B: {}, é: {} } }, check([]));
    expect(
      lines.flatMap((line) =>
        line.kind === "passed" ? [line.place.name] : [],
      ),
    ).toEqual(["B", "B", "b", "b", "é", "é"]);
  });
});

describe("placeOf", () => {
  it("unescapes the pointer's tokens", () => {
    expect(placeOf("/actions/a~1b~0c/output")).toEqual({
      name: "a/b~c",
      part: "output",
      path: [],
    });
    expect(placeOf("/events/row.deleted")).toEqual({
      name: "row.deleted",
      part: "event",
      path: [],
    });
  });
});

describe("brokenRules: what each rule uses (spec §1.4)", () => {
  const rules: ContractCheck["rules"] = [
    {
      rule: "a-rule",
      on: "budget.row.added",
      call: "ledger.add_entry",
      map: { amount: "$.total\n  + 1", note: "$.total" },
    },
    { rule: "b-rule", on: "x.y", call: "budget.add_row", map: {} },
  ];

  it("orders rules by their first breaking finding, uses by the report", () => {
    const broken = brokenRules(
      check(
        [
          finding(
            "/actions/add_row/input",
            ["category"],
            "required_added",
            "breaking",
            {
              "b-rule": [],
            },
          ),
          finding("/actions/add_row/input", ["note"], "field_added", "safe", {
            "a-rule": ["note"],
          }),
          finding(
            "/events/row.added/payload",
            ["total"],
            "type_changed",
            "breaking",
            {
              "a-rule": ["amount", "note"],
            },
          ),
          finding(
            "/events/row.added/payload",
            ["total"],
            "values_changed",
            "breaking",
            {
              "a-rule": ["amount"],
            },
          ),
          finding("/events/row.deleted", [], "event_removed", "breaking", {
            "b-rule": [],
          }),
        ],
        rules,
      ),
    );
    expect(broken).toEqual([
      {
        rule: "b-rule",
        uses: [
          { kind: "unset", target: "add_row", field: "category" },
          { kind: "runs-on-removed", event: "row.deleted" },
        ],
      },
      {
        rule: "a-rule",
        uses: [
          {
            kind: "maps",
            expression: "$.total + 1",
            target: "ledger.add_entry",
            field: "amount",
          },
          {
            kind: "maps",
            expression: "$.total",
            target: "ledger.add_entry",
            field: "note",
          },
        ],
      },
    ]);
  });

  it("names a whole input or payload, and a removed action", () => {
    const broken = brokenRules(
      check(
        [
          finding("/actions/add_row", [], "action_removed", "breaking", {
            r: [],
          }),
          finding("/actions/sync_row/input", [], "schema_changed", "breaking", {
            r: [],
          }),
          finding(
            "/events/row.added/payload",
            [],
            "schema_changed",
            "breaking",
            {
              r: [],
            },
          ),
        ],
        [
          {
            rule: "r",
            on: "budget.row.added",
            call: "budget.add_row",
            map: {},
          },
        ],
      ),
    );
    expect(broken[0]?.uses).toEqual([
      { kind: "calls-removed", action: "add_row" },
      { kind: "input-changed", action: "sync_row" },
      { kind: "payload-changed", event: "row.added" },
    ]);
  });
});

describe("locations (ADR-0021 §7)", () => {
  const document: JsonObject = {
    version: "3.1.0",
    schemas: {
      Money: {
        type: "object",
        properties: { amount: { type: "number" }, "a/b": { type: "string" } },
      },
    },
    actions: {
      add_row: {
        input: {
          type: "object",
          properties: {
            price: { $ref: "#/schemas/Money" },
            lines: {
              type: "array",
              items: {
                type: "object",
                properties: { qty: { type: "integer" } },
              },
            },
          },
        },
      },
    },
  };
  const at = "/actions/add_row/input";

  it("walks properties, items and local $refs", () => {
    expect(pointerOf(document, at, ["lines", "qty"])).toBe(
      `${at}/properties/lines/items/properties/qty`,
    );
    expect(pointerOf(document, at, ["price", "amount"])).toBe(
      "/schemas/Money/properties/amount",
    );
    expect(pointerOf(document, at, ["price", "a/b"])).toBe(
      "/schemas/Money/properties/a~1b",
    );
  });

  it("lands on the closest parent of what isn't there", () => {
    expect(pointerOf(document, at, ["currency"])).toBe(at);
    expect(pointerOf(document, at, ["price", "cents"])).toBe(
      `${at}/properties/price`,
    );
    expect(pointerOf(document, "/actions/close_month", [])).toBe(
      "/actions/close_month",
    );
  });

  it("stops at a $ref cycle", () => {
    const cyclic: JsonObject = {
      schemas: { A: { $ref: "#/schemas/B" }, B: { $ref: "#/schemas/A" } },
      actions: { x: { input: { $ref: "#/schemas/A" } } },
    };
    expect(pointerOf(cyclic, "/actions/x/input", ["y"])).toBe(
      "/actions/x/input",
    );
  });

  it("names koopla.json from GITHUB_WORKSPACE when it holds it", () => {
    const repo = join("/", "work", "repo");
    expect(fileOf("koopla.json", join(repo, "apps", "budget"), repo)).toBe(
      "apps/budget/koopla.json",
    );
    expect(fileOf("koopla.json", repo, repo)).toBe("koopla.json");
    expect(fileOf("koopla.json", "/elsewhere", repo)).toBe("koopla.json");
    expect(fileOf("koopla.json", repo, undefined)).toBe("koopla.json");
    expect(fileOf("koopla.json", repo, "")).toBe("koopla.json");
  });
});
