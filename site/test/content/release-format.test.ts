import { describe, expect, it } from "vitest";
import {
  ReleaseFormatError,
  groupChanges,
  longDate,
  orderReleases,
  parseRelease,
  releaseId,
  type Release,
} from "../../src/releases/format.ts";
import { parseNext, shortVersion } from "../../src/releases/next.ts";

const file = (front: string, body = "The first release.") =>
  `---\n${front}\n---\n\n${body}\n`;
const minimal = `version: 0.1.0
date: 2026-12-20
title: First public preview
changes:
  - kind: added
    area: hub
    text: Contract checks on every publish`;

function fails(name: string, source: string): string {
  try {
    parseRelease(name, source);
  } catch (error) {
    expect(error).toBeInstanceOf(ReleaseFormatError);
    return (error as Error).message;
  }
  throw new Error("expected a ReleaseFormatError");
}

describe("parseRelease", () => {
  it("reads a release", () => {
    const release = parseRelease("0.1.0.md", file(minimal));
    expect(release).toMatchObject({
      version: "0.1.0",
      date: "2026-12-20",
      title: "First public preview",
      body: "The first release.",
    });
    expect(release.changes[0]).toMatchObject({ breaking: false });
  });

  it("names the file and the field", () => {
    expect(
      fails("0.1.0.md", file(minimal.replace("area: hub", "area: web"))),
    ).toMatch(/^0\.1\.0\.md: changes\.0\.area: /u);
    expect(
      fails("0.1.0.md", file(minimal.replace("kind: added", "kind: new"))),
    ).toMatch(/^0\.1\.0\.md: changes\.0\.kind: /u);
  });

  it("needs migrate on a breaking change, and only there", () => {
    const breaking = `${minimal}\n    breaking: true`;
    expect(fails("0.1.0.md", file(breaking))).toBe(
      "0.1.0.md: changes.0.migrate: a breaking change needs a migrate line",
    );
    expect(
      fails("0.1.0.md", file(`${minimal}\n    migrate: Do this.`)),
    ).toMatch(/only a breaking change/u);
  });

  it("refuses a version that differs from the file name", () => {
    expect(fails("0.2.0.md", file(minimal))).toBe(
      "0.2.0.md: version: 0.1.0 differs from the file name",
    );
  });

  it("refuses an empty title or summary, as the drafter leaves them", () => {
    expect(
      fails("0.1.0.md", file(minimal.replace("First public preview", '""'))),
    ).toMatch(/^0\.1\.0\.md: title: /u);
    expect(fails("0.1.0.md", file(minimal, ""))).toBe(
      "0.1.0.md: body: the summary is empty",
    );
  });

  it("refuses unknown fields and a missing front matter", () => {
    expect(fails("0.1.0.md", file(`${minimal}\nauthor: me`))).toMatch(
      /front matter|author/u,
    );
    expect(fails("0.1.0.md", "No front matter")).toBe(
      "0.1.0.md: front matter: missing",
    );
  });
});

const release = (version: string, date: string, breaking = false): Release => ({
  version,
  date,
  title: version,
  body: "Summary.",
  changes: [
    breaking
      ? { kind: "changed", area: "cli", text: "x", breaking, migrate: "y" }
      : { kind: "added", area: "hub", text: "x", breaking },
  ],
});

describe("orderReleases", () => {
  it("lists newest first", () => {
    const ordered = orderReleases([
      release("0.1.0", "2026-12-20"),
      release("0.10.0", "2027-03-01"),
      release("0.2.0", "2027-01-07"),
    ]);
    expect(ordered.map((r) => r.version)).toEqual(["0.10.0", "0.2.0", "0.1.0"]);
  });

  it("refuses a newer version with an earlier date", () => {
    expect(() =>
      orderReleases([
        release("0.1.0", "2026-12-20"),
        release("0.2.0", "2026-12-01"),
      ]),
    ).toThrow("0.2.0.md: date: 2026-12-01 isn't later than 0.1.0's 2026-12-20");
  });

  it("needs a new minor for a breaking change before 1.0, a major after", () => {
    expect(() =>
      orderReleases([
        release("0.1.0", "2026-12-20"),
        release("0.1.1", "2027-01-07", true),
      ]),
    ).toThrow(/needs a new minor version after 0\.1\.0/u);
    expect(() =>
      orderReleases([
        release("1.0.0", "2026-12-20"),
        release("1.1.0", "2027-01-07", true),
      ]),
    ).toThrow(/needs a new major version after 1\.0\.0/u);
    expect(
      orderReleases([
        release("0.1.0", "2026-12-20"),
        release("0.2.0", "2027-01-07", true),
      ]),
    ).toHaveLength(2);
  });

  it("refuses a version twice", () => {
    expect(() =>
      orderReleases([
        release("0.1.0", "2026-12-20"),
        release("0.1.0", "2026-12-21"),
      ]),
    ).toThrow(/appears twice/u);
  });
});

describe("helpers", () => {
  it("groups breaking changes first, then kinds in order", () => {
    const grouped = groupChanges({
      changes: [
        { kind: "fixed", area: "sdk", text: "a", breaking: false },
        {
          kind: "changed",
          area: "cli",
          text: "b",
          breaking: true,
          migrate: "m",
        },
        { kind: "added", area: "hub", text: "c", breaking: false },
      ],
    });
    expect(grouped.breaking.map((c) => c.text)).toEqual(["b"]);
    expect(grouped.groups.map((g) => g.kind)).toEqual([
      "added",
      "changed",
      "fixed",
    ]);
  });

  it("writes ids and dates as the boards do", () => {
    expect(releaseId("0.2.0")).toBe("v0-2-0");
    expect(longDate("2027-01-07")).toBe("7 January 2027");
    expect(shortVersion("0.2.0")).toBe("v0.2");
  });
});

describe("parseNext", () => {
  const next = `version: 0.2.0
title: Desktop apps
summary: The WebSocket transport.
items:
  - label: Local daemon
    progress: 70`;

  it("reads the card", () => {
    expect(parseNext("next.yaml", next).items).toEqual([
      { label: "Local daemon", progress: 70 },
    ]);
  });

  it("refuses more than 5 items or progress over 100", () => {
    const six = `${next}${"\n  - label: x\n    progress: 1".repeat(5)}`;
    expect(() => parseNext("next.yaml", six)).toThrow(/^next\.yaml: items: /u);
    expect(() => parseNext("next.yaml", next.replace("70", "120"))).toThrow(
      /items\.0\.progress/u,
    );
  });
});
