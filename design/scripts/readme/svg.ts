// What both README SVGs share: the document, escaping, the font stacks from
// the tokens, and the reduced-motion rule (design/specs/readme.md §3, §4).
import { theme } from "../tokens.ts";

/** Escapes text for SVG content and attributes. */
export function esc(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** A CSS font stack from font.family.sans or font.family.mono. */
export function fontStack(kind: "sans" | "mono", extra: string[] = []) {
  const value = theme("dark").values.get(`font.family.${kind}`);
  if (!Array.isArray(value)) {
    throw new Error(`font.family.${kind} isn't a list of families`);
  }
  const families = [...(value as string[])];
  // Fallbacks the token lacks go before its generic family.
  families.splice(families.length - 1, 0, ...extra);
  return [...new Set(families)]
    .map((f) => (/^[a-z-]+$/u.test(f) ? f : `"${f}"`))
    .join(",");
}

/**
 * With reduced motion nothing animates, and every element shows its static
 * style, which each SVG makes its last frame.
 */
export const REDUCED_MOTION =
  "@media (prefers-reduced-motion:reduce){*{animation:none!important}}";

export function svgDocument(d: {
  width: number;
  height: number;
  title: string;
  style: string;
  body: string;
}): string {
  const w = String(d.width);
  const h = String(d.height);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(d.title)}">`,
    `<title>${esc(d.title)}</title>`,
    `<style>${d.style}</style>`,
    d.body,
    `</svg>`,
    "",
  ].join("\n");
}
