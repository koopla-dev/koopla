// rules/diff: what changed between two rules (ADR-0017 §5, §10).
import { describe, expect, it } from "vitest";
import { diffRules } from "../../src/rules/index.js";

const BASE = {
  rule: "notes-to-crm",
  on: "notes.note.created",
  call: "crm.add_notes",
  map: { text: "$.body", author: "$.author.email" },
  retry: { attempts: 3 },
};

describe("diffRules", () => {
  it("finds nothing between equal rules", () => {
    expect(diffRules(BASE, structuredClone(BASE))).toEqual([]);
  });

  it("finds each kind of change, ordered on, call, map, retry, then the rest", () => {
    const after = {
      $schema: "https://koopla.dev/spec/0.1/rule.schema.json",
      retry: { attempts: 5, backoff: "exponential" },
      map: { text: "$.text", lines: "$.items[].sku" },
      call: "crm.add_note",
      on: "notes.note.saved",
      rule: "notes-to-crm",
    };
    expect(diffRules(BASE, after)).toEqual([
      { at: "/on", before: "notes.note.created", after: "notes.note.saved" },
      { at: "/call", before: "crm.add_notes", after: "crm.add_note" },
      { at: "/map/author", before: "$.author.email" },
      { at: "/map/lines", after: "$.items[].sku" },
      { at: "/map/text", before: "$.body", after: "$.text" },
      { at: "/retry/attempts", before: 3, after: 5 },
      { at: "/retry/backoff", after: "exponential" },
      { at: "/$schema", after: "https://koopla.dev/spec/0.1/rule.schema.json" },
    ]);
  });

  it("diffs a whole map or retry added, field by field", () => {
    const bare = Object.fromEntries(
      Object.entries(BASE).filter(([key]) => key !== "map" && key !== "retry"),
    );
    expect(diffRules(bare, BASE)).toEqual([
      { at: "/map/author", after: "$.author.email" },
      { at: "/map/text", after: "$.body" },
      { at: "/retry/attempts", after: 3 },
    ]);
  });

  it("escapes / and ~ in keys", () => {
    expect(
      diffRules({ map: { "a/b": "$.x" } }, { map: { "a/b": "$.y" } }),
    ).toEqual([{ at: "/map/a~1b", before: "$.x", after: "$.y" }]);
  });
});
