// The escape sequences that turn the last grid into the next (ADR-0036 §6):
// only the cells that changed, in one synchronized update, which terminals
// that lack it ignore.
import { ESC, RESET, sgr, type Color } from "../style.js";
import { sameCell, type Cell, type CellStyle, type Grid } from "./grid.js";

/** Synchronized output: the terminal shows the frame only once it's whole. */
export const SYNC_START = `${ESC}[?2026h`;
export const SYNC_END = `${ESC}[?2026l`;
const CLEAR_SCREEN = `${ESC}[2J`;

export interface PaintOptions {
  /**
   * Colour, or NO_COLOR and --no-color: the bar and the selection become
   * reverse video, and frames keep only their weight (spec cli-dev §12).
   */
  readonly color: boolean;
}

/** What a cell's style shows as on a terminal, with or without colour. */
export interface Attributes {
  readonly fg: Exclude<Color, "bold-white"> | "black" | null;
  readonly bg: "green" | "black" | null;
  readonly bold: boolean;
  readonly reverse: boolean;
}

/**
 * A style's attributes. With colour the bar and the selection are black on
 * green and the segment green on black. Without it the bar and the selection
 * are reverse video, the segment is plain, and no foreground is set.
 */
export function attributesOf(style: CellStyle, color: boolean): Attributes {
  const bold = style.bold || style.color === "bold-white";
  const fg = style.color === "bold-white" ? null : style.color;
  if (!color)
    return {
      fg: null,
      bg: null,
      bold,
      reverse:
        style.ground === "bar" ||
        style.ground === "selection" ||
        style.ground === "reverse",
    };
  switch (style.ground) {
    case "bar":
    case "selection":
      return { fg: "black", bg: "green", bold, reverse: false };
    case "segment":
      return { fg: "green", bg: "black", bold, reverse: false };
    case "reverse":
      return { fg, bg: null, bold, reverse: true };
    case null:
      return { fg, bg: null, bold, reverse: false };
  }
}

/** The one SGR sequence that sets exactly these attributes. */
export function sgrOf(attributes: Attributes): string {
  const params = ["0"];
  if (attributes.bold) params.push("1");
  if (attributes.reverse) params.push("7");
  if (attributes.fg === "black") params.push("30");
  else if (attributes.fg !== null) params.push(sgr[attributes.fg]);
  if (attributes.bg === "green") params.push("42");
  else if (attributes.bg === "black") params.push("40");
  return params.length === 1 ? RESET : `${ESC}[${params.join(";")}m`;
}

const moveTo = (row: number, col: number): string =>
  `${ESC}[${String(row + 1)};${String(col + 1)}H`;

/**
 * The output that turns previous into next: every changed cell, in runs,
 * inside one synchronized update, or "" when nothing changed. With no
 * previous grid, or one of another size (a resize, or after the editor), it
 * clears the screen and writes every cell.
 */
export function paintScreen(
  previous: Grid | null,
  next: Grid,
  options: PaintOptions,
): string {
  // Only a grid of the same size can be compared cell by cell.
  const before =
    previous?.width === next.width && previous.height === next.height
      ? previous
      : null;
  const full = before === null;
  let out = "";
  let pen: string | null = null;
  const draw = (cell: Cell): void => {
    const code = sgrOf(attributesOf(cell.style, options.color));
    if (code !== pen) {
      out += code;
      pen = code;
    }
    out += cell.text;
  };
  for (let row = 0; row < next.height; row++) {
    const changed = (col: number): boolean =>
      before === null || !sameCell(before.cell(row, col), next.cell(row, col));
    let col = 0;
    while (col < next.width) {
      if (!changed(col)) {
        col += 1;
        continue;
      }
      // A run of changed cells, from the start of a wide character.
      let start = col;
      if (next.cell(row, start).width === 0 && start > 0) start -= 1;
      let end = col;
      while (end < next.width && changed(end)) end += 1;
      out += moveTo(row, start);
      let at = start;
      while (at < end) {
        const cell = next.cell(row, at);
        if (cell.width === 0) {
          at += 1;
          continue;
        }
        draw(cell);
        at += cell.width;
      }
      col = at;
    }
  }
  if (out === "" && !full) return "";
  return (
    SYNC_START + (full ? RESET + CLEAR_SCREEN : "") + out + RESET + SYNC_END
  );
}
