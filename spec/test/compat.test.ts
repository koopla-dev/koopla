// The runner must refuse compat cases that break ADR-0020 §6, or a wrong
// fixture would pass conformance. Each test breaks one well-formed case.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compatCaseErrors, type Verdict } from "../src/compat.js";

type Json = Record<string, unknown>;

// A breaking case with three findings, one of them used.
const sharedSchema = JSON.parse(
  readFileSync(
    new URL(
      "../fixtures/compat/breaking/change-type-in-shared-schema.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as Json;

function edited(edit: (c: Json) => void): Json {
  const c = structuredClone(sharedSchema);
  edit(c);
  return c;
}

function item(list: unknown, i: number): Json {
  const value: unknown = (list as unknown[])[i];
  if (typeof value !== "object" || value === null) {
    throw new Error(`no object at ${String(i)}`);
  }
  return value as Json;
}

const rules = (c: Json): Json[] => c["rules"] as Json[];
const findings = (c: Json): Json[] => c["findings"] as Json[];
const finding = (c: Json, i: number): Json => item(c["findings"], i);
const use = (c: Json, i: number): Json => item(finding(c, i)["rules"], 0);

describe("compatCaseErrors", () => {
  it("accepts the fixture", () => {
    expect(compatCaseErrors("breaking", sharedSchema)).toEqual([]);
  });

  it.each<[string, Verdict, (c: Json) => void, RegExp]>([
    ["the wrong folder", "safe", () => undefined, /in safe\//],
    [
      "an invalid rule",
      "breaking",
      (c) => {
        item(rules(c), 0)["rule"] = "Not-An-Id";
      },
      /rule 0 is invalid/,
    ],
    [
      "a rule of other apps",
      "breaking",
      (c) => {
        item(rules(c), 0)["call"] = "mailer.send";
      },
      /at neither on nor call/,
    ],
    [
      "rules out of order",
      "breaking",
      (c) => {
        rules(c).reverse();
      },
      /rules are sorted by id/,
    ],
    [
      "an unknown code",
      "breaking",
      (c) => {
        finding(c, 0)["code"] = "renamed";
      },
      /unknown code "renamed"/,
    ],
    [
      "an unknown effect",
      "breaking",
      (c) => {
        finding(c, 1)["effect"] = "harmless";
      },
      /effect "harmless"/,
    ],
    [
      "a reason",
      "breaking",
      (c) => {
        finding(c, 0)["reason"] = "number → string";
      },
      /unknown field "reason"/,
    ],
    [
      "an at that names nothing",
      "breaking",
      (c) => {
        finding(c, 2)["at"] = "/events/invoice.sent/payload";
      },
      /names nothing in before or after/,
    ],
    [
      "an at at a schema",
      "breaking",
      (c) => {
        finding(c, 2)["at"] = "/schemas/Invoice";
      },
      /must point at an input, output or payload/,
    ],
    [
      "a whole action with a path",
      "breaking",
      (c) => {
        Object.assign(finding(c, 0), {
          code: "action_removed",
          at: "/actions/create_invoice",
        });
      },
      /empty for a whole action or event/,
    ],
    [
      "an event code at an action",
      "breaking",
      (c) => {
        Object.assign(finding(c, 0), {
          code: "event_removed",
          at: "/actions/create_invoice",
          path: [],
        });
      },
      /must point at what event_removed names/,
    ],
    [
      "findings out of order",
      "breaking",
      (c) => {
        findings(c).reverse();
      },
      /findings are sorted/,
    ],
    [
      "a use of no rule of the case",
      "breaking",
      (c) => {
        use(c, 2)["rule"] = "nobody";
      },
      /rule "nobody" is not one of the case's rules/,
    ],
    [
      "a field the map hasn't",
      "breaking",
      (c) => {
        use(c, 2)["fields"] = ["amount"];
      },
      /has no map entry "amount"/,
    ],
    [
      "no rules array",
      "breaking",
      (c) => {
        delete finding(c, 0)["rules"];
      },
      /"rules" is an array/,
    ],
    [
      "no major bump",
      "breaking",
      (c) => {
        (c["after"] as Json)["version"] = "1.3.0";
      },
      /bumps the major version/,
    ],
    [
      "an invalid manifest",
      "breaking",
      (c) => {
        delete (c["after"] as Json)["transport"];
      },
      /"after" is not a valid manifest/,
    ],
  ])("refuses %s", (_, label, edit, want) => {
    expect(compatCaseErrors(label, edited(edit)).join("\n")).toMatch(want);
  });
});
