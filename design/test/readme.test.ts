// The README's images and captured blocks (design/specs/readme.md §2.1, §4.3):
// the SVGs are current with the transcript and the tokens, within their size
// and time budgets, and the README's rule and koopla test blocks are the
// rule file and the demo's last scene, so none of them can drift.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generate, readmeDir, readTranscript } from "../scripts/readme.ts";
import { parseAnsi, stripAnsi } from "../scripts/readme/ansi.ts";
import {
  DEMO_ALT,
  demoSeconds,
  MAX_COLUMNS,
  MAX_ROWS,
  rowsOf,
} from "../scripts/readme/demo.ts";
import { HERO_ALT, HERO_MOTION_SECONDS } from "../scripts/readme/hero.ts";

const repo = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), "utf8");
const readme = read("README.md");
const committed = (name: string) =>
  readFileSync(new URL(name, readmeDir), "utf8");

const KB = 1024;
const BUDGET: Record<string, number> = {
  "hero-dark.svg": 25 * KB,
  "hero-light.svg": 25 * KB,
  "demo-dark.svg": 80 * KB,
  "demo-light.svg": 80 * KB,
};

/** The body of the README's first fenced block in a language. */
function fenced(language: string): string {
  const match = new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\\n\`\`\``, "u")
    .exec(readme)
    ?.at(1);
  if (match === undefined)
    throw new Error(`README.md has no ${language} block`);
  return match;
}

describe("the README's images", () => {
  it("are current with the transcript and the tokens", async () => {
    const images = await generate();
    for (const [name, svg] of Object.entries(images)) {
      expect(
        committed(name),
        `${name}: run pnpm --filter @koopla/design readme`,
      ).toBe(svg);
    }
  });

  it("stay within their size budgets", () => {
    let total = 0;
    for (const [name, budget] of Object.entries(BUDGET)) {
      const size = Buffer.byteLength(committed(name));
      expect(size, name).toBeLessThanOrEqual(budget);
      total += size;
    }
    expect(total).toBeLessThanOrEqual(200 * KB);
  });

  it("stop moving: the hero's dots within 5 s, the demo within 20 s", async () => {
    expect(HERO_MOTION_SECONDS).toBeLessThan(5);
    expect(demoSeconds(await readTranscript())).toBeLessThanOrEqual(20);
  });

  it("show their last frame with reduced motion", () => {
    for (const name of Object.keys(BUDGET)) {
      expect(committed(name), name).toContain(
        "@media (prefers-reduced-motion:reduce){*{animation:none!important}}",
      );
    }
  });

  it("fit each scene in the window: 80 columns and 22 rows", async () => {
    for (const scene of (await readTranscript()).scenes) {
      const rows = rowsOf(scene);
      expect(rows.length, scene.command).toBeLessThanOrEqual(MAX_ROWS);
      for (const row of rows) {
        const width = Array.from(row.map((r) => r.text).join("")).length;
        expect(width, scene.command).toBeLessThanOrEqual(MAX_COLUMNS);
      }
    }
  });
});

describe("README.md", () => {
  it("shows each image for both themes, with its alt text", () => {
    for (const image of ["hero", "demo"]) {
      expect(readme).toContain(`srcset=".github/readme/${image}-dark.svg"`);
      expect(readme).toContain(`src=".github/readme/${image}-light.svg"`);
    }
    expect(readme).toContain(`alt="${HERO_ALT}"`);
    expect(readme).toContain(`alt="${DEMO_ALT}"`);
  });

  it("shows the example's rule as the file has it, from its rule: line", () => {
    const file = read("examples/rules/invoice-on-order.yaml");
    expect(fenced("yaml")).toBe(file.slice(file.indexOf("rule:")).trimEnd());
  });

  it("shows koopla test's output as the demo's last scene prints it", async () => {
    const last = (await readTranscript()).scenes.at(-1);
    expect(last?.command).toBe("npx koopla test");
    expect(fenced("text")).toBe(
      stripAnsi(last?.output ?? "").replace(/^\n+|\n+$/gu, ""),
    );
  });
});

describe("parseAnsi", () => {
  it("splits a line into runs by colour and weight", () => {
    expect(parseAnsi("\u001b[32m✓\u001b[0m Read \u001b[1m1\u001b[0m")).toEqual([
      [
        { text: "✓", role: "green", bold: false },
        { text: " Read ", role: "default", bold: false },
        { text: "1", role: "default", bold: true },
      ],
    ]);
  });

  it("reads git's bare reset", () => {
    expect(parseAnsi("\u001b[31m-x\u001b[m y")).toEqual([
      [
        { text: "-x", role: "red", bold: false },
        { text: " y", role: "default", bold: false },
      ],
    ]);
  });

  it("refuses a code it doesn't know, rather than drop its colour", () => {
    expect(() => parseAnsi("\u001b[35mmagenta")).toThrow(
      /Unknown SGR code 35/u,
    );
    expect(() => parseAnsi("\u001b[2Kcleared")).toThrow(/Unknown escape/u);
  });
});
