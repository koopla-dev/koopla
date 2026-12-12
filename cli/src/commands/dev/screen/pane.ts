// A pane (spec cli-dev §3.2): its frame and title, one cell of padding left
// and right, and a footer on its last inner row with hints and scroll
// counts, both dim.
import {
  drawFrame,
  hiddenCounts,
  measure,
  type Grid,
  type Rect,
  type Text,
} from "../../../kit/index.js";

export interface Pane {
  /** Inside the frame, the padding and above the footer. */
  readonly body: Rect;
  /** The footer's row. */
  readonly footer: number;
}

/** Draws the frame and title, and returns where the content goes. */
export function drawPane(
  grid: Grid,
  rect: Rect,
  focused: boolean,
  title: Text | null,
): Pane {
  const inner = drawFrame(
    grid,
    rect,
    title === null ? { focused } : { focused, title },
  );
  return {
    body: {
      row: inner.row,
      col: inner.col + 1,
      width: Math.max(0, inner.width - 2),
      height: Math.max(0, inner.height - 1),
    },
    footer: inner.row + inner.height - 1,
  };
}

/**
 * The footer: hints at the left, "↑ 3 more · ↓ 12 more" at the right. The
 * counts come first: a hint that doesn't fit beside them is left out whole.
 */
export function drawFooter(
  grid: Grid,
  pane: Pane,
  hint: Text | null,
  above: number,
  below: number,
): void {
  const { body, footer } = pane;
  if (footer <= body.row - 1 || body.width <= 0) return;
  const counts = hiddenCounts(above, below, grid.glyphs);
  const countsWidth =
    counts === "" ? 0 : measure(counts, { glyphs: grid.glyphs });
  if (counts !== "")
    grid.write(footer, body.col, counts, {
      max: body.width,
      align: "right",
      tone: "detail",
    });
  const room = body.width - (countsWidth === 0 ? 0 : countsWidth + 2);
  if (hint !== null && measure(hint, { glyphs: grid.glyphs }) <= room)
    grid.write(footer, body.col, hint, { tone: "detail" });
}

/**
 * Which rows of a list show: the first row shown, so the selected one is
 * in view, and how many are hidden above and below.
 */
export function windowOf(
  total: number,
  selected: number,
  height: number,
): { readonly first: number; readonly above: number; readonly below: number } {
  const first =
    height <= 0
      ? 0
      : Math.max(0, Math.min(selected - height + 1, total - height));
  return {
    first: Math.max(0, first),
    above: Math.max(0, first),
    below: Math.max(0, total - first - Math.max(0, height)),
  };
}

/**
 * The symbol column of a list row: one cell for a glyph, or room for the
 * longest plain word without UTF-8 ("retry", "pause"), and the gap after it.
 */
export function symbolColumn(glyphs: boolean): number {
  return glyphs ? 2 : 6;
}
