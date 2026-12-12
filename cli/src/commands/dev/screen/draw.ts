// The full screen (spec cli-dev §3): the status bar, the panes, the help
// bar and, over them, the help overlay. Pure: the same state, size and
// look always give the same grid.
import { Grid } from "../../../kit/index.js";
import { statusBar, type KeyView, type State } from "../model/index.js";
import { drawApps } from "./apps.js";
import { drawEvents } from "./events.js";
import { drawHelpBar } from "./help-bar.js";
import { drawHelp } from "./help.js";
import { layoutOf } from "./layout.js";
import type { Look, Size } from "./look.js";
import { drawRight } from "./right.js";
import { drawStatusBar } from "./status-bar.js";

/** A drawn screen, and what its keys need to know about it. */
export interface Frame {
  readonly grid: Grid;
  readonly view: KeyView;
}

export function frameOf(state: State, size: Size, look: Look): Frame {
  const layout = layoutOf(size, state.ui.rightOpen);
  const grid = new Grid(layout.width, layout.height, {
    glyphs: look.glyphs,
    runner: look.runner,
  });
  drawStatusBar(grid, statusBar(state), 0, look);
  const apps = drawApps(grid, layout.apps, state, layout.compact);
  const events =
    layout.events === null ? 0 : drawEvents(grid, layout.events, state, look);
  const right =
    layout.right === null
      ? { page: 0, scrollMax: 0 }
      : drawRight(grid, layout.right, state, look);
  drawHelpBar(grid, state, layout.height - 1);
  if (state.ui.help) drawHelp(grid);
  const page =
    state.ui.focus === "apps"
      ? apps
      : state.ui.focus === "events"
        ? events
        : right.page;
  return {
    grid,
    view: { page: Math.max(1, page), scrollMax: right.scrollMax },
  };
}

/** The screen for a state, at a size, in a look. */
export function draw(state: State, size: Size, look: Look): Grid {
  return frameOf(state, size, look).grid;
}

/**
 * What a key message needs from the screen (ADR-0033 §5): how far a page
 * of the focused pane goes and how far the right pane scrolls, at this
 * size. The session sends it with each key.
 */
export function keyView(state: State, size: Size, look: Look): KeyView {
  return frameOf(state, size, look).view;
}
