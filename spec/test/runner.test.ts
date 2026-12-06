// The runner must fail subjects that get fixtures wrong, or a broken
// implementation would pass conformance.
import { describe, expect, it } from "vitest";
import {
  checker,
  ConformanceError,
  conformanceCases,
  type ConformanceCase,
  type Subject,
} from "../src/conformance.js";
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

  it("fails a compare that gets the verdict wrong", async () => {
    const results = await outcomes(conformanceCases({ compare: () => "safe" }));

    for (const [name, failure] of results) {
      if (name.startsWith("compat/breaking/")) {
        expect(failure, name).toMatch(
          /compare returns "safe", want "breaking"/,
        );
      } else {
        expect(failure, name).toBeUndefined();
      }
    }
  });
});
