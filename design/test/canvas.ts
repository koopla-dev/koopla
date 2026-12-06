// Reads the exported canvas in design/source and pulls style values out of
// its artboards, so the tests can compare them with tokens.json.
import { readFileSync } from "node:fs";

export interface Board {
  w: number;
  h: number;
  title: string;
}

interface CanvasFile {
  order: string[];
  boards: Record<string, Board>;
}

const sourceDir = new URL("../source/", import.meta.url);

export const canvas = JSON.parse(
  readFileSync(new URL("canvas.json", sourceDir), "utf8"),
) as CanvasFile;

// The artboard markup and component code. The data-props attribute is left
// out: it lists the canvas editor's alternative accent colours, which are
// not part of the design.
export const artboards: ReadonlyMap<string, string> = new Map(
  canvas.order.map((file) => [
    file,
    readFileSync(new URL(file, sourceDir), "utf8").replace(
      /data-props='[^']*'/g,
      "",
    ),
  ]),
);

const allText = [...artboards.values()].join("\n");

function matches(pattern: RegExp): string[] {
  return [...allText.matchAll(pattern)].map((match) => match[1] ?? "");
}

// Values that scale with a container (cqw) or come from a template
// expression ({{…}}) belong to a component's own layout, not to the scale.
function isScaleValue(value: string): boolean {
  return !value.includes("cqw") && !value.includes("{{");
}

/** Every value of a CSS property, as written. */
export function cssValues(property: string): string[] {
  return matches(new RegExp(`(?<![-\\w])${property}\\s*:\\s*([^;"}]+)`, "g"))
    .map((value) => value.replace(/\s*!important$/, "").trim())
    .filter(isScaleValue);
}

/** Every px number in the values of the given CSS properties. */
export function pxValues(properties: string[]): Set<number> {
  const out = new Set<number>();
  for (const property of properties) {
    for (const value of cssValues(property)) {
      for (const [, n] of value.matchAll(/(-?\d*\.?\d+)px/g)) {
        const abs = Math.abs(Number(n));
        if (abs !== 0) out.add(abs);
      }
    }
  }
  return out;
}

/** Every colour on the canvas as #RRGGBB, without its alpha. */
export function colours(): Set<string> {
  const out = new Set<string>();
  for (const [, hex] of allText.matchAll(
    /#([0-9a-f]{6})(?:[0-9a-f]{2})?\b/gi,
  )) {
    out.add(`#${(hex ?? "").toUpperCase()}`);
  }
  for (const [, short] of allText.matchAll(/#([0-9a-f]{3})\b/gi)) {
    const [r = "", g = "", b = ""] = (short ?? "").toUpperCase();
    out.add(`#${r}${r}${g}${g}${b}${b}`);
  }
  return out;
}

/**
 * Every two-digit hex alpha the canvas puts on a colour: written as
 * #RRGGBBAA, or appended in code (`A + '55'`, `{{accent}}66`).
 */
export function alphas(): Set<string> {
  const found = [
    ...matches(/#[0-9a-f]{6}([0-9a-f]{2})\b/gi),
    ...matches(/\+\s*'([0-9a-f]{2})'/gi),
    ...matches(/\}\}([0-9a-f]{2})\b/gi),
  ];
  return new Set(found.map((alpha) => alpha.toUpperCase()));
}

/** Every transition duration, in ms. */
export function transitionDurations(): Set<number> {
  const out = new Set<number>();
  for (const value of cssValues("transition")) {
    for (const [, n, unit] of value.matchAll(/(?<![\w.])(\d*\.?\d+)(m?s)\b/g)) {
      out.add(unit === "ms" ? Number(n) : Math.round(Number(n) * 1000));
    }
  }
  return out;
}

/** Every cubic-bezier() easing, as its four numbers. */
export function easings(): Set<string> {
  return new Set(
    matches(/cubic-bezier\(([^)]*)\)/g).map((args) =>
      args
        .split(",")
        .map((n) => String(Number(n)))
        .join(","),
    ),
  );
}

/**
 * Normalises a CSS box-shadow so equal shadows compare equal: `0px` becomes
 * `0`, and a layer without a spread gets an explicit `0`.
 */
export function normaliseShadow(shadow: string): string {
  return shadow
    .split(",")
    .map((layer) => {
      const parts = layer
        .trim()
        .toUpperCase()
        .split(/\s+/)
        .map((part) => (part === "0PX" ? "0" : part));
      const colour = parts.pop() ?? "";
      while (parts.length < 4) parts.push("0");
      return [...parts, colour].join(" ");
    })
    .join(", ");
}

/** Every box-shadow, including the ones inside @keyframes. */
export function shadows(): Set<string> {
  return new Set(cssValues("box-shadow").map(normaliseShadow));
}
