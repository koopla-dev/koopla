import { describe, expect, it } from "vitest";
import { renderChangesMarkdown } from "../../src/markdown/changes.ts";

describe("a release's changes as Markdown", () => {
  it("lists breaking changes first, in the words of spec §6.3", () => {
    expect(
      renderChangesMarkdown({
        changes: [
          {
            kind: "added",
            area: "hub",
            text: "Contract checks on every publish, with automatic rule pausing",
            pr: 45,
            breaking: false,
          },
          {
            kind: "changed",
            area: "cli",
            text: "`koopla rules apply` takes the folder, not a file",
            pr: 52,
            breaking: true,
            migrate: "Pass `rules/` instead of each file.",
          },
        ],
      }),
    ).toBe(`## Breaking changes

- **cli:** \`koopla rules apply\` takes the folder, not a file (#52)
  Migrate: Pass \`rules/\` instead of each file.

## Added

- **hub:** Contract checks on every publish, with automatic rule pausing (#45)

## Changed

- **cli:** \`koopla rules apply\` takes the folder, not a file (breaking, #52)
`);
  });

  it("leaves out an absent PR", () => {
    expect(
      renderChangesMarkdown({
        changes: [
          { kind: "fixed", area: "sdk", text: "Retries", breaking: false },
          {
            kind: "removed",
            area: "spec",
            text: "Old field",
            breaking: true,
            migrate: "Drop it.",
          },
        ],
      }),
    ).toBe(`## Breaking changes

- **spec:** Old field
  Migrate: Drop it.

## Removed

- **spec:** Old field (breaking)

## Fixed

- **sdk:** Retries
`);
  });
});
