// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { fragment } from "../support/dom.ts";
import { MermaidError, parseFlowchart } from "../../src/markdown/mermaid.ts";
import { renderTwin } from "../../src/markdown/pipeline.ts";
import { repoRoot } from "../../src/markdown/repo.ts";
import { parseSpecHeader, renderSpec } from "../../src/markdown/spec.ts";
import { MarkdownError, type SpecHeader } from "../../src/markdown/types.ts";

const path = "spec/README.md";
const readme = readFileSync(`${repoRoot()}/${path}`, "utf8");
const head = `# Koopla Manifest

**Specification** · Draft · version 0.1 · Apache-2.0 · Last updated 7 December 2026

A lead paragraph.

The key words **MUST** and **MAY** are read as in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## Contents

1. [Overview](#1-overview)

## 1. Overview
`;

const spec = async (body: string) =>
  renderSpec(`${head}\n${body}`, { path, specVersion: "0.1" });
const bodyOf = async (body: string) => fragment((await spec(body)).body.html);
const failure = async (body: string) =>
  spec(body).then(
    () => {
      throw new Error("expected a MarkdownError");
    },
    (error: unknown) => {
      if (error instanceof MarkdownError) return error;
      throw error;
    },
  );

describe("the spec header", () => {
  it("parses the README's head", () => {
    const header: SpecHeader = parseSpecHeader(readme, path);
    expect(header).toMatchObject({
      title: "Koopla Manifest",
      status: "Draft",
      version: "0.1",
      licence: "Apache-2.0",
    });
    expect(header.date).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(header.leadHtml).toMatch(/^A Koopla manifest is a JSON document/u);
    expect(header.keywordsHtml).toContain(
      '<code class="font-mono text-text-primary">MUST NOT</code>',
    );
    expect(header.keywordsHtml).toContain(
      'href="https://www.rfc-editor.org/rfc/rfc2119"',
    );
  });

  it("turns the date into ISO", () => {
    expect(parseSpecHeader(head, path).date).toBe("2026-12-07");
  });

  it.each([
    [
      "**Specification** · Draft · v0.1 · Apache-2.0 · Last updated 7 December 2026",
      /header line/u,
    ],
    [
      "**Specification** · Draft · version 0.1 · Apache-2.0 · Last updated 7 Dec 2026",
      /header line/u,
    ],
    [
      "**Spec** · Draft · version 0.1 · Apache-2.0 · Last updated 7 December 2026",
      /header line/u,
    ],
  ])("fails on a header line that reads otherwise: %s", (line, problem) => {
    const source = head.replace(/^\*\*Specification\*\*.*$/mu, line);
    expect(() => parseSpecHeader(source, path)).toThrow(problem);
  });

  it("fails without an RFC 2119 paragraph", () => {
    const source = head.replace(/^The key words.*$/mu, "Plain words.");
    expect(() => parseSpecHeader(source, path)).toThrow(/RFC 2119/u);
  });

  it("fails without a title", () => {
    expect(() =>
      parseSpecHeader(head.replace("# Koopla Manifest\n", ""), path),
    ).toThrow(MarkdownError);
  });

  it("fails when the version isn't the one asked for", async () => {
    await expect(
      renderSpec(head, { path, specVersion: "0.2" }),
    ).rejects.toThrow(/version 0\.1, not 0\.2/u);
  });
});

describe("the real spec README", () => {
  let body: DocumentFragment;
  let headings: Awaited<ReturnType<typeof renderSpec>>["body"]["headings"];
  beforeAll(async () => {
    const rendered = await renderSpec(readme, { path, specVersion: "0.1" });
    body = fragment(rendered.body.html);
    headings = rendered.body.headings;
  });

  it("drops the head and Contents", () => {
    expect(body.querySelector("h1")).toBeNull();
    expect(body.querySelector("#contents")).toBeNull();
    expect(body.textContent).not.toContain("**Specification**");
    expect(body.firstElementChild?.id).toBe("1-overview");
  });

  it("keeps GitHub's slugs and lists the sections with their numbers", () => {
    const h2 = headings.filter((x) => x.depth === 2);
    expect(h2.slice(0, 2)).toEqual([
      { depth: 2, id: "1-overview", text: "Overview", number: "1" },
      {
        depth: 2,
        id: "2-document-structure",
        text: "Document structure",
        number: "2",
      },
    ]);
    expect(h2.map((x) => x.id)).toContain("8-the-hubs-api");
    expect(h2.at(-1)).toEqual({
      depth: 2,
      id: "a-json-schema-for-manifests",
      text: "JSON Schema for manifests",
      number: "A",
    });
    const overview = body.getElementById("1-overview");
    expect(overview?.querySelector("span")?.textContent).toBe("1");
    expect(overview?.textContent).toBe("1Overview");
    // Every in-page link in the README lands on an id.
    for (const a of body.querySelectorAll('a[href^="#"]')) {
      const id = decodeURIComponent(a.getAttribute("href")?.slice(1) ?? "");
      expect(body.getElementById(id), id).not.toBeNull();
    }
  });

  it("draws RFC 2119 keywords as badges, still <strong>", () => {
    const badge = [...body.querySelectorAll("strong")].find(
      (s) => s.textContent === "MUST",
    );
    expect(badge?.className).toContain("bg-bg-control");
    expect(badge?.className).toContain("font-mono");
  });

  it("draws keyword-led lists as the board's list", () => {
    const list = [...body.querySelectorAll("ul.flex")].find((ul) =>
      ul.textContent.includes("check the signature"),
    );
    const [item] = list?.querySelectorAll(":scope > li") ?? [];
    expect(item?.className).toBe("flex gap-12");
    expect(item?.firstElementChild?.textContent).toBe("MUST");
    expect(item?.firstElementChild?.className).toContain("text-12");
    expect(item?.lastElementChild?.tagName).toBe("SPAN");
  });

  it("draws the overview diagram as boxes", () => {
    const diagram = body.querySelector(
      'ol[aria-label="How a manifest reaches the hub"]',
    );
    const boxes = [
      ...(diagram?.querySelectorAll(":scope > li:not([aria-hidden])") ?? []),
    ];
    expect(boxes.map((b) => b.querySelector("p")?.textContent)).toEqual([
      "App",
      "Hub registry",
      "Rules",
    ]);
    expect(boxes[1]?.className).toContain("border-accent-default");
    expect(
      diagram?.querySelectorAll("li[aria-hidden=true].connector"),
    ).toHaveLength(2);
    expect(body.querySelector("pre code.language-mermaid")).toBeNull();
  });

  it("draws §6's table with filter chips and badges", () => {
    const filter = body.querySelector("[data-filter]");
    const group = filter?.querySelector(
      '[role=group][aria-label="Show changes"]',
    );
    expect(group?.hasAttribute("hidden")).toBe(true);
    expect(
      [...(group?.querySelectorAll("button") ?? [])].map((b) => [
        b.getAttribute("data-filter-value"),
        b.getAttribute("aria-pressed"),
      ]),
    ).toEqual([
      ["all", "true"],
      ["breaking", "false"],
      ["safe", "false"],
    ]);
    expect(
      filter?.querySelector("[data-filter-status][aria-live=polite]"),
    ).not.toBeNull();
    const rows = [...(filter?.querySelectorAll("tr[data-filter-item]") ?? [])];
    expect(rows).toHaveLength(15);
    expect(rows[0]?.getAttribute("data-filter-item")).toBe("breaking");
    expect(rows.at(-1)?.getAttribute("data-filter-item")).toBe("safe");
    expect(filter?.querySelector("thead")?.className).toBe("sr-only");
  });

  it("boxes other tables in regions named after their section", () => {
    const region = body.querySelector(
      '[role=region][aria-label="Document structure, table"]',
    );
    expect(region?.querySelector("table")).not.toBeNull();
  });

  it("makes §7's titled blocks one tab group", () => {
    const labels = [...body.querySelectorAll("[data-tabs] [role=tab]")].map(
      (t) => t.textContent,
    );
    expect(labels).toEqual(["Request", "Response", "Error"]);
  });

  it("rewrites links to schemas and other repo files", () => {
    const hrefs = [...body.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toContain("/spec/0.1/manifest.schema.json");
    expect(hrefs).toContain("/spec/0.1/hub-api.schema.json");
    expect(hrefs).toContain(
      "https://github.com/koopla-dev/koopla/blob/main/spec/fixtures/README.md#signatures",
    );
    expect(
      hrefs.filter((h) => h !== null && !/^(#|\/|https:)/u.test(h)),
    ).toEqual([]);
  });

  it("hides fixture comments", () => {
    expect(body.textContent).not.toContain("fixture:");
  });
});

describe("spec plugins", () => {
  it("link a $defs fragment to its reference page, and fail on a missing one", async () => {
    const f = await bodyOf(
      "See [an action](manifest.schema.json#/$defs/action).\n",
    );
    expect(f.querySelector("a")?.getAttribute("href")).toBe(
      "/spec/0.1/schemas/manifest/#/$defs/action",
    );
    expect(
      (await failure("See [x](manifest.schema.json#/$defs/nope).\n")).problem,
    ).toMatch(/no definition/u);
  });

  it("fail on a link to a file that doesn't exist", async () => {
    const error = await failure("See [x](missing.md).\n");
    expect(error.problem).toMatch(/spec\/missing\.md, which doesn't exist/u);
  });

  it("link a frozen version's files at its tag", async () => {
    const { body } = await renderSpec(`${head}\nSee [fixtures](fixtures/).\n`, {
      path,
      specVersion: "0.1",
      gitRef: "v0.1.0",
    });
    expect(body.html).toContain(
      'href="https://github.com/koopla-dev/koopla/tree/v0.1.0/spec/fixtures"',
    );
  });

  it("fail on a Kind outside the two", async () => {
    const error = await failure(
      "| Change | Kind |\n| --- | --- |\n| Rename | risky · patch |\n",
    );
    expect(error.problem).toMatch(/risky · patch/u);
  });

  it("fail on any other diagram", async () => {
    expect(
      (await failure("```mermaid\nsequenceDiagram\n  a->>b: hi\n```\n"))
        .problem,
    ).toMatch(/flowchart LR/u);
  });
});

describe("the Mermaid subset", () => {
  it("reads a chain with second lines and the accent class", () => {
    expect(
      parseFlowchart(
        'flowchart LR\n  a["App<br/>serves koopla.json"] --> b["Hub"]:::accent --> c["Rules"]',
      ),
    ).toEqual([
      { label: "App", detail: "serves koopla.json", accent: false },
      { label: "Hub", accent: true },
      { label: "Rules", accent: false },
    ]);
  });

  it.each([
    ['flowchart TD\n  a["A"] --> b["B"]', /flowchart LR/u],
    ['flowchart LR\n  a["A"] --> b["B"]\n  b --> c["C"]', /one chain/u],
    ['flowchart LR\n  a("A") --> b["B"]', /not a node/u],
    ['flowchart LR\n  a["A"] --> b["B"]:::hot', /only :::accent/u],
    ['flowchart LR\n  a["A"]', /two or more/u],
  ])("fails on %s", (code, problem) => {
    expect(() => parseFlowchart(code)).toThrow(MermaidError);
    expect(() => parseFlowchart(code)).toThrow(problem);
  });
});

describe("the spec's twin", () => {
  it("is the README with links absolute and fixture comments removed", async () => {
    const twin = await renderTwin(readme, {
      kind: "spec",
      path,
      specVersion: "0.1",
    });
    expect(twin).toMatch(/^# Koopla Manifest\n/u);
    expect(twin).not.toContain("<!-- fixture");
    expect(twin).toContain(
      "(https://koopla.dev/spec/0.1/manifest.schema.json)",
    );
    expect(twin).toContain("```mermaid\n");
    expect(twin).toContain('```json title="Request"\n');
    expect(twin).toContain("[§6](#6-versioning-and-compatibility)");
  });
});
