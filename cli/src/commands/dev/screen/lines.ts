// A detail's content as lines (spec cli-dev §5.2, §7.1, §8.2): wrapped,
// never cut, and scrolled. A detail shows every name whole; only list rows
// are cut (spec §15).
import {
  itemsOf,
  type Grid,
  type Rect,
  type Role,
  type Text,
} from "../../../kit/index.js";

export interface Line {
  readonly text: Text;
  /** Cells from the left of the pane's content. */
  readonly indent?: number;
  /** The role of its plain strings: "detail" for a dim line. */
  readonly tone?: Role;
  readonly bold?: boolean;
  /**
   * Breaks at the pane's edge rather than at a space, as JSON does
   * (spec §7.1).
   */
  readonly edge?: boolean;
  /** Where a wrapped line continues, in cells past its indent. Default 2. */
  readonly hang?: number;
  /**
   * What goes with the text but never breaks from it mid-way: after two
   * spaces on the same row when both fit, else on its own row at the
   * continuation (a finding's path, then its change; spec §5.2).
   */
  readonly apart?: Text;
}

export const BLANK: Line = { text: "" };

/** Where the lines drew, for the footer and the keys. */
export interface Scrolled {
  readonly above: number;
  readonly below: number;
  /** How far the lines scroll. */
  readonly scrollMax: number;
}

/**
 * Wraps the lines to the rectangle's width and draws those from scroll on,
 * clamped to what there is.
 */
export function drawLines(
  grid: Grid,
  rect: Rect,
  lines: readonly Line[],
  scroll: number,
): Scrolled {
  const rows = layoutLines(grid, lines, rect.width);
  const scrollMax = Math.max(0, rows.length - rect.height);
  const first = Math.max(0, Math.min(scroll, scrollMax));
  for (let i = 0; i < rect.height; i++) {
    const row = rows[first + i];
    if (row === undefined) break;
    grid.writeRuns(rect.row + i, rect.col + row.col, row.runs, {
      max: rect.width - row.col,
    });
  }
  return {
    above: first,
    below: Math.max(0, rows.length - first - rect.height),
    scrollMax,
  };
}

interface LaidRow {
  readonly col: number;
  readonly runs: ReturnType<Grid["wrap"]>[number];
}

function layoutLines(
  grid: Grid,
  lines: readonly Line[],
  width: number,
): LaidRow[] {
  const rows: LaidRow[] = [];
  for (const line of lines) {
    const indent = Math.min(line.indent ?? 0, Math.max(0, width - 1));
    const hang = Math.min(line.hang ?? 2, Math.max(0, width - indent - 1));
    const options = {
      hang,
      ...(line.edge === true ? { edge: true } : {}),
      ...(line.tone === undefined ? {} : { tone: line.tone }),
      ...(line.bold === true ? { bold: true } : {}),
    };
    const room = width - indent;
    const together =
      line.apart === undefined
        ? undefined
        : grid.wrap(
            [...itemsOf(line.text), "  ", ...itemsOf(line.apart)],
            room,
            options,
          );
    if (together?.length === 1) {
      rows.push({ col: indent, runs: together[0] ?? [] });
      continue;
    }
    grid.wrap(line.text, room, options).forEach((runs, i) => {
      rows.push({ col: indent + (i === 0 ? 0 : hang), runs });
    });
    if (line.apart !== undefined)
      grid
        .wrap(line.apart, room - hang, { ...options, hang: 0 })
        .forEach((runs) => {
          rows.push({ col: indent + hang, runs });
        });
  }
  return rows;
}
