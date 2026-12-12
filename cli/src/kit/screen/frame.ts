// Pane frames with a title in the top border (spec cli-dev §3.2, §12): light
// rounded lines, heavy ones for the focused pane, and ASCII without UTF-8.
import { frameLines, type FrameLines } from "../symbols.js";
import type { Text } from "../text.js";
import type { CellStyle, Grid, Rect } from "./grid.js";

export interface FrameOptions {
  /** Heavy green lines and a bold title; otherwise light, dim ones. */
  readonly focused: boolean;
  /** In the top border at column 2, with one space either side. */
  readonly title?: Text;
}

/** The lines a frame is drawn with. The status bar's separator is `down`. */
export function linesOf(focused: boolean, glyphs: boolean): FrameLines {
  if (glyphs) return focused ? frameLines.heavy : frameLines.light;
  return focused ? frameLines.asciiFocused : frameLines.ascii;
}

/** The rectangle inside a frame. */
export function innerOf(rect: Rect): Rect {
  return {
    row: rect.row + 1,
    col: rect.col + 1,
    width: Math.max(0, rect.width - 2),
    height: Math.max(0, rect.height - 2),
  };
}

/**
 * Draws a frame around rect, its title in the top border, and returns the
 * rectangle inside it. The title takes the frame's colour, and is cut with …
 * when the border is too short for it.
 */
export function drawFrame(grid: Grid, rect: Rect, options: FrameOptions): Rect {
  const { row, col, width, height } = rect;
  if (width < 2 || height < 2) return innerOf(rect);
  const lines = linesOf(options.focused, grid.glyphs);
  const style: CellStyle = {
    color: options.focused ? "green" : "bright-black",
    bold: false,
    ground: null,
  };
  const run = (text: string): { text: string; style: CellStyle } => ({
    text,
    style,
  });
  const across = lines.across.repeat(width - 2);
  const bottom = row + height - 1;
  grid.writeRuns(row, col, [run(lines.topLeft + across + lines.topRight)]);
  grid.writeRuns(bottom, col, [
    run(lines.bottomLeft + across + lines.bottomRight),
  ]);
  for (let r = row + 1; r < bottom; r++) {
    grid.writeRuns(r, col, [run(lines.down)]);
    grid.writeRuns(r, col + width - 1, [run(lines.down)]);
  }
  // ╭─ [1] Apps ─…─╮: a corner, a line, a space, the title, a space, and at
  // least one line before the other corner.
  const room = width - 6;
  if (options.title !== undefined && room > 0) {
    const titleStyle: CellStyle = { ...style, bold: options.focused };
    const runs = grid
      .runsOf(options.title)
      .map((r) => ({ text: r.text, style: titleStyle }));
    const used = grid.writeRuns(row, col + 3, runs, { max: room });
    grid.writeRuns(row, col + 2, [run(" ")]);
    grid.writeRuns(row, col + 3 + used, [run(" ")]);
  }
  return innerOf(rect);
}
