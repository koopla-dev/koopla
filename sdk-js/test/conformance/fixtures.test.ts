// Conformance against spec/fixtures (ADR-0001 §9). In P0 this only checks that
// every fixture parses as JSON; BORG-391 replaces it with real behaviour.
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fixturesDir = join(
  dirname(require.resolve("@koopla/spec/package.json")),
  "fixtures",
);

const entries = await readdir(fixturesDir, {
  recursive: true,
  withFileTypes: true,
});
const fixtures = entries
  .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
  .map((entry) => join(entry.parentPath, entry.name))
  .sort();

describe("spec fixtures", () => {
  // Zero fixtures pass in P0. BORG-391 turns an empty directory into a failure.
  it("reports how many fixtures it found", () => {
    console.info(
      `conformance: ${String(fixtures.length)} fixture(s) in ${fixturesDir}`,
    );
  });

  it.each(fixtures.map((path) => [relative(fixturesDir, path), path]))(
    "%s parses as JSON",
    async (_name, path) => {
      const raw = await readFile(path, "utf8");
      expect(() => JSON.parse(raw) as unknown).not.toThrow();
    },
  );
});
