// The README's hero: the Repo artboard's hero card as one SVG per theme
// (design/specs/readme.md §3, source/Repo.dc.html). Its dots run as on the
// board but stop within 5 s, and reduced motion shows none.
import type { Theme } from "../tokens.ts";
import { embed, measure } from "./fonts.ts";
import { GRID_OPACITY, paletteOf } from "./palette.ts";
import { esc, fontStack, REDUCED_MOTION, svgDocument } from "./svg.ts";

export const HERO_ALT =
  "Koopla. Your apps describe themselves. You decide what runs.";

const WORDMARK = "koopla";
const TAGLINE = "Your apps describe themselves. You decide what runs.";

// The board's geometry, in px.
const WIDTH = 860;
const HEIGHT = 258;
const RADIUS = 14;
const GRID = 32;
const PANEL = { padX: 28, padY: 18, radius: 18, gap: 12 } as const;
const LOGO = { width: 64, height: 46 } as const;
const WORD = { size: 34, weight: 600, tracking: -0.03, line: 41 } as const;
const TAG = { size: 15, weight: 400, line: 23 } as const;

/** The four wires on the board's 600 × 120 viewBox. */
const WIRES = [
  "M0 30 C 150 30, 170 60, 300 60",
  "M0 90 C 150 90, 170 60, 300 60",
  "M300 60 C 430 60, 450 30, 600 30",
  "M300 60 C 430 60, 450 90, 600 90",
];

/**
 * Each dot's run, from the board's flow animations: duration, delay and how
 * many times it runs, so the last one has stopped by 5 s (WCAG 2.2.2).
 */
const DOTS = [
  { duration: 2.4, delay: 0, runs: 2 },
  { duration: 2.9, delay: 0.6, runs: 1 },
  { duration: 2.6, delay: 0.3, runs: 1 },
  { duration: 3.1, delay: 0.9, runs: 1 },
] as const;

/** When the last dot stops, in seconds: tests hold it under 5. */
export const HERO_MOTION_SECONDS = Math.max(
  ...DOTS.map((d) => d.delay + d.duration * d.runs),
);

export async function hero(name: Theme): Promise<string> {
  const p = paletteOf(name);
  const sans = fontStack("sans");
  const word = await embed("geist", "Geist", WORD.weight, WORDMARK);
  const tag = await embed("geist", "Geist", TAG.weight, TAGLINE);

  const tracking = WORD.size * WORD.tracking;
  const textWidth = Math.max(
    await measure("geist", WORD.weight, WORD.size, WORDMARK, tracking),
    await measure("geist", TAG.weight, TAG.size, TAGLINE),
    LOGO.width,
  );
  const panelW = Math.ceil(textWidth) + PANEL.padX * 2;
  const panelH =
    PANEL.padY * 2 + LOGO.height + PANEL.gap * 2 + WORD.line + TAG.line;
  const panelX = (WIDTH - panelW) / 2;
  const panelY = (HEIGHT - panelH) / 2;
  const logoY = panelY + PANEL.padY;
  const wordMid = logoY + LOGO.height + PANEL.gap + WORD.line / 2;
  const tagMid = wordMid + WORD.line / 2 + PANEL.gap + TAG.line / 2;
  const cx = WIDTH / 2;

  const style = [
    word.css,
    tag.css,
    `text{font-family:${sans};text-anchor:middle;dominant-baseline:central}`,
    `.w{font-size:${String(WORD.size)}px;font-weight:${String(WORD.weight)};letter-spacing:${String(WORD.tracking)}em;fill:${p.primary}}`,
    `.t{font-size:${String(TAG.size)}px;font-weight:${String(TAG.weight)};fill:${p.muted}}`,
    `.d{fill:none;stroke:${p.accent};stroke-width:2;stroke-linecap:round;stroke-dasharray:6 220;opacity:0}`,
    `@keyframes flow{from{stroke-dashoffset:0;opacity:1}to{stroke-dashoffset:-226;opacity:1}}`,
    ...DOTS.map(
      (d, i) =>
        `.d${String(i)}{animation:flow ${String(d.duration)}s linear ${String(d.delay)}s ${String(d.runs)}}`,
    ),
    REDUCED_MOTION,
  ].join("");

  const wires = WIRES.map(
    (d) => `<path d="${d}" fill="none" stroke="${p.wire}" stroke-width="1.5"/>`,
  ).join("");
  const dots = WIRES.map(
    (d, i) => `<path class="d d${String(i)}" d="${d}"/>`,
  ).join("");

  const body = [
    `<defs>`,
    `<clipPath id="card"><rect width="${String(WIDTH)}" height="${String(HEIGHT)}" rx="${String(RADIUS)}"/></clipPath>`,
    `<pattern id="grid" width="${String(GRID)}" height="${String(GRID)}" patternUnits="userSpaceOnUse">`,
    `<path d="M0 .5H${String(GRID)}M.5 0V${String(GRID)}" stroke="${p.primary}" stroke-opacity="${String(GRID_OPACITY[name])}"/>`,
    `</pattern>`,
    `</defs>`,
    `<g clip-path="url(#card)">`,
    `<rect width="${String(WIDTH)}" height="${String(HEIGHT)}" fill="${p.canvas}"/>`,
    `<rect width="${String(WIDTH)}" height="${String(HEIGHT)}" fill="url(#grid)"/>`,
    // As on the board: the 600-wide wires centred, at 90 %.
    `<svg y="${String((HEIGHT - 120) / 2)}" width="${String(WIDTH)}" height="120" viewBox="0 0 600 120" opacity=".9">${wires}${dots}</svg>`,
    `<rect x="${String(panelX)}" y="${String(panelY)}" width="${String(panelW)}" height="${String(panelH)}" rx="${String(PANEL.radius)}" fill="${p.canvas}" fill-opacity=".8"/>`,
    `<svg x="${String(cx - LOGO.width / 2)}" y="${String(logoY)}" width="${String(LOGO.width)}" height="${String(LOGO.height)}" viewBox="0 0 28 20">`,
    `<circle cx="10" cy="10" r="7" fill="none" stroke="${p.primary}" stroke-width="2"/>`,
    `<circle cx="18" cy="10" r="7" fill="none" stroke="${p.accent}" stroke-width="2"/>`,
    `</svg>`,
    `<text class="w" x="${String(cx)}" y="${String(wordMid)}">${esc(WORDMARK)}</text>`,
    `<text class="t" x="${String(cx)}" y="${String(tagMid)}">${esc(TAGLINE)}</text>`,
    `</g>`,
    `<rect x=".5" y=".5" width="${String(WIDTH - 1)}" height="${String(HEIGHT - 1)}" rx="${String(RADIUS - 0.5)}" fill="none" stroke="${p.border}"/>`,
  ].join("\n");

  return svgDocument({
    width: WIDTH,
    height: HEIGHT,
    title: HERO_ALT,
    style,
    body,
  });
}
