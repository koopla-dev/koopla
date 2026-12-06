// The fixtures in spec/fixtures test the checker through the conformance
// runner. These tests cover what a fixture can't: thrown errors, and the
// places where TypeScript deliberately differs from Go.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  actionInput,
  actionOutput,
  checkCall,
  checkManifest,
  eventPayload,
  UnknownSchemaError,
  type CheckedManifest,
} from "../src/validate.js";

const invoicer: unknown = JSON.parse(
  readFileSync(
    new URL("../fixtures/manifests/valid/invoicer.json", import.meta.url),
    "utf8",
  ),
);

function checked(doc: unknown): CheckedManifest {
  const result = checkManifest(doc);
  if (!result.ok) {
    throw new Error(`invalid manifest: ${JSON.stringify(result.problems)}`);
  }
  return result.manifest;
}

/** A valid manifest whose one action has the given input schema. */
function withInput(input: unknown): unknown {
  return {
    koopla: "0.1",
    app: "forms",
    version: "1.0.0",
    transport: { kind: "websocket" },
    actions: { submit: { input, output: true } },
  };
}

describe("checkManifest", () => {
  it("names schemas by their JSON Pointer", () => {
    expect([
      actionInput("create_invoice"),
      actionOutput("create_invoice"),
      eventPayload("invoice.paid"),
    ]).toEqual([
      "/actions/create_invoice/input",
      "/actions/create_invoice/output",
      "/events/invoice.paid/payload",
    ]);
  });

  it.each([
    actionInput("send_reminder"),
    eventPayload("invoice.voided"),
    "/schemas/Invoice", // a shared schema is not an input, output or payload
  ])("throws UnknownSchemaError for %s", (schema) => {
    const manifest = checked(invoicer);

    expect(() => manifest.check(schema, {})).toThrow(UnknownSchemaError);
  });

  it("reports a propertyNames failure in an app's schema at the member", () => {
    // Go reports it at the root until BORG-435.
    const manifest = checked(
      withInput({ type: "object", propertyNames: { pattern: "^[a-z]+$" } }),
    );

    expect(manifest.check(actionInput("submit"), { ok: 1, Bad: 2 })).toEqual([
      {
        code: "schema",
        at: "/Bad",
        message: "property name must be valid",
      },
    ]);
  });

  it("reports problems sorted and without duplicates", () => {
    const result = checkManifest({
      koopla: "0.1",
      app: "a",
      version: "1.0.0",
      transport: { kind: "ftp", url: "ftp://a.example" },
      actions: { aB: { input: { type: "object" }, output: true }, cD: true },
    });
    if (result.ok) {
      throw new Error("want problems");
    }
    const keys = result.problems.map((p) =>
      JSON.stringify([p.at, p.code, p.message]),
    );

    expect(new Set(keys).size).toBe(keys.length);
    expect(result.problems.map((p) => p.at)).toEqual(
      result.problems.map((p) => p.at).sort(),
    );
  });
});

describe("checkCall", () => {
  it("accepts a valid call and refuses an invalid one", () => {
    expect(checkCall({ jsonrpc: "2.0", id: "call_1", result: null })).toEqual(
      [],
    );
    expect(
      checkCall({ jsonrpc: "2.0", id: "call_1", result: null, error: {} }),
    ).toContainEqual(expect.objectContaining({ code: "schema", at: "/error" }));
  });
});
