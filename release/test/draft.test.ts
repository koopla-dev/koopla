import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { draft, type MergedPR } from "../src/draft.ts";
import { lastStable, prNumbers } from "../src/history.ts";

const pr = (number: number, section: string | undefined): MergedPR => ({
  number,
  title: `BORG-${String(number)}: change ${String(number)}`,
  body:
    section === undefined
      ? "No section."
      : `Text.\n\n## Changelog\n\n${section}\n`,
});

const prs = [
  pr(
    40,
    "```yaml\n- kind: added\n  area: hub\n  text: Contract checks on every publish\n```",
  ),
  pr(41, "none"),
  pr(42, undefined),
  pr(
    43,
    '```yaml\n- kind: changed\n  area: cli\n  text: "`koopla rules apply` takes the folder"\n  breaking: true\n  migrate: Pass `rules/`.\n```',
  ),
  pr(44, "```yaml\n- kind: added\n  area: ui\n  text: A page\n```"),
];

/** The front matter and the body of a release file. */
function split(text: string): { front: Record<string, unknown>; body: string } {
  const match = /^---\n([\s\S]*?)---\n([\s\S]*)$/u.exec(text);
  if (match === null) throw new Error(`no front matter in:\n${text}`);
  const [doc] = parseAllDocuments(match[1] ?? "");
  return {
    front: doc?.toJS() as Record<string, unknown>,
    body: match[2] ?? "",
  };
}

describe("draft", () => {
  const result = draft({ version: "0.1.0", date: "2026-12-07", prs });

  it("collects every change in merge order and adds its pr", () => {
    expect(split(result.text).front).toEqual({
      version: "0.1.0",
      date: "2026-12-07",
      title: "",
      changes: [
        {
          kind: "added",
          area: "hub",
          text: "Contract checks on every publish",
          pr: 40,
        },
        {
          kind: "changed",
          area: "cli",
          text: "`koopla rules apply` takes the folder",
          breaking: true,
          migrate: "Pass `rules/`.",
          pr: 43,
        },
      ],
    });
  });

  it("leaves the title and the summary empty, so ADR-0028's schema refuses it unedited", () => {
    const { front, body } = split(result.text);
    expect(front["title"]).toBe("");
    expect(body).toBe("");
  });

  it("lists every PR it left out in a comment, with the reason", () => {
    expect(result.skipped.map(({ pr: { number } }) => number)).toEqual([
      42, 44,
    ]);
    expect(result.none.map(({ number }) => number)).toEqual([41]);
    expect(result.text).toContain(
      "# - #42 BORG-42: change 42: no ## Changelog section\n",
    );
    expect(result.text).toMatch(
      /# - #44 BORG-44: change 44: item 1: `area` is "ui"/u,
    );
  });

  it("fills in the title and the summary when given", () => {
    const filled = draft({
      version: "0.0.0",
      date: "2026-12-07",
      prs: prs.slice(0, 1),
      title: "Dry run",
      summary: "Dry run",
    });
    expect(split(filled.text)).toEqual({
      front: {
        version: "0.0.0",
        date: "2026-12-07",
        title: "Dry run",
        changes: [
          {
            kind: "added",
            area: "hub",
            text: "Contract checks on every publish",
            pr: 40,
          },
        ],
      },
      body: "\nDry run\n",
    });
    expect(filled.text).not.toContain("Left out");
  });

  it("writes an empty changes list when no PR has one", () => {
    expect(
      split(draft({ version: "0.1.0", date: "2026-12-07", prs: [] }).text)
        .front["changes"],
    ).toEqual([]);
  });
});

describe("lastStable", () => {
  it("picks the highest stable tag and ignores prereleases and other tags", () => {
    expect(
      lastStable(["v0.1.0", "v0.10.0", "v0.9.3", "v1.0.0-rc.1", "test", ""]),
    ).toBe("v0.10.0");
  });

  it("finds none when there are no tags", () => {
    expect(lastStable([""])).toBeUndefined();
  });
});

describe("prNumbers", () => {
  it("reads the (#N) suffix of squash commits", () => {
    expect(
      prNumbers([
        "BORG-414: ADR-0025 MCP servers as apps (#51)",
        "Merge pull request #3 from fork/branch",
        "BORG-484: koopla rules pull (#56)",
        "",
      ]),
    ).toEqual([51, 56]);
  });
});
