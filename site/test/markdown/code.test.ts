// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fragment } from "../support/dom.ts";
import {
  renderCodeBlock,
  renderCodeTabs,
  UnknownLanguageError,
} from "../../src/markdown/code.ts";
import { consoleCopy, consoleLines } from "../../src/markdown/console.ts";

const dom = (html: string): DocumentFragment => fragment(html);

describe("console blocks", () => {
  it("copies only the commands, without the prompt", () => {
    const lines = consoleLines(
      "$ koopla pair --hub http://localhost:7400\n✓ paired as shop\n$ koopla rules apply rules/\n1 rule applied",
    );
    expect(consoleCopy(lines)).toEqual({
      text: "koopla pair --hub http://localhost:7400\nkoopla rules apply rules/",
      label: "Copy 2 commands",
    });
  });

  it("keeps a command's continuation lines with it", () => {
    const lines = consoleLines(
      "$ docker run -d \\\n  -v koopla-data:/data \\\n  koopla/hub\nstarted",
    );
    expect(lines.map((l) => l.kind)).toEqual([
      "command",
      "continuation",
      "continuation",
      "output",
    ]);
    expect(consoleCopy(lines)).toEqual({
      text: "docker run -d \\\n  -v koopla-data:/data \\\n  koopla/hub",
      label: "Copy command",
    });
  });

  it("has no copy text without a command", () => {
    expect(consoleCopy(consoleLines("✓ all good"))).toBeUndefined();
  });

  it("colours the command, its flags and output glyphs, and keeps $ for screen readers", async () => {
    const html = await renderCodeBlock({
      lang: "console",
      code: "$ koopla pair --code KPL-1\n✓ paired\n✕ refused\n! warned\nplain",
    });
    const f = dom(html);
    const prompt = f.querySelector(".sr-only");
    expect(prompt?.textContent).toBe("$ ");
    expect(f.querySelector(".text-accent-default")?.textContent).toBe("koopla");
    expect(f.querySelector(".text-text-muted")?.textContent).toBe("--code");
    expect(f.querySelector(".text-status-danger")?.textContent).toBe("✕");
    expect(f.querySelector(".text-status-warning")?.textContent).toBe("!");
    expect(f.querySelector("[data-code-label]")?.textContent).toBe("Terminal");
    const copy = f.querySelector("button");
    expect(copy?.getAttribute("data-copy")).toBe("koopla pair --code KPL-1");
    expect(copy?.getAttribute("aria-label")).toBe("Copy command");
  });

  it("has no Copy button when there is no command", async () => {
    const html = await renderCodeBlock({ lang: "console", code: "✓ done" });
    expect(dom(html).querySelector("button")).toBeNull();
  });
});

describe("a code block", () => {
  it("has the box, label, hidden Copy and a named, focusable scroll region", async () => {
    const html = await renderCodeBlock({
      lang: "yaml",
      title: "rules/invoice-on-order.yaml",
      code: "rule: invoice-on-order\non: shop.order.paid",
    });
    const f = dom(html);
    const box = f.firstElementChild;
    expect(box?.className).toContain("rounded-12");
    expect(box?.className).toContain("bg-bg-inset");
    const label = f.querySelector("span[data-code-label]");
    expect(label?.textContent).toBe("rules/invoice-on-order.yaml");
    // Search excerpts skip the bar: "…JSONCopy" otherwise (spec §7).
    expect(label?.parentElement?.hasAttribute("data-pagefind-ignore")).toBe(
      true,
    );
    const copy = f.querySelector("button");
    expect(copy?.hasAttribute("hidden")).toBe(true);
    expect(copy?.getAttribute("type")).toBe("button");
    expect(copy?.textContent).toBe("Copy");
    expect(copy?.getAttribute("aria-label")).toBe(
      "Copy code: rules/invoice-on-order.yaml",
    );
    expect(copy?.getAttribute("data-copy")).toBe(
      "rule: invoice-on-order\non: shop.order.paid",
    );
    const pre = f.querySelector("pre");
    expect(pre?.getAttribute("tabindex")).toBe("0");
    expect(pre?.getAttribute("role")).toBe("region");
    expect(pre?.getAttribute("aria-label")).toBe(
      "rules/invoice-on-order.yaml code",
    );
    expect(pre?.textContent).toBe(
      "rule: invoice-on-order\non: shop.order.paid",
    );
  });

  it("colours YAML as the Docs board: keys primary, colon subtle, values accent", async () => {
    const f = dom(
      await renderCodeBlock({ lang: "yaml", code: "rule: a-b\non: x" }),
    );
    const spans = [...f.querySelectorAll("code span")].map((s) => [
      s.textContent,
      s.className,
    ]);
    expect(spans).toEqual([
      ["rule", "text-text-primary"],
      [":", "text-text-subtle"],
      ["a-b", "text-accent-default"],
      // YAML 1.1 reads the key `on` as a boolean; it is still a key.
      ["on", "text-text-primary"],
      [":", "text-text-subtle"],
      ["x", "text-accent-default"],
    ]);
  });

  it("colours JSON as the Spec board", async () => {
    const f = dom(
      await renderCodeBlock({ lang: "json", code: '{ "a": "b", "n": 1 }' }),
    );
    const byText = (t: string) =>
      [...f.querySelectorAll("code span")].find((s) => s.textContent === t)
        ?.className;
    expect(byText('"a"')).toBe("text-text-primary");
    expect(byText('"b"')).toBe("text-accent-default");
    expect(byText("1")).toBe("text-status-info");
  });

  it("colours TypeScript keywords, strings and comments", async () => {
    const f = dom(
      await renderCodeBlock({
        lang: "ts",
        code: "const app = koopla({ name: 'shop' }) // c",
      }),
    );
    const byText = (t: string) =>
      [...f.querySelectorAll("code span")].find((s) => s.textContent === t)
        ?.className;
    expect(byText("const")).toBe("text-status-info");
    expect(byText("'shop'")).toBe("text-accent-default");
    expect(byText("// c")).toBe("text-text-subtle");
    expect(f.querySelector("[data-code-label]")?.textContent).toBe(
      "TypeScript",
    );
  });

  it("colours Python with the theme's colours (BORG-422)", async () => {
    const f = dom(
      await renderCodeBlock({
        lang: "py",
        code: [
          "from koopla import Call, Koopla",
          "",
          'app = Koopla(name="invoicer")  # c',
          "",
          '@app.action("create_invoice")',
          "def create_invoice(input: CreateInvoiceInput, call: Call) -> Invoice:",
          '    """Create an invoice."""',
          "    return invoices.create(input, call.id)",
        ].join("\n"),
      }),
    );
    const byText = (t: string) =>
      [...f.querySelectorAll("code span")].find((s) => s.textContent === t)
        ?.className;
    expect(byText("def")).toBe("text-status-info");
    expect(byText("# c")).toBe("text-text-subtle");
  });

  it("labels each language by default", async () => {
    const labels = await Promise.all(
      ["json", "yaml", "ts", "js", "py", "sh", "text", "http"].map(
        async (lang) => {
          const f = dom(await renderCodeBlock({ lang, code: "x" }));
          return f.querySelector("[data-code-label]")?.textContent;
        },
      ),
    );
    expect(labels).toEqual([
      "JSON",
      "YAML",
      "TypeScript",
      "JavaScript",
      "Python",
      "Shell",
      "Text",
      "HTTP",
    ]);
  });

  it("takes copy text and a name, or no Copy", async () => {
    const custom = dom(
      await renderCodeBlock({
        lang: "json",
        code: "{}",
        copy: { text: '{"all":1}', label: "Copy the whole schema" },
      }),
    ).querySelector("button");
    expect(custom?.getAttribute("data-copy")).toBe('{"all":1}');
    expect(custom?.getAttribute("aria-label")).toBe("Copy the whole schema");
    const none = dom(
      await renderCodeBlock({ lang: "json", code: "{}", copy: false }),
    );
    expect(none.querySelector("button")).toBeNull();
  });

  it("draws usage without Copy: program accent, placeholders muted", async () => {
    const f = dom(
      await renderCodeBlock({
        lang: "usage",
        code: "koopla rules apply <folder> [flags]",
      }),
    );
    expect(f.querySelector("button")).toBeNull();
    expect(f.querySelector("[data-code-label]")?.textContent).toBe("Usage");
    const spans = [...f.querySelectorAll("code span")].map((s) => [
      s.textContent,
      s.className,
    ]);
    expect(spans).toEqual([
      ["koopla", "text-accent-default"],
      [" rules apply ", "text-text-primary"],
      ["<folder>", "text-text-muted"],
      [" ", "text-text-primary"],
      ["[flags]", "text-text-muted"],
    ]);
  });

  it("escapes code", async () => {
    const html = await renderCodeBlock({ lang: "text", code: "<script>" });
    const f = dom(html);
    expect(f.querySelector("script")).toBeNull();
    expect(f.querySelector("pre")?.textContent).toBe("<script>");
  });

  it("fails on a language outside the closed set", async () => {
    await expect(
      renderCodeBlock({ lang: "python", code: "x" }),
    ).rejects.toBeInstanceOf(UnknownLanguageError);
  });
});

describe("tab groups", () => {
  it("render ADR-0027's tabs markup: a hidden tablist and every panel under its own label", async () => {
    const f = dom(
      await renderCodeTabs([
        { lang: "sh", title: "npm", code: "npm install @koopla/sdk" },
        { lang: "sh", title: "pnpm", code: "pnpm add @koopla/sdk" },
      ]),
    );
    const group = f.querySelector<HTMLElement>("[data-tabs]");
    // Groups with the same labels switch together (tabs.ts).
    expect(group?.dataset["tabs"]).toBe("npm|pnpm");
    const tablist = group?.querySelector<HTMLElement>("[role=tablist]");
    expect(tablist?.hidden).toBe(true);
    const tabs = [...(group?.querySelectorAll("[role=tab]") ?? [])];
    expect(tabs.map((t) => t.textContent)).toEqual(["npm", "pnpm"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
    ]);
    const panels = tabs.map((t) =>
      f.getElementById(t.getAttribute("aria-controls") ?? ""),
    );
    expect(
      panels.map((p) => p?.querySelector("[data-tab-heading]")?.textContent),
    ).toEqual(["npm", "pnpm"]);
    // Each panel is its own copy box (copy.ts), with the code as its source.
    expect(
      panels.map((p) =>
        p?.querySelector("button[data-copy]")?.hasAttribute("hidden"),
      ),
    ).toEqual([true, true]);
    expect(
      panels.map((p) => p?.querySelector("[data-copy-source]")?.textContent),
    ).toEqual(["npm install @koopla/sdk", "pnpm add @koopla/sdk"]);
    expect(f.querySelectorAll("pre")).toHaveLength(2);
  });

  it("need two titled blocks", async () => {
    await expect(
      renderCodeTabs([{ lang: "sh", title: "npm", code: "x" }]),
    ).rejects.toThrow(/two or more/u);
    await expect(
      renderCodeTabs([
        { lang: "sh", title: "npm", code: "x" },
        { lang: "sh", code: "y" },
      ]),
    ).rejects.toThrow(/title/u);
  });
});
