// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fragment } from "../support/dom.ts";
import { renderHtml, renderTwin } from "../../src/markdown/pipeline.ts";
import { MarkdownError, type RenderOptions } from "../../src/markdown/types.ts";

const options: RenderOptions = {
  kind: "docs",
  path: "site/src/content/docs/quickstart.md",
};

const html = async (md: string) =>
  fragment((await renderHtml(md, options)).html);
const twin = (md: string) => renderTwin(md, options);

async function failure(md: string): Promise<MarkdownError> {
  try {
    await renderHtml(md, options);
  } catch (error) {
    if (error instanceof MarkdownError) return error;
    throw error;
  }
  throw new Error("expected a MarkdownError");
}

describe("callouts", () => {
  const note = ":::note[Before you start]\nDocker or the `koopla` binary.\n:::";

  it("draw a labelled note: role=note, the icon, the bold label", async () => {
    const f = await html(note);
    const box = f.querySelector("[role=note]");
    expect(box?.className).toContain("border-border-control");
    expect(box?.className).toContain("bg-bg-surface");
    expect(box?.className).toContain("mt-28"); // first thing after the lead
    expect(box?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(box?.querySelector("strong")?.textContent).toBe("Before you start:");
    expect(box?.querySelector("p")?.textContent).toBe(
      "Before you start: Docker or the koopla binary.",
    );
  });

  it("start an unlabelled callout with its kind for screen readers", async () => {
    const f = await html(
      "Text first.\n\n:::tip\nKeep `.env.local` out of git.\n:::",
    );
    const box = f.querySelector("[role=note]");
    expect(box?.className).toContain("mt-16");
    expect(box?.className).toContain("bg-bg-accent-subtle");
    expect(box?.querySelector(".sr-only")?.textContent).toBe("Tip: ");
    expect(box?.querySelector("strong")).toBeNull();
  });

  it("draw a warning in the warning colour", async () => {
    const f = await html(
      ":::warning\nNever put the operator token in an app.\n:::",
    );
    const box = f.querySelector("[role=note]");
    expect(box?.className).toContain("border-status-warning/55");
    expect(box?.querySelector("svg")?.getAttribute("class")).toContain(
      "text-status-warning",
    );
  });

  it("become blockquotes in Markdown", async () => {
    expect(await twin(note)).toBe(
      "> **Before you start:** Docker or the `koopla` binary.\n",
    );
    expect(await twin(":::tip\nKeep it.\n:::")).toBe("> **Tip:** Keep it.\n");
  });

  it.each([
    [":::note\n```sh\nls\n```\n:::", /no code block/u],
    [":::note\n## Heading\n:::", /no heading/u],
    [":::note\n::event[x]{kind=paused time=1}\n:::", /no other directive/u],
    [":::note{x=1}\nText\n:::", /no attributes/u],
  ])("fail on what an aside can't hold: %s", async (md, problem) => {
    const error = await failure(md);
    expect(error.problem).toMatch(problem);
    expect(error.path).toBe(options.path);
  });
});

describe("steps", () => {
  const md =
    ":::steps\n\n## Run the hub\n\nThe hub.\n\n### Detail\n\n## Add the SDK\n\nThen.\n\n:::";

  it("number each h2, keep the slug without the number", async () => {
    const rendered = await renderHtml(md, options);
    const f = fragment(rendered.html);
    const h2s = [...f.querySelectorAll("h2")];
    expect(h2s.map((h) => h.id)).toEqual(["run-the-hub", "add-the-sdk"]);
    expect(h2s.map((h) => h.textContent)).toEqual([
      "Step 1Run the hub",
      "Step 2Add the SDK",
    ]);
    expect(h2s[0]?.querySelector(".sr-only")?.textContent).toBe("Step ");
    expect(h2s[0]?.querySelector("span")?.className).toContain(
      "bg-accent-default",
    );
    expect(rendered.headings).toEqual([
      { depth: 2, id: "run-the-hub", text: "Run the hub" },
      { depth: 3, id: "detail", text: "Detail" },
      { depth: 2, id: "add-the-sdk", text: "Add the SDK" },
    ]);
    // The container leaves no wrapper.
    expect(f.firstElementChild?.tagName).toBe("H2");
  });

  it("become numbered headings in Markdown", async () => {
    const out = await twin(md);
    expect(out).toContain("## 1. Run the hub\n");
    expect(out).toContain("## 2. Add the SDK\n");
    expect(out).not.toContain(":::");
  });

  it("fail without an h2, twice on a page, or nested", async () => {
    expect((await failure(":::steps\nText\n:::")).problem).toMatch(
      /first step/u,
    );
    expect(
      (await failure(":::steps\n## A\n:::\n\n:::steps\n## B\n:::")).problem,
    ).toMatch(/one :::steps/u);
    expect(
      (await failure("::::cards\n:::steps\n## A\n:::\n::::")).problem,
    ).toMatch(/top of the page|one list/u);
  });
});

describe("directive fences", () => {
  it("fail on a closing fence that closes nothing, as when a callout in steps uses the steps' length", async () => {
    const e = await failure(
      ":::steps\n## A\n\n:::tip\nKeep it.\n:::\n\n## B\n:::",
    );
    expect(e.line).toBe(9);
    expect(e.problem).toMatch(/closes nothing.*::::steps/u);
  });

  it("nest with a longer outer fence", async () => {
    const f = await html(
      "::::steps\n## A\n\n:::tip\nKeep it.\n:::\n\n## B\n::::",
    );
    expect(f.querySelectorAll("h2")).toHaveLength(2);
    expect(f.textContent).not.toContain(":::");
  });
});

describe("cards", () => {
  const md =
    ":::cards\n\n- [Manifest spec](/spec/) Every field an app can declare.\n- [Rules and JSONata](/docs/rules/) Map an event's fields.\n\n:::\n";

  it("draw one link per card, title then description", async () => {
    const f = await html(md);
    const list = f.querySelector("ul[data-cards]");
    expect(list?.className).toContain("grid-cols-cards");
    const links = [...(list?.querySelectorAll("li > a") ?? [])];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/spec/",
      "/docs/rules/",
    ]);
    expect(links[0]?.textContent).toBe(
      "Manifest specEvery field an app can declare.",
    );
    expect(links[0]?.querySelectorAll("span")).toHaveLength(2);
  });

  it("become a list with absolute links in Markdown", async () => {
    expect(await twin(md)).toBe(
      "- [Manifest spec](https://koopla.dev/spec/): Every field an app can declare.\n- [Rules and JSONata](https://koopla.dev/docs/rules/): Map an event's fields.\n",
    );
  });

  it.each([
    [":::cards\n- [A](/a/) a\n:::", /2 to 6/u],
    [
      ":::cards\n- [A](/a/) a\n- [B](https://example.com) b\n:::",
      /inside the site/u,
    ],
    [":::cards\n- [A](/a/)\n- [B](/b/) b\n:::", /link and then plain text/u],
    [
      ":::cards\n- [A](/a/) a `code`\n- [B](/b/) b\n:::",
      /link and then plain text/u,
    ],
    [":::cards\nText\n:::", /one list/u],
  ])("fail on %s", async (md2, problem) => {
    expect((await failure(md2)).problem).toMatch(problem);
  });
});

describe("events", () => {
  const call =
    '::event{time="11:42:07" on="shop.order.paid" call="invoicer.create_invoice" status="ok" ms="38"}';
  const panel =
    ':::events\n::event[Budget published contract v3.1.0 with 4 breaking changes]{kind="breaking" time="11:20"}\n::event[Hub paused `invoice-to-budget` until it is fixed or pinned]{kind="paused" time="11:21"}\n:::';

  it("draw a bare call row as one sentence", async () => {
    const f = await html(call);
    const row = f.firstElementChild;
    expect(row?.tagName).toBe("DIV");
    expect(row?.className).toContain("mt-16");
    const spoken = [...(row?.childNodes ?? [])]
      .filter((n) => (n as Element).getAttribute("aria-hidden") !== "true")
      .map((n) => n.textContent)
      .join("");
    expect(spoken).toBe(
      "11:42:07, shop.order.paid to invoicer.create_invoice, succeeded in 38 ms",
    );
    expect(row?.querySelector("[aria-hidden=true].ml-auto")?.textContent).toBe(
      "✓ 38 ms",
    );
  });

  it("draw a failed call", async () => {
    const f = await html(
      '::event{time="1" on="a.b" call="c.d" status="failed"}',
    );
    expect(f.textContent).toContain(", failed");
    expect(f.querySelector(".text-status-danger")?.textContent).toBe(
      "✕ failed",
    );
  });

  it("draw a panel of rows as a labelled list", async () => {
    const f = await html(panel);
    const list = f.querySelector('ul[aria-label="Example events"]');
    const rows = [...(list?.querySelectorAll(":scope > li") ?? [])];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.className).toContain("bg-bg-danger-subtle");
    expect(rows[0]?.querySelector(".sr-only")?.textContent).toBe(
      "11:20, breaking: ",
    );
    expect(rows[1]?.querySelector(".sr-only")?.textContent).toBe(
      "11:21, paused: ",
    );
    expect(rows[1]?.querySelector("code")?.className).toBe("font-mono");
  });

  it("become text blocks in Markdown", async () => {
    expect(await twin(call)).toBe(
      "```text\n11:42:07  shop.order.paid → invoicer.create_invoice  ✓ 38 ms\n```\n",
    );
    expect(await twin(panel)).toBe(
      "```text\n11:20  ✕ Budget published contract v3.1.0 with 4 breaking changes\n11:21  ❚❚ Hub paused invoice-to-budget until it is fixed or pinned\n```\n",
    );
  });

  it.each([
    ['::event{time="1" on="a" call="b" status="ok"}', /needs ms/u],
    [
      '::event{time="1" on="a" call="b" status="ok" ms="x"}',
      /whole milliseconds/u,
    ],
    ['::event{time="1" on="a" call="b" status="maybe"}', /ok or failed/u],
    ['::event{time="1" on="a" call="b" status="failed" ms="3"}', /no ms/u],
    ['::event[text]{time="1" on="a" call="b" status="failed"}', /no text/u],
    ['::event{kind="breaking" time="1"}', /needs its text/u],
    ['::event[x]{kind="odd" time="1"}', /kind="odd"/u],
    ['::event[x]{kind="paused" time="1" colour="red"}', /not colour/u],
    [":::events\n::event[x]{kind=paused time=1}\n:::", /2 to 6/u],
    [":::events\nText\n:::", /only ::event/u],
    [":::event\nx\n:::", /leaf/u],
  ])("fail on %s", async (md, problem) => {
    expect((await failure(md)).problem).toMatch(problem);
  });
});

describe("the closed set", () => {
  it.each([
    [":::tabs\nx\n:::", /unknown directive :::tabs/u],
    ["::youtube{id=1}", /unknown directive ::youtube/u],
    ["::note", /container/u],
    ["A :badge[x] here", /unknown directive :badge/u],
  ])("fails on %s", async (md, problem) => {
    const error = await failure(md);
    expect(error.problem).toMatch(problem);
    expect(error.line).toBe(1);
  });
});
