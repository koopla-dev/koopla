// merge (ADR-0014 §5): plain JSON, table-driven, one case per ownership
// row. Every case also checks the fixed point: merging the same code into
// the result changes nothing.
import { describe, expect, it } from "vitest";
import type { JsonObject } from "../../src/kit/index.js";
import {
  merge,
  type Generated,
  type Merged,
} from "../../src/manifest/index.js";

const HEAD = {
  koopla: "0.1",
  app: "shop",
  version: "1.0.0",
  transport: { kind: "http", url: "http://localhost:3000/api/koopla" },
};

const REFUND = {
  input: {
    type: "object",
    properties: { id: { type: "string" }, amount: { type: "number" } },
    required: ["id", "amount"],
  },
  output: { $ref: "#/schemas/Refund" },
};
const REFUND_SCHEMA = {
  type: "object",
  properties: { id: { type: "string" }, status: { enum: ["pending", "done"] } },
  required: ["id", "status"],
};

function code(parts: Partial<Generated> = {}): Generated {
  return {
    actions: { refund_order: REFUND },
    events: {},
    schemas: { Refund: REFUND_SCHEMA },
    gaps: new Set(),
    ...parts,
  };
}

function file(parts: JsonObject = {}): JsonObject {
  return {
    ...HEAD,
    actions: { refund_order: REFUND },
    events: {},
    schemas: { Refund: REFUND_SCHEMA },
    ...parts,
  };
}

const all = (generated: Generated, extra: readonly string[] = []) => ({
  actions: new Set([...Object.keys(generated.actions), ...extra]),
  events: new Set(Object.keys(generated.events)),
});

/** Merges, and checks a second merge of the same code is a fixed point. */
function run(
  generated: Generated,
  existing: JsonObject | undefined,
  chosen = all(generated),
): Merged {
  const merged = merge({ head: HEAD, generated, chosen, file: existing });
  const again = merge({ head: HEAD, generated, chosen, file: merged.document });
  expect(again.document, "a second merge changes nothing").toEqual(
    merged.document,
  );
  expect(JSON.stringify(again.document), "nor the key order").toBe(
    JSON.stringify(merged.document),
  );
  expect(again.changes).toEqual([]);
  return merged;
}

describe("merge: a first run", () => {
  it("writes the head, the entries and the named schemas, in that order", () => {
    const { document, changes } = run(code(), undefined);
    expect(Object.keys(document)).toEqual([
      "koopla",
      "app",
      "version",
      "transport",
      "actions",
      "events",
      "schemas",
    ]);
    expect(changes.map((c) => [c.change, c.kind, c.name, c.usedBy])).toEqual([
      ["added", "action", "refund_order", undefined],
      ["added", "schema", "Refund", "refund_order.output"],
    ]);
  });

  it("leaves schemas out when there are no named types", () => {
    const { document } = run(
      code({
        actions: {
          ping: { input: { type: "object" }, output: { type: "null" } },
        },
        schemas: {},
      }),
      undefined,
    );
    expect(document).not.toHaveProperty("schemas");
  });
});

describe("merge: who owns what on a later run", () => {
  it("keeps the file's head, and its keys in its order", () => {
    const existing = file({ version: "2.3.0" });
    const reordered = {
      schemas: existing["schemas"],
      app: "renamed",
      ...existing,
    } as JsonObject;
    const { document } = run(code(), reordered);
    expect(document["app"]).toBe("shop");
    expect(document["version"]).toBe("2.3.0");
    expect(Object.keys(document)).toEqual(Object.keys(reordered));
  });

  it("keeps an entry's own keywords from the file", () => {
    const { document, changes } = run(
      code({
        actions: {
          refund_order: {
            ...REFUND,
            description: "From the code",
            idempotent: true,
          },
        },
      }),
      file({
        actions: {
          refund_order: { description: "Mine", timeoutMs: 5000, ...REFUND },
        },
      }),
    );
    expect(document["actions"]).toEqual({
      refund_order: { description: "Mine", timeoutMs: 5000, ...REFUND },
    });
    expect(changes).toEqual([]);
  });

  it("takes shape from the code: a new property and a changed type", () => {
    const generated = code({
      schemas: {
        Refund: {
          type: "object",
          properties: {
            id: { type: "number" },
            status: { enum: ["pending", "done"] },
            note: { type: "string" },
          },
          required: ["id", "status", "note"],
        },
      },
    });
    const { document, changes } = run(generated, file());
    expect((document["schemas"] as JsonObject)["Refund"]).toEqual(
      generated.schemas["Refund"],
    );
    expect(changes).toEqual([
      {
        kind: "schema",
        name: "Refund",
        change: "changed",
        details: [
          { kind: "adds", path: "", what: "note" },
          { kind: "type", path: "id", now: "number", was: "string" },
        ],
      },
    ]);
  });

  it("keeps refinements and metadata from the file, under the code's shape", () => {
    const refined = {
      type: "object",
      description: "A refund",
      properties: {
        id: { type: "string", format: "uuid" },
        status: { enum: ["pending", "done"], description: "Where it is" },
      },
      required: ["id", "status"],
    };
    const { document, changes } = run(
      code(),
      file({ schemas: { Refund: refined } }),
    );
    expect((document["schemas"] as JsonObject)["Refund"]).toEqual(refined);
    expect(changes).toEqual([]);
  });

  it("keeps a refinement on a property whose type changed", () => {
    const generated = code({
      schemas: {
        Refund: {
          ...REFUND_SCHEMA,
          properties: { ...REFUND_SCHEMA.properties, id: { type: "number" } },
        },
      },
    });
    const { document } = run(
      generated,
      file({
        schemas: {
          Refund: {
            ...REFUND_SCHEMA,
            properties: {
              ...REFUND_SCHEMA.properties,
              id: { type: "string", minimum: 1 },
            },
          },
        },
      }),
    );
    expect(
      (document["schemas"] as { Refund: { properties: JsonObject } }).Refund
        .properties["id"],
    ).toEqual({
      type: "number",
      minimum: 1,
    });
  });

  it("keeps the file's order of properties, required and enum values", () => {
    const shuffled = {
      type: "object",
      properties: {
        status: { enum: ["done", "pending"] },
        id: { type: "string" },
      },
      required: ["status", "id"],
    };
    const { document, changes } = run(
      code(),
      file({ schemas: { Refund: shuffled } }),
    );
    expect(JSON.stringify((document["schemas"] as JsonObject)["Refund"])).toBe(
      JSON.stringify(shuffled),
    );
    expect(changes).toEqual([]);
  });

  it("names an enum value added or dropped, and required changes", () => {
    const generated = code({
      schemas: {
        Refund: {
          type: "object",
          properties: {
            id: { type: "string" },
            status: { enum: ["pending", "partial"] },
          },
          required: ["id"],
        },
      },
    });
    const { changes } = run(generated, file());
    expect(changes[0]?.details).toEqual([
      { kind: "adds", path: "status", what: '"partial"' },
      { kind: "drops", path: "status", what: '"done"' },
      { kind: "required", path: "status", required: false },
    ]);
  });
});

describe("merge: gaps", () => {
  const gap = "/actions/refund_order/input/properties/amount";
  const open = code({
    actions: {
      refund_order: {
        ...REFUND,
        input: {
          ...REFUND.input,
          properties: { id: { type: "string" }, amount: {} },
        },
      },
    },
    gaps: new Set([gap]),
  });

  it("writes {} at a gap on a first run", () => {
    const { document } = run(open, undefined);
    expect(document).toMatchObject({
      actions: { refund_order: { input: { properties: { amount: {} } } } },
    });
  });

  it("keeps the file's schema whole where the user filled the gap", () => {
    const filled = { type: "integer", minimum: 1, description: "In cents" };
    const existing = file({
      actions: {
        refund_order: {
          ...REFUND,
          input: {
            ...REFUND.input,
            properties: { id: { type: "string" }, amount: filled },
          },
        },
      },
    });
    const { document, changes } = run(open, existing);
    expect(document).toMatchObject({
      actions: { refund_order: { input: { properties: { amount: filled } } } },
    });
    expect(changes).toEqual([]);
  });

  it("says when a typed property becomes a gap", () => {
    const { changes } = run({ ...open, gaps: new Set() }, file());
    expect(changes[0]?.details).toEqual([
      { kind: "any", path: "input.amount" },
    ]);
  });
});

describe("merge: removals and schemas", () => {
  it("removes an entry that wasn't chosen, then the schemas nothing uses", () => {
    const { document, changes, unchanged } = run(code(), file(), {
      actions: new Set(),
      events: new Set(),
    });
    expect(document["actions"]).toEqual({});
    expect(document).not.toHaveProperty("schemas");
    expect(changes.map((c) => [c.change, c.kind, c.name])).toEqual([
      ["removed", "action", "refund_order"],
      ["removed", "schema", "Refund"],
    ]);
    expect(unchanged).toBe(0);
  });

  it("keeps a chosen entry no finder found, unchanged, and the schemas it uses", () => {
    const manual = {
      input: { type: "object" },
      output: { $ref: "#/schemas/Manual" },
    };
    const existing = file({
      actions: { refund_order: REFUND, export_csv: manual },
      schemas: { Refund: REFUND_SCHEMA, Manual: { type: "string" } },
    });
    const { document, changes, unchanged } = run(
      code(),
      existing,
      all(code(), ["export_csv"]),
    );
    expect(document["actions"]).toEqual({
      refund_order: REFUND,
      export_csv: manual,
    });
    expect(document["schemas"]).toEqual({
      Refund: REFUND_SCHEMA,
      Manual: { type: "string" },
    });
    expect(changes).toEqual([]);
    expect(unchanged).toBe(4);
  });

  it("orders the plan added, changed, removed", () => {
    const generated = code({
      actions: {
        refund_order: { ...REFUND, output: { type: "null" } },
        get_order: { input: { type: "object" }, output: { type: "string" } },
      },
      schemas: {},
    });
    const existing = file({
      actions: { refund_order: REFUND, cancel_order: REFUND },
    });
    const { changes } = run(generated, existing);
    expect(changes.map((c) => [c.change, c.kind, c.name])).toEqual([
      ["added", "action", "get_order"],
      ["changed", "action", "refund_order"],
      ["removed", "action", "cancel_order"],
      ["removed", "schema", "Refund"],
    ]);
  });
});
