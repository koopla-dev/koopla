// The schema diff (ADR-0023 §7): resolving $refs, the structural diff, the
// annotation of each changed line, folding and the unified column.
import { describe, expect, it } from "vitest";
import {
  annotate,
  diffSchemas,
  foldRows,
  INLINE_BUDGET,
  partSchema,
  rowOf,
  unified,
  type Json,
  type Line,
  type Row,
} from "../src/pages/contracts/schemaDiff.js";
import { budgetFrom, budgetTo, finding } from "./contracts-data.js";

const text = (rows: readonly Row[], side: "left" | "right") =>
  rows.map((r) => r[side]?.text ?? null);

const changes = (rows: readonly Row[]) =>
  rows.map((r) => [
    r.left?.change ?? (r.left ? "·" : "_"),
    r.right?.change ?? (r.right ? "·" : "_"),
  ]);

const effects = (rows: readonly Row[]) =>
  rows
    .flatMap((r) => [r.left, r.right])
    .filter((l): l is Line => l !== null && l.change !== null)
    .map((l) => `${l.text.trim()} ${l.effect ?? "neutral"}`);

describe("partSchema: $refs inlined (ADR-0023 §7.1)", () => {
  const doc = {
    schemas: {
      Money: {
        type: "object",
        properties: { code: { $ref: "#/schemas/Money/$defs/Code" } },
        $defs: { Code: { type: "string" } },
      },
      Category: {
        type: "object",
        properties: { parent: { $ref: "#/schemas/Category" } },
      },
    },
    actions: {
      pay: {
        input: {
          type: "object",
          properties: {
            total: { $ref: "#/schemas/Money", description: "What to pay" },
          },
        },
        output: { $ref: "#/schemas/Category" },
      },
    },
    events: { "order.paid": { payload: { type: "object" } } },
  };

  it("replaces a $ref and a #/schemas/X/$defs/Y one, keeping its siblings", () => {
    const got = partSchema(doc, "action", "pay", "input");
    expect(got?.cut).toBe(false);
    expect(got?.schema).toEqual({
      type: "object",
      properties: {
        total: {
          type: "object",
          properties: { code: { type: "string" } },
          $defs: { Code: { type: "string" } },
          description: "What to pay",
        },
      },
    });
  });

  it("leaves a loop as written", () => {
    expect(partSchema(doc, "action", "pay", "output")?.schema).toEqual({
      type: "object",
      properties: { parent: { $ref: "#/schemas/Category" } },
    });
  });

  it("finds events' payloads, and nothing for a missing part", () => {
    expect(partSchema(doc, "event", "order.paid", "payload")?.schema).toEqual({
      type: "object",
    });
    expect(partSchema(doc, "action", "nope", "input")).toBeUndefined();
    expect(partSchema({}, "event", "x", "payload")).toBeUndefined();
  });

  it("stops inlining past the budget and says so", () => {
    // Each Wide fans out to 10 Leafs: 1,000 objects per level.
    const wide = (next: string) => ({
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: 10 }, (_, i) => [`p${String(i)}`, { $ref: next }]),
      ),
    });
    const big = {
      schemas: {
        A: wide("#/schemas/B"),
        B: wide("#/schemas/C"),
        C: wide("#/schemas/D"),
        D: wide("#/schemas/E"),
        E: { type: "string" },
      },
      actions: { go: { input: { $ref: "#/schemas/A" }, output: {} } },
    };
    const got = partSchema(big, "action", "go", "input");
    expect(got?.cut).toBe(true);
    expect(JSON.stringify(got?.schema)).toContain('"$ref":"#/schemas/');
    let objects = 0;
    const walk = (v: Json) => {
      if (v !== null && typeof v === "object") {
        if (!Array.isArray(v)) objects++;
        Object.values(v).forEach(walk);
      }
    };
    walk(got?.schema ?? null);
    expect(objects).toBeLessThan(INLINE_BUDGET * 2);
  });
});

describe("diffSchemas: the board's add_row (Contracts.dc.html)", () => {
  const rows = diffSchemas(budgetFrom, budgetTo);

  it("lines up members by name, with blank cells", () => {
    expect(text(rows, "left")).toEqual([
      "{",
      '  "type": "object",',
      '  "properties": {',
      '    "amount": { "type": "number" },',
      '    "category": { "type": "string" },',
      '    "currency": { "type": "string" },',
      '    "id": { "type": "string" }',
      null,
      "  },",
      '  "required": ["id", "amount"]',
      "}",
    ]);
    expect(text(rows, "right")).toEqual([
      "{",
      '  "type": "object",',
      '  "properties": {',
      '    "amount": { "type": "string" },',
      '    "category": { "type": "string" },',
      null,
      '    "id": { "type": "string" },',
      '    "note": { "type": "string" }',
      "  },",
      '  "required": ["id", "amount", "category"]',
      "}",
    ]);
    expect(changes(rows)).toEqual([
      ["·", "·"],
      ["·", "·"],
      ["·", "·"],
      ["changed", "changed"],
      ["·", "·"],
      ["removed", "_"],
      ["·", "·"],
      ["_", "added"],
      ["·", "·"],
      ["changed", "changed"],
      ["·", "·"],
    ]);
  });

  it("gives each line its value path", () => {
    expect(rows.map((r) => (r.left ?? r.right)?.path)).toEqual([
      [],
      [],
      [],
      ["amount"],
      ["category"],
      ["currency"],
      ["id"],
      ["note"],
      [],
      [],
      [],
    ]);
  });

  it("annotates each changed line from the findings, breaking winning", () => {
    const at = "/actions/add_row/input";
    const got = annotate(rows, [
      finding("type_changed", "breaking", at, ["amount"]),
      finding("field_removed", "breaking", at, ["currency"]),
      finding("field_added", "safe", at, ["note"]),
      finding("required_added", "breaking", at, ["category"]),
    ]);
    expect(effects(got)).toEqual([
      '"amount": { "type": "number" }, breaking',
      '"amount": { "type": "string" }, breaking',
      '"currency": { "type": "string" }, breaking',
      '"note": { "type": "string" } safe',
      '"required": ["id", "amount"] breaking',
      '"required": ["id", "amount", "category"] breaking',
    ]);
  });

  it("finds the first row a finding annotates", () => {
    const f = finding("field_added", "safe", "/actions/add_row/input", [
      "note",
    ]);
    expect(rowOf(rows, f)).toBe(7);
    expect(
      rowOf(rows, finding("type_changed", "breaking", "x", ["nowhere"])),
    ).toBe(-1);
  });
});

describe("diffSchemas: each kind of row", () => {
  it("a removed and an added side, and a whole action added", () => {
    const rows = diffSchemas(undefined, { type: "object" });
    expect(changes(rows)).toEqual([["_", "added"]]);
    const got = annotate(rows, [
      finding("action_added", "safe", "/actions/x", []),
    ]);
    expect(effects(got)).toEqual(['{ "type": "object" } safe']);
  });

  it("arrays of scalars compare whole, on one line", () => {
    const rows = diffSchemas(
      { enum: ["a", "b"], type: "string" },
      { enum: ["a", "b", "c"], type: "string" },
    );
    // An object holding an array stays on more lines, so required and enum
    // each keep a line of their own to annotate.
    expect(text(rows, "right")).toEqual([
      "{",
      '  "type": "string",',
      '  "enum": ["a", "b", "c"]',
      "}",
    ]);
    expect(changes(rows)[2]).toEqual(["changed", "changed"]);
  });

  it("other arrays line up by index", () => {
    const rows = diffSchemas(
      {
        allOf: [
          { type: "object", properties: { a: { type: "string" } } },
          { required: ["a"] },
        ],
      },
      {
        allOf: [{ type: "object", properties: { a: { type: "integer" } } }],
      },
    );
    expect(text(rows, "left")).toEqual([
      "{",
      '  "allOf": [',
      "    {",
      '      "type": "object",',
      '      "properties": {',
      '        "a": { "type": "string" }',
      "      }",
      "    },",
      "    {",
      '      "required": ["a"]',
      "    }",
      "  ]",
      "}",
    ]);
    expect(changes(rows).slice(8, 11)).toEqual([
      ["removed", "_"],
      ["removed", "_"],
      ["removed", "_"],
    ]);
    // allOf branches add nothing to the path.
    expect(rows[5]?.left?.path).toEqual(["a"]);
  });

  it("a scalar that differs is one changed row; a different shape is removed and added", () => {
    const rows = diffSchemas(
      { type: "object", additionalProperties: false },
      {
        type: "object",
        additionalProperties: {
          type: "string",
          maxLength: 3,
          pattern: "^[a-z]+[0-9]*$",
        },
      },
    );
    expect(changes(rows)).toEqual([
      ["·", "·"],
      ["·", "·"],
      ["removed", "added"],
      ["_", "added"],
      ["_", "added"],
      ["_", "added"],
      ["_", "added"],
      ["·", "·"],
    ]);
  });

  it("paths go through items, not into anyOf, which compat compares whole", () => {
    const before: Json = {
      type: "object",
      properties: {
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: { qty: { type: "integer" } },
          },
        },
        pick: {
          anyOf: [{ type: "object", properties: { x: { type: "string" } } }],
        },
      },
    };
    const rows = diffSchemas(before, before);
    const qty = rows.find((r) => r.left?.text.includes('"qty"'));
    expect(qty?.left?.path).toEqual(["lines", "qty"]);
    const x = rows.find((r) => r.left?.text.includes('"x"'));
    expect(x?.left?.path).toEqual(["pick"]);
    expect(x?.left?.keyword).toBe("anyOf");
  });
});

describe("annotate: ADR-0023 §7.3's table", () => {
  it("a line at or below a schema_changed takes its effect", () => {
    const rows = diffSchemas(
      {
        type: "object",
        properties: { p: { anyOf: [{ type: "string" }, { type: "integer" }] } },
      },
      {
        type: "object",
        properties: { p: { anyOf: [{ type: "string" }, { type: "number" }] } },
      },
    );
    const got = annotate(rows, [
      finding("schema_changed", "breaking", "/actions/a/input", ["p"]),
    ]);
    expect(effects(got)).toEqual([
      '{ "type": "integer" } breaking',
      '{ "type": "number" } breaking',
    ]);
  });

  it("a description change is neutral, even beside a finding at its path", () => {
    const rows = diffSchemas(
      {
        type: "object",
        properties: {
          p: {
            type: "string",
            description: "Old words",
            maxLength: 3,
            minLength: 1,
          },
        },
      },
      {
        type: "object",
        properties: {
          p: {
            type: "string",
            description: "New words",
            maxLength: 5,
            minLength: 1,
          },
        },
      },
    );
    const got = annotate(rows, [
      finding("constraint_changed", "safe", "/actions/a/input", ["p"]),
    ]);
    expect(effects(got)).toEqual([
      '"description": "Old words", neutral',
      '"description": "New words", neutral',
      '"maxLength": 3, safe',
      '"maxLength": 5, safe',
    ]);
  });

  it("a field removed with what is under it takes its finding's effect throughout", () => {
    const rows = diffSchemas(
      {
        type: "object",
        properties: {
          meta: {
            type: "object",
            properties: { a: { type: "string" }, b: { type: "string" } },
          },
        },
      },
      { type: "object", properties: {} },
    );
    const got = annotate(rows, [
      finding("field_removed", "safe", "/actions/a/input", ["meta"]),
    ]);
    expect(effects(got).every((e) => e.endsWith(" safe"))).toBe(true);
    expect(effects(got)).toHaveLength(7);
  });

  it("a changed line no finding covers is neutral", () => {
    const rows = diffSchemas({ type: "string" }, { type: "integer" });
    expect(effects(annotate(rows, []))).toEqual([
      '{ "type": "string" } neutral',
      '{ "type": "integer" } neutral',
    ]);
  });
});

describe("foldRows: 3 rows of context, runs of 4 or more fold (spec §6.3)", () => {
  const long = (changeAt: number, n = 30) => {
    const props = (t: string) =>
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => [
          `f${String(i).padStart(2, "0")}`,
          { type: i === changeAt ? t : "string" },
        ]),
      );
    return diffSchemas(
      { type: "object", properties: props("integer") },
      { type: "object", properties: props("number") },
    );
  };

  it("folds unchanged runs away from the change", () => {
    const rows = long(15);
    const segs = foldRows(rows, false);
    expect(segs.map((s) => s.kind)).toEqual(["fold", "rows", "fold"]);
    const shown = segs[1];
    expect(shown?.kind === "rows" && shown.rows.length).toBe(7);
  });

  it("keeps a run shorter than 4", () => {
    // Change at f02 → rows 0–1 ({ and properties) and f00–f01 are within 3 rows.
    const segs = foldRows(long(1), false);
    expect(segs[0]?.kind).toBe("rows");
  });

  it("breaking only folds safe and neutral rows too", () => {
    const rows = annotate(long(15), []);
    expect(foldRows(rows, true).map((s) => s.kind)).toEqual(["fold"]);
  });
});

describe("unified: one column below wide (spec §6.7)", () => {
  it("shows a changed row's from line, then its to line; unchanged once", () => {
    const rows = diffSchemas({ type: "string" }, { type: "integer" });
    expect(rows.flatMap(unified).map((u) => u.side)).toEqual(["from", "to"]);
    const same = diffSchemas(
      { type: "object", properties: {} },
      { type: "object", properties: {} },
    );
    expect(same.flatMap(unified).every((u) => u.side === "both")).toBe(true);
  });
});
