// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fragment } from "../support/dom.ts";
import {
  collectCodeChecks,
  verifyCodeCheck,
  verifyCodeChecks,
} from "../../src/markdown/checks.ts";
import {
  renderHtml,
  renderInline,
  renderTwin,
} from "../../src/markdown/pipeline.ts";
import { repoRoot } from "../../src/markdown/repo.ts";
import { MarkdownError, type RenderOptions } from "../../src/markdown/types.ts";

const options: RenderOptions = {
  kind: "docs",
  path: "site/src/content/docs/test.md",
};
const html = async (md: string) =>
  fragment((await renderHtml(md, options)).html);

describe("renderHtml", () => {
  it("gives headings GitHub's slugs and lists the h2s and h3s", async () => {
    const { html: out, headings } = await renderHtml(
      "## The hub's API\n\n### `koopla rules apply`\n\n#### Deep\n\n## The hub's API\n",
      options,
    );
    expect(headings).toEqual([
      { depth: 2, id: "the-hubs-api", text: "The hub's API" },
      { depth: 3, id: "koopla-rules-apply", text: "koopla rules apply" },
      { depth: 2, id: "the-hubs-api-1", text: "The hub's API" },
    ]);
    expect(out).toContain('<h4 id="deep">');
  });

  it("draws code blocks with the shared renderer", async () => {
    const f = await html('```yaml title="rules/x.yaml"\nrule: x\n```\n');
    expect(f.querySelector("[data-code-label]")?.textContent).toBe(
      "rules/x.yaml",
    );
    expect(
      f.querySelector("button[data-copy]")?.getAttribute("data-copy"),
    ).toBe("rule: x");
  });

  it("groups consecutive titled blocks into tabs, across comments", async () => {
    const f = await html(
      '```sh title="npm"\nnpm i\n```\n\n<!-- fixture: x -->\n\n```sh title="pnpm"\npnpm add\n```\n\n```sh\nls\n```\n',
    );
    const group = f.querySelector("[data-tabs]");
    expect(
      [...(group?.querySelectorAll("[role=tab]") ?? [])].map(
        (t) => t.textContent,
      ),
    ).toEqual(["npm", "pnpm"]);
    // The untitled block after the group stands alone.
    const top = [...f.children].map((c) => c.hasAttribute("data-tabs"));
    expect(top).toEqual([true, false]);
  });

  it("keeps a lone titled block a plain block", async () => {
    const f = await html(
      '```sh title="npm"\nnpm i\n```\n\nText.\n\n```sh title="pnpm"\npnpm\n```\n',
    );
    expect(f.querySelector("[data-tabs]")).toBeNull();
  });

  it("boxes tables in a region named after their section", async () => {
    const f = await html(
      "## Fields\n\n| Field | Type | Required | Description |\n| --- | --- | --- | --- |\n| `app` | string | yes | The id |\n\n| A |\n| - |\n| b |\n",
    );
    const regions = [...f.querySelectorAll("[role=region]:has(table)")];
    expect(regions.map((r) => r.getAttribute("aria-label"))).toEqual([
      "Fields, table",
      "Fields, table 2",
    ]);
    expect(regions[0]?.getAttribute("tabindex")).toBe("0");
    const cells = [...f.querySelectorAll("tbody td")].map((td) => td.className);
    expect(cells[0]).toContain("text-text-primary"); // only inline code
    expect(cells[1]).toContain("text-status-info"); // the Type column
    expect(cells[2]).toContain("text-text-primary"); // Required: yes
    expect(cells[3]).toContain("text-text-muted");
    expect(f.querySelector("th")?.className).toContain("uppercase");
  });

  it("keeps site links as they are", async () => {
    const f = await html("See [rules](/docs/rules/) and [this](#here).");
    expect(
      [...f.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ).toEqual(["/docs/rules/", "#here"]);
  });

  it.each([
    ["See [rules](rules.md).", /site path/u],
    ["# Title", /front matter title/u],
    ["<div>raw</div>", /raw HTML/u],
    ["```\nplain\n```", /needs a language/u],
    ["```python\nx\n```", /unknown code language "python"/u],
    ["```mermaid\nflowchart LR\n```", /unknown code language "mermaid"/u],
    ['```sh tilte="x"\nls\n```', /unknown fence meta tilte/u],
    ['```yaml check="app"\nx: 1\n```', /check="app"/u],
  ])("fails on %s", async (md, problem) => {
    const error = await renderHtml(md, options).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MarkdownError);
    expect((error as MarkdownError).problem).toMatch(problem);
    expect((error as MarkdownError).line).toBe(1);
  });

  it("drops comments from the HTML", async () => {
    const { html: out } = await renderHtml(
      "<!-- fixture: a.json -->\n\nText\n",
      options,
    );
    expect(out).not.toContain("fixture");
  });
});

describe("file= and check=", () => {
  const rule = readFileSync(
    `${repoRoot()}/examples/rules/invoice-on-order.yaml`,
    "utf8",
  );

  it("collects every block that names a file or a check", () => {
    const checks = collectCodeChecks(
      '# x\n\n```yaml file="examples/rules/invoice-on-order.yaml"\na: 1\n```\n\n```json check="manifest"\n{}\n```\n\n```sh\nls\n```\n',
    );
    expect(checks).toEqual([
      {
        line: 3,
        lang: "yaml",
        code: "a: 1",
        file: "examples/rules/invoice-on-order.yaml",
      },
      { line: 7, lang: "json", code: "{}", check: "manifest" },
    ]);
  });

  it("passes a block equal to its file, and fails one that differs", async () => {
    const same =
      '```yaml file="examples/rules/invoice-on-order.yaml"\n' + rule + "```\n";
    await expect(verifyCodeChecks(same, "x.md")).resolves.toBeUndefined();
    const differs =
      '```yaml file="examples/rules/invoice-on-order.yaml"\nrule: other\n```\n';
    await expect(verifyCodeChecks(differs, "x.md")).rejects.toThrow(
      /differs from/u,
    );
    const missing = '```yaml file="examples/rules/nope.yaml"\nx: 1\n```\n';
    await expect(verifyCodeChecks(missing, "x.md")).rejects.toThrow(
      /doesn't exist/u,
    );
  });

  it("runs check= through the spec's checker", async () => {
    await expect(
      verifyCodeCheck(
        { line: 1, lang: "yaml", code: rule, check: "rule" },
        "x.md",
      ),
    ).resolves.toBeUndefined();
    await expect(
      verifyCodeCheck(
        {
          line: 4,
          lang: "yaml",
          code: "rule: x\non: shop.order.paid",
          check: "rule",
        },
        "x.md",
      ),
    ).rejects.toThrow(/x\.md:4: the rule fails the spec's checker: schema/u);
    await expect(
      verifyCodeCheck(
        { line: 1, lang: "json", code: '{"koopla": "0.1"}', check: "manifest" },
        "x.md",
      ),
    ).rejects.toThrow(/manifest fails/u);
    await expect(
      verifyCodeCheck(
        { line: 1, lang: "sh", code: "ls", check: "rule" },
        "x.md",
      ),
    ).rejects.toThrow(/json or yaml/u);
  });

  it("fails the render on a block that breaks its check", async () => {
    await expect(
      renderHtml('```json check="manifest"\n{}\n```\n', options),
    ).rejects.toBeInstanceOf(MarkdownError);
  });
});

describe("renderTwin", () => {
  it("makes site links absolute, drops comments and file=/check= meta", async () => {
    const out = await renderTwin(
      '## Hi\n\nSee [rules](/docs/rules/) and [this](#here).\n\n<!-- fixture: a -->\n\n```yaml title="r.yaml" check="rule"\nrule: x\n```\n',
      options,
    );
    expect(out).toBe(
      '## Hi\n\nSee [rules](https://koopla.dev/docs/rules/) and [this](#here).\n\n```yaml title="r.yaml"\nrule: x\n```\n',
    );
  });

  it("keeps titled blocks consecutive, as the tabs' Markdown", async () => {
    const out = await renderTwin(
      '```sh title="npm"\nnpm i\n```\n\n```sh title="pnpm"\npnpm add\n```\n',
      options,
    );
    expect(out).toBe(
      '```sh title="npm"\nnpm i\n```\n\n```sh title="pnpm"\npnpm add\n```\n',
    );
  });
});

describe("renderInline", () => {
  it("draws one line with code and links, no block", () => {
    expect(
      renderInline("`koopla rules apply` takes [the folder](/docs/rules/)"),
    ).toBe(
      '<code class="font-mono text-text-primary">koopla rules apply</code> takes <a href="/docs/rules/" class="text-accent-default underline hover:text-accent-hover">the folder</a>',
    );
  });

  it("fails on more than one line of text or raw HTML", () => {
    expect(() => renderInline("one\n\ntwo")).toThrow(MarkdownError);
    expect(() => renderInline("a <b>bold</b>")).toThrow(/raw HTML/u);
  });
});
