// A grid as text, for the full screen's snapshots (ADR-0036 §6), in the
// markup of ADR-0006 §7: {g}✓{/} green, r red, y yellow, b blue, d bright
// black and w bold, plus three for the full screen's grounds:
//
//   {v}  reverse video: the help bar's key caps, and without colour the bar
//        and the selection
//   {G}  black text on green: the status bar and the selected row
//   {K}  green text on black: the status bar's "koopla dev" segment
//
// One run's letters are joined, ground first: {Gw} is the bold bar, {gw} a
// bold green title. Each cell shows as paint.ts writes it, so a snapshot made
// with { color: false } is what NO_COLOR shows. Spaces at the end of a row
// with no style are left out.
import { attributesOf, type Grid } from "../../src/kit/index.js";

const LETTERS: Readonly<Record<string, string>> = {
  green: "g",
  red: "r",
  yellow: "y",
  blue: "b",
  "bright-black": "d",
};

export interface GridTextOptions {
  /** Colour, or what NO_COLOR shows. Default: colour. */
  readonly color?: boolean;
}

/** Every row of the grid, one line each. */
export function gridText(grid: Grid, options: GridTextOptions = {}): string {
  const rows: string[] = [];
  for (let row = 0; row < grid.height; row++)
    rows.push(rowText(grid, row, options));
  return rows.join("\n");
}

/** One row of the grid, with its markup. */
export function rowText(
  grid: Grid,
  row: number,
  options: GridTextOptions = {},
): string {
  let out = "";
  let open = "";
  for (const cell of grid.cells(row)) {
    if (cell.width === 0) continue;
    const key = markupOf(attributesOf(cell.style, options.color ?? true));
    if (key !== open) {
      if (open !== "") out += "{/}";
      if (key !== "") out += `{${key}}`;
      open = key;
    }
    out += cell.text;
  }
  if (open !== "") out += "{/}";
  return out.replace(/ +$/u, "");
}

function markupOf(attributes: ReturnType<typeof attributesOf>): string {
  let key = "";
  if (attributes.bg === "green" && attributes.fg === "black") key += "G";
  else if (attributes.bg === "black" && attributes.fg === "green") key += "K";
  else {
    if (attributes.reverse) key += "v";
    if (attributes.fg !== null && attributes.fg !== "black")
      key += LETTERS[attributes.fg] ?? "";
  }
  if (attributes.bold) key += "w";
  return key;
}
