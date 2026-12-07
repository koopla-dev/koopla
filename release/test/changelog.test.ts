import { describe, expect, it } from "vitest";
import { parseSection } from "../src/changelog.ts";

const body = (section: string): string =>
  `BORG-1: a change.\n\n## Why\n\nBecause.\n\n## Changelog\n\n${section}\n\n## Tests\n\nmake check\n`;

const yaml = (items: string): string => body(`\`\`\`yaml\n${items}\n\`\`\``);

describe("parseSection", () => {
  it("reads valid items", () => {
    expect(
      parseSection(
        yaml(`- kind: added
  area: cli
  text: "\`koopla test\` says when koopla.json is behind the code"
- kind: changed
  area: hub
  text: Rules keep their revisions
  breaking: true
  migrate: Run \`koopla rules apply\` once after upgrading.`),
      ),
    ).toEqual({
      status: "changes",
      changes: [
        {
          kind: "added",
          area: "cli",
          text: "`koopla test` says when koopla.json is behind the code",
        },
        {
          kind: "changed",
          area: "hub",
          text: "Rules keep their revisions",
          breaking: true,
          migrate: "Run `koopla rules apply` once after upgrading.",
        },
      ],
    });
  });

  it("reads none", () => {
    expect(parseSection(body("none"))).toEqual({ status: "none" });
  });

  it("reads a section at the end of the body", () => {
    expect(parseSection("Text.\n\n## Changelog\n\nnone\n")).toEqual({
      status: "none",
    });
  });

  it("drops breaking: false", () => {
    expect(
      parseSection(
        yaml(
          "- kind: fixed\n  area: sdk\n  text: Retries stop\n  breaking: false",
        ),
      ),
    ).toEqual({
      status: "changes",
      changes: [{ kind: "fixed", area: "sdk", text: "Retries stop" }],
    });
  });

  it("reports a body with no section", () => {
    expect(
      parseSection("BORG-1: a change.\n\n## Tests\n\nmake check\n"),
    ).toEqual({ status: "missing" });
  });

  it.each([
    [
      "broken yaml",
      yaml("- kind: added\n  area: [cli"),
      /^the yaml doesn't parse/u,
    ],
    [
      "neither none nor yaml",
      body("Nothing users see."),
      /neither `none` nor a ```yaml list/u,
    ],
    ["a mapping, not a list", yaml("kind: added"), /isn't a list of changes/u],
    ["an empty list", yaml("[]"), /isn't a list of changes/u],
    [
      "an unknown kind",
      yaml("- kind: improved\n  area: cli\n  text: Faster"),
      /^item 1: `kind` is "improved", not one of added, changed/u,
    ],
    [
      "an unknown area",
      yaml("- kind: added\n  area: dashboard\n  text: A page"),
      /^item 1: `area` is "dashboard", not one of hub, cli, sdk, spec/u,
    ],
    [
      "a missing area",
      yaml("- kind: added\n  text: A page"),
      /`area` is missing/u,
    ],
    [
      "breaking without migrate",
      yaml(
        "- kind: removed\n  area: spec\n  text: No more v0\n  breaking: true",
      ),
      /^item 1: `breaking` needs `migrate`/u,
    ],
    [
      "migrate without breaking",
      yaml("- kind: fixed\n  area: sdk\n  text: A\n  migrate: B"),
      /`migrate` needs `breaking: true`/u,
    ],
    [
      "a pr field",
      yaml("- kind: fixed\n  area: sdk\n  text: A\n  pr: 3"),
      /has `pr`, which the drafter adds/u,
    ],
    [
      "an unknown field",
      yaml("- kind: fixed\n  area: sdk\n  text: A\n  note: B"),
      /unknown field `note`/u,
    ],
    [
      "empty text",
      yaml('- kind: fixed\n  area: sdk\n  text: ""'),
      /`text` must be one line/u,
    ],
    [
      "text over two lines",
      yaml("- kind: fixed\n  area: sdk\n  text: |\n    A\n    B"),
      /`text` must be one line/u,
    ],
    [
      "the second item broken",
      yaml(
        "- kind: fixed\n  area: sdk\n  text: A\n- kind: fixed\n  area: ui\n  text: B",
      ),
      /^item 2:/u,
    ],
  ])("refuses %s", (_name, input, reason) => {
    const section = parseSection(input);
    expect(section.status).toBe("invalid");
    expect(section.status === "invalid" ? section.reason : "").toMatch(reason);
  });
});
