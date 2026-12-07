// rules/locate: pointers into YAML and JSON files (ADR-0017 §3, §10).
import * as yaml from "yaml";
import { describe, expect, it } from "vitest";
import { parseRule } from "../../src/rules/index.js";

function locator(text: string, extension = ".yaml") {
  const parsed = parseRule(yaml, text, extension);
  if (parsed.kind !== "parsed") throw new Error(parsed.kind);
  return parsed.locate;
}

const YAML = `rule: invoice-on-order
on: shop.order.paid
call: invoicer.create_invoice
map:
  billTo: $.customer.emial
  amount: $.total
retry:
  attempts: 3
`;

describe("locate", () => {
  const at = locator(YAML);

  it("points at a scalar's value", () => {
    expect(at("/call")).toEqual({ line: 3, column: 7 });
    expect(at("/map/billTo")).toEqual({ line: 5, column: 11 });
    expect(at("/retry/attempts")).toEqual({ line: 8, column: 13 });
  });

  it("points at a mapping's key line", () => {
    expect(at("/map")).toEqual({ line: 4, column: 1 });
  });

  it("lands a missing key on its closest parent", () => {
    expect(at("/map/currency")).toEqual({ line: 4, column: 1 });
    expect(at("/retry/backoff")).toEqual({ line: 7, column: 1 });
  });

  it("points the root at the start", () => {
    expect(at("")).toEqual({ line: 1, column: 1 });
    expect(at("/")).toEqual({ line: 1, column: 1 });
  });

  it("works on JSON, and unescapes ~0 and ~1", () => {
    const json = locator(
      `{
  "rule": "a",
  "map": {
    "a/b": "$.x",
    "c~d": "$.y"
  }
}`,
      ".json",
    );
    expect(json("/map/a~1b")).toEqual({ line: 4, column: 12 });
    expect(json("/map/c~0d")).toEqual({ line: 5, column: 12 });
    expect(json("/map/missing")).toEqual({ line: 3, column: 3 });
  });
});
