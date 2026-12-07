// tokens.light.json is not from the canvas, so instead of canvas values this
// checks that it covers every themed colour and that the contrast pairs pass
// in both themes (ADR-0008 §7). WCAG 2.1 contrast, with no dependency.
import { describe, expect, it } from "vitest";
import {
  aliasOf,
  baseFile,
  lightFile,
  readTokens,
  theme,
  type Theme,
} from "../scripts/tokens.ts";

const THEMED = [
  "color.bg.",
  "color.border.",
  "color.text.",
  "color.accent.",
  "color.status.",
];

function luminance(hex: string): number {
  const match = /^#([0-9A-F]{6})$/i.exec(hex);
  if (!match?.[1]) throw new Error(`${hex} is not an opaque #RRGGBB colour`);
  const channel = (i: number) => {
    const c = parseInt(match[1]?.slice(i, i + 2) ?? "", 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** The WCAG 2.1 contrast ratio of two colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = 4.5;
const NON_TEXT = 3; // focus rings, state dots and field borders (WCAG 1.4.11)

/**
 * Pairs that must contrast in both themes: a foreground on each background
 * it sits on. Starts with the shell spec's §5; pages add their own.
 */
const SHELL_BACKGROUNDS = [
  "bg.canvas",
  "bg.sidebar",
  "bg.surface",
  "bg.hover",
  "bg.selected",
  "bg.danger-subtle",
];
const PAIRS: {
  fg: string;
  on: string[];
  min: number;
  use: string;
  /** Only in these themes. The site is dark only (ADR-0027 §4). */
  themes?: Theme[];
}[] = [
  { fg: "text.primary", on: SHELL_BACKGROUNDS, min: TEXT, use: "text" },
  { fg: "text.secondary", on: SHELL_BACKGROUNDS, min: TEXT, use: "text" },
  { fg: "text.muted", on: SHELL_BACKGROUNDS, min: TEXT, use: "text" },
  { fg: "text.subtle", on: SHELL_BACKGROUNDS, min: TEXT, use: "text" },
  { fg: "accent.fg", on: SHELL_BACKGROUNDS, min: TEXT, use: "text" },
  { fg: "status.danger", on: SHELL_BACKGROUNDS, min: TEXT, use: "text" },
  { fg: "status.warning", on: SHELL_BACKGROUNDS, min: TEXT, use: "text" },
  {
    fg: "accent.fg",
    on: ["bg.raised"],
    min: TEXT,
    use: "links in the Rules page's popovers and panels (BORG-412 §14)",
  },
  {
    fg: "text.muted",
    on: ["bg.raised"],
    min: TEXT,
    use: "notes in the Rules page's popovers and panels (BORG-412 §14)",
  },
  {
    fg: "text.primary",
    on: ["bg.accent-selected", "bg.accent-subtle"],
    min: TEXT,
    use: "the landing page's pressed app chip and its production card (site-landing.md §15)",
    themes: ["dark"],
  },
  {
    fg: "text.muted",
    on: ["bg.accent-selected"],
    min: TEXT,
    use: "a pressed app chip's kind (site-landing.md §5.3)",
    themes: ["dark"],
  },
  {
    fg: "accent.default",
    on: ["bg.accent-subtle"],
    min: TEXT,
    use: "the landing page's production card (site-landing.md §15)",
    themes: ["dark"],
  },
  {
    fg: "text.on-accent",
    on: ["accent.default"],
    min: TEXT,
    use: "text on the accent fill",
  },
  {
    fg: "text.on-accent",
    on: ["status.danger-fill"],
    min: TEXT,
    use: "text on a destructive button (BORG-438 §3), and the site's pressed Breaking chip (site-docs.md §14)",
  },
  {
    fg: "accent.fg",
    on: ["bg.canvas", "bg.surface"],
    min: NON_TEXT,
    use: "focus ring",
  },
  {
    fg: "text.subtle",
    on: ["bg.surface", "bg.control"],
    min: NON_TEXT,
    use: "state dot",
  },
  {
    fg: "border.field",
    on: ["bg.canvas", "bg.surface", "bg.raised"],
    min: NON_TEXT,
    use: "field boundary, and Contracts' version dots",
  },
  {
    fg: "text.secondary",
    on: ["bg.hover"],
    min: TEXT,
    use: "a neutral diff line (dashboard-contracts.md §11)",
  },
  {
    fg: "bg.surface",
    on: ["text.primary"],
    min: TEXT,
    use: "Contracts' pinned button: text.on-accent there is 1:1 in light (dashboard-contracts.md §7.1)",
  },
  {
    fg: "text.primary",
    on: ["bg.control"],
    min: TEXT,
    use: "the site's RFC 2119 keyword badge and selected code tab (site-docs.md §14)",
  },
  {
    fg: "text.secondary",
    on: ["bg.accent-subtle"],
    min: TEXT,
    use: "the site's tip callout (site-docs.md §14)",
  },
  {
    fg: "text.subtle",
    on: ["bg.raised"],
    min: TEXT,
    use: "the site's search placeholder, group labels and footer (site-docs.md §14)",
  },
];

/**
 * Pairs on a tint: a colour at an opacity token over a background, as the
 * Contracts page draws its marks and diff lines (dashboard-contracts.md
 * §11).
 */
const TINTED: {
  fg: string;
  tint: string;
  opacity: string;
  over: string;
  min: number;
  use: string;
}[] = [
  ...["status.warning"].map((fg) => ({
    fg,
    tint: "status.warning",
    opacity: "26",
    over: "bg.surface",
    min: TEXT,
    use: "the breaking mark",
  })),
  ...["text.primary", "status.danger"].map((fg) => ({
    fg,
    tint: "status.danger",
    opacity: "14",
    over: "bg.surface",
    min: TEXT,
    use: "a breaking diff line",
  })),
  ...["text.primary", "accent.fg"].map((fg) => ({
    fg,
    tint: "accent.default",
    opacity: "12",
    over: "bg.surface",
    min: TEXT,
    use: "a safe diff line",
  })),
  // The site's pills and badges (site-docs.md §14).
  ...["bg.canvas", "bg.danger-subtle"].map((over) => ({
    fg: "status.danger",
    tint: "status.danger",
    opacity: "22",
    over,
    min: TEXT,
    use: "the site's breaking badge and pill",
  })),
  {
    fg: "accent.fg",
    tint: "accent.default",
    opacity: "1F",
    over: "bg.canvas",
    min: TEXT,
    use: "the site's safe · minor badge",
  },
  {
    fg: "status.warning",
    tint: "status.warning",
    opacity: "22",
    over: "bg.canvas",
    min: TEXT,
    use: "the site's Draft and Warning pills",
  },
];

/** A colour at alpha over an opaque background, as #RRGGBB. */
export function over(fg: string, alpha: number, bg: string): string {
  const rgb = (hex: string) =>
    [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [f, b] = [rgb(fg), rgb(bg)];
  return `#${f
    .map((c, i) => Math.round(alpha * c + (1 - alpha) * (b[i] ?? 0)))
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("")}`;
}

const themes: Theme[] = ["dark", "light"];

describe("tokens.light.json", () => {
  const base = readTokens(baseFile);
  const light = readTokens(lightFile);

  it("overrides only tokens.json paths, with the same $type", () => {
    for (const o of light) {
      const b = base.find((t) => t.path === o.path);
      expect(b, `${o.path} is not in tokens.json`).toBeDefined();
      expect(o.type, o.path).toBe(b?.type);
    }
  });

  it("gives every themed colour that isn't an alias a light value", () => {
    const overridden = new Set(light.map((t) => t.path));
    const missing = base
      .filter(
        (t) => t.type === "color" && THEMED.some((p) => t.path.startsWith(p)),
      )
      .filter((t) => aliasOf(t.value) === undefined)
      .filter((t) => !overridden.has(t.path))
      .map((t) => t.path);
    expect(missing).toEqual([]);
  });

  it("themes only colours and the colour inside shadows", () => {
    const other = light.filter(
      (t) => t.type !== "color" && t.type !== "shadow",
    );
    expect(other.map((t) => t.path)).toEqual([]);
  });

  it.each(themes)("resolves every alias in the %s theme", (name) => {
    expect(() => theme(name)).not.toThrow();
  });
});

describe.each(themes)("contrast in the %s theme", (name) => {
  const { values } = theme(name);
  const colour = (path: string) => String(values.get(`color.${path}`));

  for (const pair of PAIRS.filter((p) => p.themes?.includes(name) ?? true)) {
    for (const bg of pair.on) {
      it(`${pair.fg} on ${bg} (${pair.use}) is at least ${String(pair.min)}:1`, () => {
        const ratio = contrast(colour(pair.fg), colour(bg));
        expect(ratio).toBeGreaterThanOrEqual(pair.min);
      });
    }
  }

  for (const pair of TINTED) {
    it(`${pair.fg} on ${pair.tint} at opacity.${pair.opacity} over ${pair.over} (${pair.use}) is at least ${String(pair.min)}:1`, () => {
      const alpha = Number(values.get(`opacity.${pair.opacity}`));
      const bg = over(colour(pair.tint), alpha, colour(pair.over));
      expect(contrast(colour(pair.fg), bg)).toBeGreaterThanOrEqual(pair.min);
    });
  }
});

describe("over()", () => {
  it("blends a colour over another", () => {
    expect(over("#FFFFFF", 0, "#000000")).toBe("#000000");
    expect(over("#FFFFFF", 1, "#000000")).toBe("#ffffff");
    expect(over("#FF0000", 0.5, "#000000")).toBe("#800000");
  });
});

describe("contrast()", () => {
  it("matches WCAG's extremes", () => {
    expect(contrast("#FFFFFF", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBeCloseTo(1, 5);
  });
});
