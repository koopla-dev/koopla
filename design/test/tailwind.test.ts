// tailwind.css is generated from both token files and committed (ADR-0008 §7).
// These tests fail when it is stale, or when a token stops compiling to a
// Tailwind utility.
import { readFileSync } from "node:fs";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";
import { generate, utilityFor } from "../scripts/tailwind.ts";
import { readTokens, baseFile } from "../scripts/tokens.ts";

const committed = readFileSync(
  new URL("../tailwind.css", import.meta.url),
  "utf8",
);

async function build(candidates: string[]): Promise<string> {
  const compiler = await compile(`${committed}\n@tailwind utilities;`);
  return compiler.build(candidates);
}

describe("tailwind.css", () => {
  it("is not stale", async () => {
    expect(committed, "run pnpm --filter @koopla/design generate").toBe(
      await generate(),
    );
  });

  it("starts by removing Tailwind's own theme", () => {
    expect(committed).toMatch(/@theme \{\n {2}--\*: initial;\n/);
  });

  it("gives a themed colour both values, light first", () => {
    expect(committed).toContain(
      "--color-bg-surface: light-dark(#ffffff, #0e1014);",
    );
    expect(committed).toContain(
      "--color-accent-fg: light-dark(#3e6a08, #c5f26b);",
    );
    // An alias follows its target in each theme.
    expect(committed).toContain(
      "--color-border-row: light-dark(#eceef2, #1a1d23);",
    );
    // Not themed: emitted as it is.
    expect(committed).toContain("--color-base-black: #000000;");
  });
});

describe("every token compiles to a utility", () => {
  const cases = readTokens(baseFile)
    .map((t) => [t.path, utilityFor(t.path)] as const)
    .filter((c): c is readonly [string, string] => c[1] !== undefined);

  it("has a utility for every token", () => {
    expect(cases.length).toBe(readTokens(baseFile).length);
  });

  it.each(cases)("%s → %s", async (_path, utility) => {
    const css = await build([utility]);
    expect(css, `${utility} produced no CSS`).toContain(
      `.${utility.replace(/[/.]/g, (c) => `\\${c}`)}`,
    );
  });

  it("maps opacity modifiers to the canvas's alpha", async () => {
    const css = await build(["bg-base-black/AA", "opacity-40"]);
    expect(css).toContain("var(--color-base-black) var(--opacity-AA)");
    expect(css).toContain("opacity: var(--opacity-40)");
  });

  it("has no Tailwind default left", async () => {
    expect(
      await build(["p-4.5", "text-red-500", "bg-white", "rounded-lg"]),
    ).not.toMatch(/\.(p-4|text-red|bg-white|rounded-lg)/);
  });
});
