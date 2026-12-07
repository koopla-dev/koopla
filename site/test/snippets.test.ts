// The documents the page shows pass the spec's checker, and are cuts of
// the examples' own files (ADR-0027 §7).
import { checkManifest, checkRule } from "@koopla/spec/validate";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const here = import.meta.dirname;
const read = (path: string): string => readFileSync(join(here, path), "utf8");

const manifest: unknown = JSON.parse(
  read("../src/snippets/invoicer.koopla.json"),
);
const example: unknown = JSON.parse(
  read("../../examples/invoicer/koopla.json"),
);
const rule: unknown = parse(read("../src/snippets/invoice-on-order.yaml"));
const exampleRule: unknown = parse(
  read("../../examples/rules/invoice-on-order.yaml"),
);

/** Every key and value in cut is also in full: cut only leaves things out. */
function isCut(cut: unknown, full: unknown): boolean {
  if (Array.isArray(cut)) {
    return (
      Array.isArray(full) &&
      cut.length === full.length &&
      cut.every((v, i) => isCut(v, full[i]))
    );
  }
  if (typeof cut === "object" && cut !== null) {
    if (typeof full !== "object" || full === null || Array.isArray(full)) {
      return false;
    }
    const whole = full as Record<string, unknown>;
    return Object.entries(cut).every(
      ([key, value]) => key in whole && isCut(value, whole[key]),
    );
  }
  return cut === full;
}

describe("the manifest tab", () => {
  it("passes checkManifest", () => {
    const result = checkManifest(manifest);
    expect(result.ok ? [] : result.problems).toEqual([]);
  });

  it("is a cut of examples/invoicer/koopla.json", () => {
    expect(isCut(manifest, example)).toBe(true);
  });
});

describe("the rule tab", () => {
  it("passes checkRule", () => {
    expect(checkRule(rule)).toEqual([]);
  });

  it("is examples/rules/invoice-on-order.yaml", () => {
    expect(rule).toEqual(exampleRule);
  });
});
