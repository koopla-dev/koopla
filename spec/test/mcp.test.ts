// The runner must refuse mcp cases that break ADR-0025 §3.6, or a wrong
// fixture would pass conformance. Each test breaks one well-formed case.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mcpCaseErrors } from "../src/mcp.js";

type Json = Record<string, unknown>;

function fixture(name: string): Json {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/mcp/${name}`, import.meta.url), "utf8"),
  ) as Json;
}

// One relaxed pattern in an action and one in a schema; three skips.
const droppedPattern = fixture("dropped-pattern.json");
const nameCollision = fixture("name-collision.json");

function edited(c: Json, edit: (c: Json) => void): Json {
  const copy = structuredClone(c);
  edit(copy);
  return copy;
}

function entry(c: Json, member: string, i: number): Json {
  const value: unknown = (c[member] as unknown[])[i];
  if (typeof value !== "object" || value === null) {
    throw new Error(`no object at ${member}[${String(i)}]`);
  }
  return value as Json;
}

describe("mcpCaseErrors", () => {
  it("accepts the fixtures", () => {
    expect(mcpCaseErrors(droppedPattern)).toEqual([]);
    expect(mcpCaseErrors(nameCollision)).toEqual([]);
  });

  it.each<[string, Json, (c: Json) => void, RegExp]>([
    [
      "a tool member MCP hasn't",
      droppedPattern,
      (c) => {
        entry(c, "tools", 0)["input_schema"] = {};
      },
      /as MCP writes them/,
    ],
    [
      "a tool without an input schema",
      droppedPattern,
      (c) => {
        delete entry(c, "tools", 0)["inputSchema"];
      },
      /each with a name and an inputSchema/,
    ],
    [
      "an annotation MCP hasn't",
      droppedPattern,
      (c) => {
        entry(c, "tools", 0)["annotations"] = { readOnly: true };
      },
      /as MCP writes them/,
    ],
    [
      "an invalid action",
      droppedPattern,
      (c) => {
        const actions = c["actions"] as Json;
        actions["signUp"] = actions["sign_up"];
      },
      /not a valid manifest/,
    ],
    [
      "a skip of no tool",
      nameCollision,
      (c) => {
        entry(c, "skipped", 0)["tool"] = "nobody";
      },
      /"nobody" is not one of the case's tools/,
    ],
    [
      "an unknown code",
      nameCollision,
      (c) => {
        entry(c, "skipped", 0)["code"] = "renamed";
      },
      /unknown code "renamed"/,
    ],
    [
      "a message",
      nameCollision,
      (c) => {
        entry(c, "skipped", 0)["message"] = "collides";
      },
      /has exactly "tool" and "code"/,
    ],
    [
      "skips out of order",
      nameCollision,
      (c) => {
        (c["skipped"] as Json[]).reverse();
      },
      /skips are sorted/,
    ],
    [
      "a tool neither kept nor skipped",
      nameCollision,
      (c) => {
        (c["skipped"] as Json[]).pop();
      },
      /each tool is an action or a skip/,
    ],
    [
      "a relaxed pattern of a skipped tool",
      nameCollision,
      (c) => {
        c["relaxed"] = [
          { tool: "sendReceipt", at: "/actions/send_email/input/pattern" },
        ];
      },
      /not one of the case's kept tools/,
    ],
    [
      "a relaxed pattern that isn't one",
      droppedPattern,
      (c) => {
        entry(c, "relaxed", 0)["at"] =
          "/actions/sign_up/input/properties/email";
      },
      /must point at a pattern/,
    ],
    [
      "a relaxed pattern in no schema",
      droppedPattern,
      (c) => {
        entry(c, "relaxed", 1)["at"] = "/schemas/sign_up_Name/pattern";
      },
      /is in no schema/,
    ],
    [
      "relaxed patterns out of order",
      droppedPattern,
      (c) => {
        (c["relaxed"] as Json[]).reverse();
      },
      /relaxed patterns are sorted/,
    ],
  ])("refuses %s", (_name, c, edit, want) => {
    expect(mcpCaseErrors(edited(c, edit)).join("\n")).toMatch(want);
  });
});
