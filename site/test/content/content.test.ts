// The content against its sources (ADR-0028 §12): the nav, the CLI's
// registry and both code catalogues.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { reference } from "@koopla/cli/reference";
import problemCodes from "@koopla/spec/problem-codes.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { renderHtml, renderTwin } from "../../src/markdown/pipeline.ts";
import { nav, navPages } from "../../src/nav.ts";
import {
  parseCliProse,
  parseDocsPage,
  parseErrorPage,
} from "../../src/sources/schema.ts";

const CONTENT = join(import.meta.dirname, "..", "..", "src", "content");
const md = (dir: string) =>
  readdirSync(join(CONTENT, dir))
    .filter((f) => f.endsWith(".md"))
    .map((f) => ({
      path: `site/src/content/${dir}/${f}`,
      raw: readFileSync(join(CONTENT, dir, f), "utf8"),
    }));

const docs = md("docs").map((f) => parseDocsPage(f.path, f.raw));
const prose = md("docs/cli").map((f) => parseCliProse(f.path, f.raw));
const errors = md("errors").map((f) => parseErrorPage(f.path, f.raw));
const cli = reference();

describe("the docs nav", () => {
  it("names every docs page once, and only pages that exist", () => {
    const listed = navPages();
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(docs.map((d) => d.id).sort());
  });

  it("has the CLI and Errors indexes", () => {
    const indexes = nav.flatMap((g) =>
      g.entries.flatMap((e) => ("index" in e ? [e.index] : [])),
    );
    expect(indexes).toEqual(["cli", "errors"]);
  });
});

describe("the CLI reference", () => {
  it("has prose for every command, and no prose without one", () => {
    expect(prose.map((p) => p.id).sort()).toEqual(
      cli.commands.map((c) => c.slug).sort(),
    );
  });
});

describe("the error pages", () => {
  const slugs = new Set([
    ...cli.codes.map((c) => c.slug),
    ...Object.keys(problemCodes.codes).map((c) => c.replaceAll("_", "-")),
  ]);

  it("has a page for every code, and no page without a code", () => {
    expect(errors.map((e) => e.id).sort()).toEqual([...slugs].sort());
  });

  it("each says why it happens, then what to try (spec §9.1)", () => {
    const wrong = errors
      .filter((e) => {
        const h2s = [...e.body.matchAll(/^## (.+)$/gmu)].map((m) => m[1]);
        return (
          h2s.indexOf("Why it happens") !== 0 ||
          h2s.indexOf("What to try") !== 1
        );
      })
      .map((e) => e.id);
    expect(wrong).toEqual([]);
  });

  it("names only codes that exist", () => {
    const known = new Set([
      ...cli.codes.map((c) => c.code as string),
      ...Object.keys(problemCodes.codes),
    ]);
    const unknown = errors.flatMap((e) =>
      [...e.body.matchAll(/`([EW](?:-[A-Z0-9]+)+)`/gu)]
        .map((m) => m[1] ?? "")
        .filter((code) => !known.has(code))
        .map((code) => `${e.id}: ${code}`),
    );
    expect(unknown).toEqual([]);
  });
});

// Every source renders, both ways: a fence, directive or link the pipeline
// refuses fails here rather than halfway through `astro build`. Docs pages
// also run their file= and check= blocks.
describe("every source renders", () => {
  const sources = [
    ...docs.map((s) => ({ path: s.path, body: s.body })),
    ...prose.map((s) => ({ path: s.path, body: s.body })),
    ...errors.map((s) => ({ path: s.path, body: s.body })),
  ];
  it.each(sources)("$path", async ({ path, body }) => {
    await expect(
      renderHtml(body, { kind: "docs", path }),
    ).resolves.toBeDefined();
    await expect(
      renderTwin(body, { kind: "docs", path }),
    ).resolves.toBeDefined();
  });
});
