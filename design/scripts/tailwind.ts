// Generates tailwind.css, the Tailwind 4 @theme for both themes, from
// tokens.json and tokens.light.json (ADR-0008 §7). The output is committed,
// and test/tailwind.test.ts fails when it is stale. Run it with
// `pnpm --filter @koopla/design generate`.
import { writeFile } from "node:fs/promises";
import { format, resolveConfig } from "prettier";
import { theme } from "./tokens.ts";

const output = new URL("../tailwind.css", import.meta.url);

/**
 * Each token kind: its path prefix, its Tailwind variable namespace, and one
 * utility that uses it. A variable is the token's path under the namespace,
 * so every class maps back to exactly one token.
 */
const KINDS: { prefix: string; variable: string; utility: string }[] = [
  { prefix: "color.", variable: "--color-", utility: "bg-" },
  { prefix: "opacity.", variable: "--opacity-", utility: "opacity-" },
  { prefix: "font.family.", variable: "--font-", utility: "font-" },
  { prefix: "font.weight.", variable: "--font-weight-", utility: "font-" },
  { prefix: "font.size.", variable: "--text-", utility: "text-" },
  {
    prefix: "font.display.",
    variable: "--text-display-",
    utility: "text-display-",
  },
  { prefix: "font.line-height.", variable: "--leading-", utility: "leading-" },
  {
    prefix: "font.letter-spacing.",
    variable: "--tracking-",
    utility: "tracking-",
  },
  { prefix: "spacing.", variable: "--spacing-", utility: "p-" },
  { prefix: "radius.", variable: "--radius-", utility: "rounded-" },
  { prefix: "shadow.", variable: "--shadow-", utility: "shadow-" },
  { prefix: "motion.easing.", variable: "--ease-", utility: "ease-" },
  { prefix: "motion.duration.", variable: "--duration-", utility: "duration-" },
];

const kindOf = (path: string) => KINDS.find((k) => path.startsWith(k.prefix));

/** The key of a token under its kind: `color.bg.surface` → `bg-surface`. */
const keyOf = (path: string, prefix: string) =>
  path.slice(prefix.length).replaceAll(".", "-");

/** One utility class that uses the token, such as `bg-bg-surface`. */
export function utilityFor(path: string): string | undefined {
  const kind = kindOf(path);
  return kind && `${kind.utility}${keyOf(path, kind.prefix)}`;
}

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "system-ui",
  "ui-monospace",
  "ui-sans-serif",
]);

interface ShadowLayer {
  offsetX: string;
  offsetY: string;
  blur: string;
  spread: string;
  color: string;
}

const layers = (v: unknown) => (Array.isArray(v) ? v : [v]) as ShadowLayer[];

/** The CSS for one value, given its value in each theme. */
function css(type: string, dark: unknown, light: unknown): string {
  const themed = (d: string, l: string) =>
    d === l ? d : `light-dark(${l}, ${d})`;
  switch (type) {
    case "color":
      return themed(String(dark), String(light));
    case "shadow": {
      const lightLayers = layers(light);
      return layers(dark)
        .map((d, i) => {
          const l = lightLayers[i] ?? d;
          return `${d.offsetX} ${d.offsetY} ${d.blur} ${d.spread} ${themed(d.color, l.color)}`;
        })
        .join(", ");
    }
    case "fontFamily":
      return (dark as string[])
        .map((f) => (GENERIC_FAMILIES.has(f) ? f : `"${f}"`))
        .join(", ");
    case "cubicBezier":
      return `cubic-bezier(${(dark as number[]).join(", ")})`;
    default:
      return String(dark);
  }
}

/** An opacity token's value as a percentage, so it works in color-mix(). */
const percent = (v: unknown) => `${String(Math.round(Number(v) * 1000) / 10)}%`;

/** Generates tailwind.css. */
export async function generate(): Promise<string> {
  const dark = theme("dark");
  const light = theme("light");

  const lines = dark.tokens.flatMap((token) => {
    const kind = kindOf(token.path);
    if (!kind) return [];
    const d = dark.values.get(token.path);
    const value =
      kind.prefix === "opacity."
        ? percent(d)
        : css(token.type, d, light.values.get(token.path));
    return [`  ${kind.variable}${keyOf(token.path, kind.prefix)}: ${value};`];
  });

  const source = [
    "/* Generated from tokens.json and tokens.light.json by scripts/tailwind.ts.",
    " * Do not edit: change the tokens and run `pnpm --filter @koopla/design generate`.",
    " * Themed colours are light-dark(<light>, <dark>): set color-scheme to choose. */",
    "@theme {",
    "  --*: initial;",
    ...lines,
    "}",
    "",
  ].join("\n");
  const config = await resolveConfig(output);
  return format(source, { ...config, filepath: output.pathname });
}

if (import.meta.main) {
  await writeFile(output, await generate());
}
