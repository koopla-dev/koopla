// Where each part of the screen goes (spec cli-dev §3): the status bar on
// the first row, the help bar on the last, and the panes between, with one
// cell of margin left and right and one between panes.
import type { Rect } from "../../../kit/index.js";
import type { Size } from "./look.js";

/** From this width the three panes show side by side (spec §3). */
export const FULL_FROM = 140;
const APPS_FULL = 38;
const APPS_COMPACT = 28;
const RIGHT_SHARE = 0.28;
const RIGHT_MIN = 40;
const RIGHT_MAX = 56;
const MARGIN = 1;
const GAP = 1;

export interface Layout {
  /** Compact: no sparklines, and the right pane takes Live events' place. */
  readonly compact: boolean;
  readonly width: number;
  readonly height: number;
  readonly apps: Rect;
  /** Null in compact layout while the right pane is open. */
  readonly events: Rect | null;
  /** Null in compact layout while Live events shows. */
  readonly right: Rect | null;
}

/**
 * The panes' rectangles, frames included. rightOpen: in compact layout,
 * the right pane shows instead of Live events (spec §4).
 */
export function layoutOf(size: Size, rightOpen: boolean): Layout {
  const width = Math.max(0, size.columns);
  const height = Math.max(0, size.rows);
  const compact = width < FULL_FROM;
  const pane = (col: number, w: number): Rect => ({
    row: 1,
    col,
    width: Math.max(0, w),
    height: Math.max(0, height - 2),
  });
  const appsWidth = compact ? APPS_COMPACT : APPS_FULL;
  const apps = pane(MARGIN, appsWidth);
  const restCol = MARGIN + appsWidth + GAP;
  const restWidth = width - restCol - MARGIN;
  if (compact) {
    const rest = pane(restCol, restWidth);
    return {
      compact,
      width,
      height,
      apps,
      events: rightOpen ? null : rest,
      right: rightOpen ? rest : null,
    };
  }
  const rightWidth = Math.min(
    RIGHT_MAX,
    Math.max(RIGHT_MIN, Math.round(width * RIGHT_SHARE)),
  );
  const eventsWidth = restWidth - GAP - rightWidth;
  return {
    compact,
    width,
    height,
    apps,
    events: pane(restCol, eventsWidth),
    right: pane(restCol + eventsWidth + GAP, rightWidth),
  };
}
