// Runs the CLI against the shared fixtures in spec/fixtures (ADR-0004 §5).
// Manifests go through koopla init's read path and rules through rules
// apply's: each rule fixture is written to a folder as a file and read back
// by rules/read.ts (ADR-0017 §1).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conformanceCases } from "@koopla/spec/conformance";
import type { Problem } from "@koopla/spec/validate";
import { afterAll, describe, it } from "vitest";
import { checkDocument } from "../../src/manifest/index.js";
import { readRules } from "../../src/rules/index.js";

const folders: string[] = [];

/** The rule as rules apply reads it: a JSON file in a rules folder. */
async function readRule(doc: unknown): Promise<readonly Problem[]> {
  const dir = mkdtempSync(join(tmpdir(), "koopla-rule-"));
  folders.push(dir);
  writeFileSync(join(dir, "rule.json"), JSON.stringify(doc));
  const read = await readRules({ path: dir, shown: "rules/", root: dir });
  if (read.kind === "unreadable")
    throw new Error(`rule.json can't be read: ${JSON.stringify(read.files)}`);
  if (read.kind === "read") return [];
  // The file and position are the CLI's; the problem itself is unchanged.
  return read.problems.map(({ code, at, message }) => ({ code, at, message }));
}

afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

describe("the CLI", () => {
  it.each(
    conformanceCases({
      manifest: checkDocument,
      // Compat cases check their form only: the CLI never compares
      // manifests, koopla test asks the hub (ADR-0020 §1).
      rule: readRule,
    }),
  )("$name", ({ check }) => check());
});
