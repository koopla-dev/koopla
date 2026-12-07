// TypeScript types → JSON Schema (ADR-0014 §4): one fixture type per row,
// and each kind of gap with its `at`. The fixture is apps/types/types.ts.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { VariableDeclaration } from "typescript";
import {
  checkDocument,
  createScan,
  loadTypeScript,
  readProject,
  type Scan,
} from "../../src/manifest/index.js";
import { buildSchemas, type BuiltSchemas } from "../../src/manifest/schema.js";
import { cleanApps, copyApp } from "../support/apps.js";

let scan: Scan;

beforeAll(async () => {
  const read = await readProject(copyApp("types"));
  if (read.kind !== "found") throw new Error("no package.json");
  scan = createScan(await loadTypeScript(), read.project);
});
afterAll(cleanApps);
// Each run builds a TypeScript program over a real app: seconds, not ms.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** The declaration of an exported const in types.ts. */
function declared(name: string): VariableDeclaration {
  const { ts } = scan;
  for (const file of scan.files) {
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
          return declaration;
      }
    }
  }
  throw new Error(`types.ts has no ${name}`);
}

/** Builds the schemas for the named consts, each as an event's payload. */
function build(...names: string[]): BuiltSchemas {
  return buildSchemas(
    scan,
    names.map((name) => {
      const node = declared(name);
      return {
        source: {
          kind: "type",
          type: scan.checker.getTypeAtLocation(node),
          node,
        },
        place: { at: `/events/${name}/payload`, path: `${name}.payload` },
      };
    }),
  );
}

function schemaOf(name: string): unknown {
  return build(name).schemas[0];
}

describe("schemas from types", () => {
  it.each([
    ["text", { type: "string" }],
    ["amount", { type: "number" }],
    ["flag", { type: "boolean" }],
    ["nothing", { type: "null" }],
    ["literal", { const: "paid" }],
    ["literals", { enum: ["open", "paid", "refunded"] }],
    ["primitives", { type: ["null", "number", "string"] }],
    [
      "mixed",
      {
        anyOf: [
          { type: "array", items: { type: "string" } },
          {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
          },
        ],
      },
    ],
    [
      "object",
      {
        type: "object",
        properties: {
          id: { type: "string", description: "The order's id." },
          note: { type: "string" },
          maybe: { type: "number" },
        },
        required: ["id"],
      },
    ],
    ["list", { type: "array", items: { type: "string" } }],
    [
      "pair",
      {
        type: "array",
        prefixItems: [{ type: "string" }, { type: "number" }],
        minItems: 2,
        maxItems: 2,
      },
    ],
    ["index", { type: "object", additionalProperties: { type: "number" } }],
    ["record", { type: "object", additionalProperties: { type: "boolean" } }],
    ["when", { type: "string", format: "date-time" }],
    [
      "page",
      {
        type: "object",
        properties: { items: { type: "array", items: { type: "number" } } },
        required: ["items"],
      },
    ],
  ])("%s", (name, schema) => {
    expect(schemaOf(name)).toEqual(schema);
  });

  it("puts named types in schemas, by reference", () => {
    const built = build("line", "money", "status");
    expect(built.schemas).toEqual([
      { $ref: "#/schemas/Line" },
      { $ref: "#/schemas/Money" },
      { $ref: "#/schemas/Status" },
    ]);
    expect(built.named).toEqual({
      Line: {
        description: "A line on an order.",
        type: "object",
        properties: { sku: { type: "string" }, qty: { type: "number" } },
        required: ["sku", "qty"],
      },
      Money: {
        type: "object",
        properties: {
          amount: { type: "number" },
          currency: { type: "string" },
        },
        required: ["amount", "currency"],
      },
      Status: { enum: ["done", "open"] },
    });
  });

  it("builds documents the spec's checker accepts", () => {
    const names = [
      "object",
      "mixed",
      "pair",
      "index",
      "when",
      "line",
      "money",
      "status",
      "anything",
      "map",
      "tree",
    ];
    const built = build(...names);
    const document = {
      koopla: "0.1",
      app: "types",
      version: "0.1.0",
      transport: { kind: "http", url: "http://localhost:3000/api/koopla" },
      actions: {},
      events: Object.fromEntries(
        names.map((name, i) => [
          `type.${name.toLowerCase()}`,
          { payload: built.schemas[i] },
        ]),
      ),
      schemas: built.named,
    };
    expect(checkDocument(document)).toEqual([]);
  });
});

describe("gaps", () => {
  it.each([
    ["anything", "any"],
    ["unknownValue", "unknown"],
    ["big", "bigint"],
    ["sym", "symbol"],
    ["map", "map"],
    ["set", "set"],
    ["fn", "function"],
  ])("%s is a gap: %s", (name, reason) => {
    const built = build(name);
    expect(built.schemas[0]).toEqual({});
    expect(built.gaps).toEqual([
      {
        at: `/events/${name}/payload`,
        path: `${name}.payload`,
        reason,
        file: "types.ts",
        line: expect.any(Number) as number,
      },
    ]);
  });

  it("points at the property inside", () => {
    const built = build("holder");
    expect(built.gaps.map((gap) => [gap.at, gap.path, gap.reason])).toEqual([
      [
        "/events/holder/payload/properties/inner/properties/value",
        "holder.payload.inner.value",
        "any",
      ],
    ]);
  });

  it("stops at recursion through an anonymous type", () => {
    const built = build("tree");
    expect(built.gaps.map((gap) => [gap.at, gap.reason])).toEqual([
      ["/events/tree/payload/properties/parent", "recursive"],
    ]);
  });

  it("opens an action's input root as an object", () => {
    const node = declared("anything");
    const built = buildSchemas(scan, [
      {
        source: {
          kind: "type",
          type: scan.checker.getTypeAtLocation(node),
          node,
        },
        place: { at: "/actions/a/input", path: "a.input", inputRoot: true },
      },
    ]);
    expect(built.schemas[0]).toEqual({ type: "object" });
    expect(built.gaps[0]?.at).toBe("/actions/a/input");
  });
});
