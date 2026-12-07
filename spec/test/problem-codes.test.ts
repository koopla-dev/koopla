// problem-codes.json lists every problem code a hub or an app's SDK sends over
// HTTP, with its status by sender and a summary (ADR-0028 §6). The site makes
// one error page per code from it, and the hub's and SDK's tests check their
// codes against it, so its form is checked here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import problemCodes from "../problem-codes.json" with { type: "json" };

const senders = ["hub", "app"];
const raw = readFileSync(
  new URL("../problem-codes.json", import.meta.url),
  "utf8",
);
const entries = Object.entries(problemCodes.codes);

describe("problem-codes.json", () => {
  it("has only codes at the top", () => {
    expect(Object.keys(problemCodes)).toEqual(["codes"]);
    expect(entries.length).toBeGreaterThan(0);
  });

  it("lists the codes in alphabetical order", () => {
    const codes = entries.map(([code]) => code);
    expect(codes).toEqual([...codes].sort());
  });

  it("parses with no duplicate code", () => {
    const keys = [...raw.matchAll(/^ {4}"([^"]+)": \{$/gmu)].map((m) => m[1]);
    expect(keys).toEqual(entries.map(([code]) => code));
  });

  it.each(entries)("%s is well formed", (code, entry) => {
    expect(code).toMatch(/^[a-z]+(?:_[a-z]+)*$/u);
    expect(Object.keys(entry).sort()).toEqual(["status", "summary"]);

    const status: Readonly<Record<string, unknown>> = entry.status;
    const sentBy = Object.keys(status);
    expect(sentBy.length).toBeGreaterThan(0);
    expect(sentBy.every((sender) => senders.includes(sender))).toBe(true);
    for (const value of Object.values(status)) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(400);
      expect(value).toBeLessThan(600);
    }

    expect(entry.summary).toMatch(/^[A-Z].*\.$/u);
    expect(entry.summary).not.toContain("\n");
  });
});
