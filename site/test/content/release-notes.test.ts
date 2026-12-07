import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { releaseNotesCommand } from "../../src/releases/command.ts";

const DIR = join(import.meta.dirname, "releases");

describe("release-notes", () => {
  it("prints the body, breaking changes first (spec §6.3)", async () => {
    const result = await releaseNotesCommand(["0.2.0"], DIR);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`Rules are now applied from a folder.

## Breaking changes

- **cli:** \`koopla rules apply\` takes the folder, not a file (#52)
  Migrate: Pass \`rules/\` instead of each file.

## Added

- **hub:** Contract checks on every publish, with automatic rule pausing (#45)

## Changed

- **cli:** \`koopla rules apply\` takes the folder, not a file (breaking, #52)
`);
  });

  it("prints version, title and body with --json", async () => {
    const result = await releaseNotesCommand(["0.2.0", "--json"], DIR);
    const json = JSON.parse(result.stdout) as Record<string, string>;
    expect(json["version"]).toBe("0.2.0");
    expect(json["title"]).toBe("Rules from folders");
    expect(json["body"]).toContain("## Breaking changes");
  });

  it("exits 1 with one line for a missing file", async () => {
    expect(await releaseNotesCommand(["9.9.9"], DIR)).toEqual({
      code: 1,
      stdout: "",
      stderr: "site/src/content/releases/9.9.9.md: file: missing\n",
    });
  });

  it("exits 2 without a version", async () => {
    expect((await releaseNotesCommand([], DIR)).code).toBe(2);
  });
});
