// tokens.json must hold exactly the values the canvas uses: every value on an
// artboard has a token, and no token holds a value the canvas does not use.
import { describe, expect, it } from "vitest";
import {
  alphas,
  colours,
  cssValues,
  easings,
  normaliseShadow,
  pxValues,
  shadows,
  transitionDurations,
} from "./canvas.js";
import {
  aliasTarget,
  isAlias,
  resolve,
  tokens,
  valuesUnder,
  type Token,
} from "./tokens.js";

const TYPES = new Set([
  "color",
  "number",
  "dimension",
  "fontFamily",
  "fontWeight",
  "shadow",
  "duration",
  "cubicBezier",
  "string",
]);

const sorted = <T>(values: Iterable<T>): T[] =>
  [...values].sort((a, b) =>
    typeof a === "number" && typeof b === "number"
      ? a - b
      : String(a).localeCompare(String(b)),
  );

function px(value: unknown): number {
  const match = /^(-?\d*\.?\d+)px$/.exec(String(value));
  if (!match) throw new Error(`${String(value)} is not a px dimension`);
  return Number(match[1]);
}

interface ShadowLayer {
  offsetX: string;
  offsetY: string;
  blur: string;
  spread: string;
  color: string;
}

function shadowCss(value: unknown): string {
  const layers = (Array.isArray(value) ? value : [value]) as ShadowLayer[];
  return normaliseShadow(
    layers
      .map((l) => `${l.offsetX} ${l.offsetY} ${l.blur} ${l.spread} ${l.color}`)
      .join(", "),
  );
}

describe("tokens.json format", () => {
  it.each(tokens.map((token) => [token.path, token] as const))(
    "%s has a known $type",
    (_path, token: Token) => {
      expect(TYPES).toContain(token.type);
    },
  );

  it("resolves every alias to a token of the same type", () => {
    for (const token of tokens.filter((t) => isAlias(t.value))) {
      const target = aliasTarget(token.value);
      expect(target, `${token.path} → ${String(token.value)}`).toBeDefined();
      expect(target?.type).toBe(token.type);
    }
  });
});

describe("tokens.json matches the canvas", () => {
  it("has a colour token for every colour, and only those", () => {
    const tokenColours = tokens
      .filter((token) => token.type === "color")
      .map((token) => String(resolve(token)));
    expect(sorted(new Set(tokenColours))).toEqual(sorted(colours()));
  });

  it("has an opacity token for every alpha the canvas puts on a colour", () => {
    const keys = tokens
      .filter((token) => token.path.startsWith("opacity."))
      .map((token) => token.path.slice("opacity.".length));
    expect(sorted(keys)).toEqual(sorted(alphas()));
    for (const token of tokens.filter((t) => t.path.startsWith("opacity."))) {
      const hex = token.path.slice("opacity.".length);
      expect(token.value).toBeCloseTo(parseInt(hex, 16) / 255, 3);
    }
  });

  it("has a font size token for every px font size", () => {
    const sizes = valuesUnder("font.size").map(px);
    const used = cssValues("font-size")
      .filter((v) => !v.startsWith("clamp("))
      .map(px);
    expect(sorted(sizes)).toEqual(sorted(new Set(used)));
  });

  it("has a display token for every fluid font size", () => {
    const fluid = cssValues("font-size").filter((v) => v.startsWith("clamp("));
    expect(sorted(valuesUnder("font.display"))).toEqual(sorted(new Set(fluid)));
  });

  it("has a weight token for every font weight", () => {
    const weights = cssValues("font-weight").map(Number);
    expect(sorted(valuesUnder("font.weight"))).toEqual(
      sorted(new Set(weights)),
    );
  });

  it("has a line-height token for every line height", () => {
    const heights = cssValues("line-height").map(Number);
    expect(sorted(valuesUnder("font.line-height"))).toEqual(
      sorted(new Set(heights)),
    );
  });

  it("has a letter-spacing token for every letter spacing", () => {
    const canonical = (v: unknown): string =>
      String(v).replace(/^(-?)\./, "$10.");
    const spacings = cssValues("letter-spacing").map(canonical);
    expect(sorted(valuesUnder("font.letter-spacing").map(canonical))).toEqual(
      sorted(new Set(spacings)),
    );
  });

  it("has a spacing token for every gap, padding and margin", () => {
    const used = pxValues([
      "gap",
      "row-gap",
      "column-gap",
      "padding(?:-(?:top|right|bottom|left))?",
      "margin(?:-(?:top|right|bottom|left))?",
    ]);
    expect(sorted(valuesUnder("spacing").map(px))).toEqual(sorted(used));
  });

  it("has a radius token for every border radius", () => {
    const used = new Set<string>();
    for (const value of cssValues("border-radius")) {
      for (const part of value.split(/\s+/)) {
        if (part !== "0") used.add(part);
      }
    }
    expect(sorted(valuesUnder("radius").map(String))).toEqual(sorted(used));
  });

  it("has a shadow token for every box shadow, and only those", () => {
    const tokenShadows = valuesUnder("shadow").map(shadowCss);
    expect(sorted(tokenShadows)).toEqual(sorted(shadows()));
  });

  it("has a duration token for every transition duration", () => {
    const durations = valuesUnder("motion.duration").map((v) =>
      Number(String(v).replace(/ms$/, "")),
    );
    expect(sorted(durations)).toEqual(sorted(transitionDurations()));
  });

  it("has an easing token for every cubic-bezier easing", () => {
    const tokenEasings = valuesUnder("motion.easing").map((v) =>
      (v as number[]).map(String).join(","),
    );
    expect(sorted(tokenEasings)).toEqual(sorted(easings()));
  });
});
