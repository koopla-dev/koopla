// .astro files have no <style> blocks, and a style attribute sets only
// custom properties: every other value goes through a token utility or
// the theme layer (ADR-0027 §4).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "src");

function astroFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return astroFiles(path);
    return entry.name.endsWith(".astro") ? [path] : [];
  });
}

const files = astroFiles(src).map((path) => ({
  name: relative(src, path),
  text: readFileSync(path, "utf8"),
}));

/** The declarations a style attribute sets, from its literal or template. */
function styleDeclarations(text: string): string[] {
  const values = [...text.matchAll(/\bstyle=(?:"([^"]*)"|\{`([^`]*)`\})/g)].map(
    (m) => m[1] ?? m[2] ?? "",
  );
  return values.flatMap((value) =>
    value
      .replace(/\$\{[^}]*\}/g, "x")
      .split(";")
      .map((d) => d.trim())
      .filter((d) => d !== ""),
  );
}

describe("the site's source", () => {
  it("has .astro files to check", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files)("$name has no <style> block", ({ text }) => {
    expect(text).not.toMatch(/<style[\s>]/);
  });

  it.each(files)("$name sets only custom properties in style", ({ text }) => {
    for (const declaration of styleDeclarations(text)) {
      expect(declaration).toMatch(/^--[\w-]+\s*:/);
    }
    expect(text).not.toMatch(/\bstyle=\{(?!`)/);
  });

  it("catches a style that sets a property", () => {
    expect(styleDeclarations('<p style="color: red">')).toEqual(["color: red"]);
    expect(styleDeclarations("<p style={`--a: ${b}; margin: 0`}>")).toEqual([
      "--a: x",
      "margin: 0",
    ]);
  });
});
