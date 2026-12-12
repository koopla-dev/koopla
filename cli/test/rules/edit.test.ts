// rules/edit.ts: a draft goes into its file with only the changed entries
// different, byte for byte (ADR-0026 §3, spec cli-rules-pull §12).
import * as yaml from "yaml";
import { describe, expect, it } from "vitest";
import { editRule, newRuleText } from "../../src/rules/edit.js";
import { parseRule } from "../../src/rules/read.js";
import type { JsonValue } from "../../src/kit/index.js";

const BEFORE = {
  rule: "invoice-on-order",
  on: "shop.order.paid",
  call: "invoicer.create_invoice",
  map: { billTo: "$.customer.email", amount: "$.total" },
  retry: { attempts: 3, backoff: "exponential" },
};

/** Comments, blank lines, aligned values, quotes and the file's own order. */
const FILE = `# Bills the customer when an order is paid.
# Owner: billing

rule: invoice-on-order
call: invoicer.create_invoice   # the invoicer app
on:   shop.order.paid

map:
  # who pays, from the order
  billTo: $.customer.email
  amount: "$.total"     # quoted on purpose

retry:
  backoff: exponential
  attempts: 3
# end of rule
`;

function edit(text: string, after: object, format: "yaml" | "json" = "yaml") {
  return editRule(yaml, text, format, BEFORE, after as never);
}

function documentOf(text: string, extension = ".yaml"): unknown {
  const parsed = parseRule(yaml, text, extension);
  return parsed.kind === "parsed" ? parsed.document : parsed;
}

describe("editRule", () => {
  it("adds a map entry and changes one value, leaving every other byte", () => {
    const after = {
      ...BEFORE,
      map: { ...BEFORE.map, lines: "items.{ 'sku': sku }" },
      retry: { ...BEFORE.retry, attempts: 5 },
    };
    const out = edit(FILE, after);
    expect(out).toBe(
      FILE.replace(
        `  amount: "$.total"     # quoted on purpose\n`,
        `  amount: "$.total"     # quoted on purpose\n  lines: "items.{ 'sku': sku }"\n`,
      ).replace("  attempts: 3\n", "  attempts: 5\n"),
    );
    expect(documentOf(out)).toEqual(after);
  });

  it("drops an entry, and a map the draft no longer has", () => {
    const after = {
      rule: BEFORE.rule,
      on: BEFORE.on,
      call: BEFORE.call,
      map: { billTo: "$.customer.email" },
    };
    const out = edit(FILE, after);
    expect(out).toBe(
      FILE.replace(`  amount: "$.total"     # quoted on purpose\n`, "").replace(
        "retry:\n  backoff: exponential\n  attempts: 3\n",
        "",
      ),
    );
    expect(documentOf(out)).toEqual(after);
  });

  it("keeps CRLF line endings and a missing final newline", () => {
    const crlf = FILE.trimEnd().replaceAll("\n", "\r\n");
    const after = { ...BEFORE, retry: { ...BEFORE.retry, attempts: 5 } };
    const out = edit(crlf, after);
    expect(out).toBe(crlf.replace("  attempts: 3", "  attempts: 5"));
  });

  it("writes JSON in the file's key order and indent", () => {
    const text = `${JSON.stringify(
      {
        rule: BEFORE.rule,
        call: BEFORE.call,
        on: BEFORE.on,
        map: BEFORE.map,
        retry: BEFORE.retry,
      },
      null,
      2,
    )}\n`;
    const after = { ...BEFORE, map: { ...BEFORE.map, lines: "items" } };
    const out = edit(text, after, "json");
    expect(out).toBe(
      text.replace(
        `"amount": "$.total"\n`,
        `"amount": "$.total",\n    "lines": "items"\n`,
      ),
    );
    expect(documentOf(out, ".json")).toEqual(after);
  });

  it("falls back to the serialiser when the file's lines don't line up", () => {
    const flow = `{ rule: invoice-on-order, on: shop.order.paid, call: invoicer.create_invoice,\n  map: { billTo: $.customer.email, amount: $.total },\n  retry: { attempts: 3, backoff: exponential } }\n`;
    const after = { ...BEFORE, retry: { ...BEFORE.retry, attempts: 5 } };
    expect(documentOf(edit(flow, after))).toEqual(after);
  });
});

describe("editRule: a changed sequence", () => {
  // Rule 0.1 has no sequence, but a draft's definition is any object.
  const RULE = { rule: "r", on: "shop.order.paid", call: "crm.add_contact" };
  const TAGS = `rule: r
on: shop.order.paid
call: crm.add_contact
tags:
  - billing    # the team
  - "orders"   # quoted on purpose
  - eu
  - refunds # since June
`;
  const tags = (...t: JsonValue[]) => ({ ...RULE, tags: t });
  const editTags = (text: string, after: object) =>
    editRule(
      yaml,
      text,
      "yaml",
      tags("billing", "orders", "eu", "refunds"),
      after as never,
    );

  it("drops an item and changes one in place, keeping its comment and quotes", () => {
    const after = tags("billing", "invoices", "refunds");
    const out = editTags(TAGS, after);
    expect(out).toBe(
      TAGS.replace(
        `  - "orders"   # quoted on purpose\n  - eu\n`,
        `  - "invoices" # quoted on purpose\n`,
      ),
    );
    expect(documentOf(out)).toEqual(after);
  });

  it("inserts at the start and keeps every other item's line", () => {
    const after = tags("shop", "billing", "orders", "eu", "refunds");
    const out = editTags(TAGS, after);
    expect(out).toBe(TAGS.replace("tags:\n", "tags:\n  - shop\n"));
    expect(documentOf(out)).toEqual(after);
  });

  it("writes a quoted item changed to a number as a number", () => {
    const after = tags("billing", 7, "eu", "refunds");
    const out = editTags(TAGS, after);
    expect(documentOf(out)).toEqual(after);
    expect(out).toContain("  - 7 # quoted on purpose\n");
  });

  it("edits a changed map item in place, keeping every comment", () => {
    const text = `rule: r
on: shop.order.paid
call: crm.add_contact
steps:
  - name: a   # first
  - name: b   # second
    when: x   # the old rule
    to: crm
  - name: c   # last
`;
    const before = {
      ...RULE,
      steps: [
        { name: "a" },
        { name: "b", when: "x", to: "crm" },
        { name: "c" },
      ],
    };
    const after = {
      ...RULE,
      steps: [{ name: "a" }, { name: "b", when: "x" }, { name: "c" }, "d"],
    };
    const out = editRule(yaml, text, "yaml", before, after);
    expect(out).toBe(
      text.replace("    to: crm\n", "").replace("# last\n", "# last\n  - d\n"),
    );
    expect(documentOf(out)).toEqual(after);
  });

  it("falls back to the serialiser for a file indented with 4 spaces", () => {
    const four = TAGS.replaceAll("\n  - ", "\n    - ");
    const after = tags("billing", "invoices", "eu", "refunds", "us");
    const out = editTags(four, after);
    expect(documentOf(out)).toEqual(after);
  });
});

describe("newRuleText", () => {
  it("writes YAML 1.2 that reads back as the draft, and 2-space JSON", () => {
    const text = newRuleText(yaml, "yaml", BEFORE);
    expect(text).toBe(yaml.stringify(BEFORE, { version: "1.2", lineWidth: 0 }));
    expect(documentOf(text)).toEqual(BEFORE);
    expect(newRuleText(yaml, "json", BEFORE)).toBe(
      `${JSON.stringify(BEFORE, null, 2)}\n`,
    );
  });
});
