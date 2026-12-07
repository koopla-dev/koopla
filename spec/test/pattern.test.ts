// README §5 check 3. spec/testdata/patterns.json is read by
// validate/pattern_internal_test.go too, so the two checkers accept the same
// patterns and refuse the rest with the same message.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { notPortable } from "../src/pattern.js";

interface Table {
  readonly cases: readonly {
    readonly pattern: string;
    readonly message?: string;
  }[];
}

const table = JSON.parse(
  readFileSync(new URL("../testdata/patterns.json", import.meta.url), "utf8"),
) as Table;

describe("portable patterns", () => {
  it.each(table.cases.filter((c) => c.message === undefined))(
    "accepts $pattern, which RegExp compiles with the u flag",
    ({ pattern }) => {
      expect(notPortable(pattern)).toBeUndefined();
      expect(() => new RegExp(pattern, "u")).not.toThrow();
    },
  );

  it.each(table.cases.filter((c) => c.message !== undefined))(
    "refuses $pattern",
    ({ pattern, message }) => {
      expect(notPortable(pattern)).toBe(message);
    },
  );
});
