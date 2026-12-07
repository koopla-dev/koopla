// The runner must fail subjects that get fixtures wrong, or a broken
// implementation would pass conformance.
import { describe, expect, it } from "vitest";
import {
  callSig,
  checker,
  ConformanceError,
  conformanceCases,
  type ConformanceCase,
  type Subject,
} from "../src/conformance.js";
import { Code } from "../src/problems.js";
import type { Problem } from "../src/validate.js";

async function outcomes(
  cases: readonly ConformanceCase[],
): Promise<Map<string, string | undefined>> {
  const results = new Map<string, string | undefined>();
  for (const { name, check } of cases) {
    try {
      await check();
      results.set(name, undefined);
    } catch (err) {
      expect(err).toBeInstanceOf(ConformanceError);
      results.set(name, String(err));
    }
  }
  return results;
}

const isInvalid = (name: string): boolean => name.includes("/invalid/");

describe("conformanceCases", () => {
  it("throws for a subject that handles nothing", () => {
    expect(() => conformanceCases({})).toThrow(ConformanceError);
  });

  it("names each case after its fixture's path and runs only the subject's kinds", () => {
    const names = conformanceCases({ manifest: checker.manifest }).map(
      (c) => c.name,
    );

    expect(names).toContain("manifests/valid/invoicer.json");
    expect(names).toContain("compat/safe/add-action.json");
    expect(names).toContain("mcp/docs-search.json");
    expect(names.some((n) => n.startsWith("calls/"))).toBe(false);
    expect(names.some((n) => n.startsWith("payloads/"))).toBe(false);
  });

  it("fails every invalid case for a subject that accepts everything", async () => {
    const none = (): readonly Problem[] => [];
    const results = await outcomes(
      conformanceCases({ manifest: none, call: none, payload: none }),
    );

    for (const [name, failure] of results) {
      if (isInvalid(name)) {
        expect(failure, name).toMatch(/accepts an invalid fixture/);
      } else {
        expect(failure, name).toBeUndefined();
      }
    }
  });

  it("fails event and rule checks that accept everything, and only checks that mapping cases are well formed", async () => {
    const none = (): readonly Problem[] => [];
    const results = await outcomes(
      conformanceCases({ event: none, rule: none }),
    );

    expect(results.has("mappings/invalid/source-not-found.json")).toBe(true);
    for (const [name, failure] of results) {
      if (isInvalid(name) && !name.startsWith("mappings/")) {
        expect(failure, name).toMatch(/accepts an invalid fixture/);
      } else {
        expect(failure, name).toBeUndefined();
      }
    }
  });

  it("fails a mapping case whose rule the subject refuses", async () => {
    const results = await outcomes(
      conformanceCases({
        rule: () => [{ code: "schema", at: "", message: "refused" }],
      }),
    );

    for (const [name, failure] of results) {
      if (name.startsWith("mappings/")) {
        expect(failure, name).toMatch(/the case's rule is invalid/);
      }
    }
  });

  it("fails a subject that reports the right code in the wrong place", async () => {
    const elsewhere = (problems: readonly Problem[]): readonly Problem[] =>
      problems.map((p) => ({ ...p, at: `${p.at}/elsewhere` }));
    const subject: Subject = {
      manifest: (doc) => elsewhere(checker.manifest(doc)),
      call: (doc) => elsewhere(checker.call(doc)),
    };

    for (const [name, failure] of await outcomes(conformanceCases(subject))) {
      if (isInvalid(name)) {
        expect(failure, name).toMatch(/no problem is/);
      }
    }
  });

  it("fails a compat case whose manifests the subject refuses", async () => {
    const refuse = (): readonly Problem[] => [
      { code: Code.Schema, at: "", message: "refused" },
    ];
    const results = await outcomes(conformanceCases({ manifest: refuse }));

    for (const [name, failure] of results) {
      if (name.startsWith("compat/")) {
        expect(failure, name).toMatch(/the subject refuses "before"/);
      }
    }
  });

  it("fails a verify that accepts every signature", async () => {
    const results = await outcomes(
      conformanceCases({ verify: () => ({ ok: true }) }),
    );

    expect(results.size).toBeGreaterThan(0);
    for (const [name, failure] of results) {
      expect(name).toMatch(/^signatures\//);
      if (isInvalid(name)) {
        expect(failure, name).toMatch(/accepts an invalid fixture/);
      } else {
        expect(failure, name).toBeUndefined();
      }
    }
  });

  it("fails a verify that refuses with the wrong code", async () => {
    const results = await outcomes(
      conformanceCases({
        verify: async (request) => {
          const result = await callSig.verify(request);
          return result.ok ? result : { ...result, code: "missing_header" };
        },
      }),
    );

    for (const [name, failure] of results) {
      // Only the cases named *-missing and *-empty want missing_header.
      if (isInvalid(name) && !/-(missing|empty)\.json$/.test(name)) {
        expect(failure, name).toMatch(/refuses with missing_header, want/);
      } else {
        expect(failure, name).toBeUndefined();
      }
    }
  });

  it("fails a sign that signs something else", async () => {
    const results = await outcomes(
      conformanceCases({
        sign: (input) => callSig.sign({ ...input, endpoint: "shop" }),
      }),
    );

    expect(results.size).toBeGreaterThan(0);
    for (const [name, failure] of results) {
      expect(failure, name).toMatch(/not one of the fixture's signatures/);
    }
  });
});
