// Geist and Geist Mono for the README's SVGs (design/specs/readme.md §3,
// §4.3). An SVG shown through <img> loads nothing from outside itself, so
// each one embeds a WOFF2 subset of only the glyphs it uses, from the same
// @fontsource packages the dashboard uses. It also measures text, for the
// hero's panel and the demo's columns.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Blob, Buffer as HbBuffer, Face, Font, shape } from "harfbuzzjs";
import subsetFont from "subset-font";

export type Family = "geist" | "geist-mono";

const require = createRequire(import.meta.url);

/** Fontsource splits each weight into files by script, as unicode.json lists them. */
function scriptsOf(family: Family): string[] {
  const pkg = require.resolve(`@fontsource/${family}/package.json`);
  const unicode = require(join(dirname(pkg), "unicode.json")) as Record<
    string,
    string
  >;
  return Object.keys(unicode);
}

function fileOf(family: Family, script: string, weight: number): string {
  const pkg = require.resolve(`@fontsource/${family}/package.json`);
  return join(
    dirname(pkg),
    "files",
    `${family}-${script}-${String(weight)}-normal.woff2`,
  );
}

/** The code points a font covers. */
function coverage(sfnt: Uint8Array): Set<number> {
  return new Set(new Face(new Blob(sfnt), 0).collectUnicodes());
}

const hex = (cp: number) => `U+${cp.toString(16).toUpperCase()}`;

/**
 * @font-face rules that embed one weight of a family, subset to text, and
 * the code points they cover: a glyph outside them falls back to the next
 * family in the stack.
 */
export async function embed(
  family: Family,
  name: string,
  weight: number,
  text: string,
): Promise<{ css: string; covered: Set<number> }> {
  const rules: string[] = [];
  const covered = new Set<number>();
  const wanted = [...new Set(text)].filter((c) => c.trim() !== "").join("");
  for (const script of scriptsOf(family)) {
    const source = await readFile(fileOf(family, script, weight));
    const sfnt = await subsetFont(source, wanted, { targetFormat: "truetype" });
    const points = [...coverage(sfnt)].filter((cp) => !covered.has(cp));
    if (points.length === 0) continue;
    points.sort((a, b) => a - b);
    for (const cp of points) covered.add(cp);
    const only = String.fromCodePoint(...points);
    const woff2 = await subsetFont(source, only, { targetFormat: "woff2" });
    rules.push(
      `@font-face{font-family:"${name}";font-weight:${String(weight)};` +
        `src:url(data:font/woff2;base64,${woff2.toString("base64")}) format("woff2");` +
        `unicode-range:${points.map(hex).join(",")}}`,
    );
  }
  return { css: rules.join(""), covered };
}

/**
 * The width of text in px, set in one weight of a family at a size, with
 * letter spacing in px added after each character.
 */
export async function measure(
  family: Family,
  weight: number,
  size: number,
  text: string,
  letterSpacing = 0,
): Promise<number> {
  const source = await readFile(fileOf(family, "latin", weight));
  const sfnt = await subsetFont(source, text, { targetFormat: "truetype" });
  const face = new Face(new Blob(sfnt), 0);
  const font = new Font(face);
  const buffer = new HbBuffer();
  buffer.addText(text);
  buffer.guessSegmentProperties();
  shape(font, buffer);
  const units = buffer
    .getGlyphPositions()
    .reduce((sum, p) => sum + p.xAdvance, 0);
  return (units / face.upem) * size + letterSpacing * Array.from(text).length;
}
