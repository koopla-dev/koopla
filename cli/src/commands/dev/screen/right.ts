// The right pane (spec cli-dev §4): what was opened last. The selected
// app's details by default, an event, the rules list, or one rule.
import type { Grid, Rect, Text } from "../../../kit/index.js";
import { EVENT_FOOTER, RULE_FOOTER, detailsTitle } from "../copy.js";
import {
  appDetails,
  eventOf,
  rightView,
  ruleDetails,
  type State,
} from "../model/index.js";
import { appDetailLines } from "./app-details.js";
import { eventDetailLines, eventDetailTitle } from "./event-detail.js";
import { drawLines, type Line } from "./lines.js";
import type { Look } from "./look.js";
import { drawFooter, drawPane } from "./pane.js";
import { ruleDetailLines } from "./rule.js";
import { drawRules } from "./rules.js";

export interface Drawn {
  /** Rows in a page of what it shows. */
  readonly page: number;
  /** How far its detail scrolls; 0 for the rules list. */
  readonly scrollMax: number;
}

/** What the right pane shows now: its title, lines and footer hint. */
function detailOf(
  state: State,
  look: Look,
): {
  readonly title: Text | null;
  readonly lines: Line[];
  readonly hint: Text | null;
} {
  const view = rightView(state);
  const focused = state.ui.focus === "right";
  switch (view.kind) {
    case "app": {
      const d = appDetails(state);
      return d === undefined
        ? { title: null, lines: [], hint: null }
        : {
            title: detailsTitle(d.app.app),
            lines: appDetailLines(d, focused),
            hint: null,
          };
    }
    case "event": {
      const open = state.event;
      const summary = eventOf(state.rows, view.id);
      const head = open?.detail ?? summary;
      return {
        title: head === undefined ? view.id : eventDetailTitle(head, look),
        lines:
          open === null
            ? []
            : eventDetailLines(
                { view: open, summary, apps: state.apps.byId, now: state.now },
                look,
              ),
        hint: EVENT_FOOTER,
      };
    }
    case "rule": {
      const d = ruleDetails(state, view.rule);
      return {
        title: view.rule,
        lines: d === undefined ? [] : ruleDetailLines(d, state.now, look),
        hint: RULE_FOOTER,
      };
    }
    case "rules":
      return { title: null, lines: [], hint: null };
  }
}

export function drawRight(
  grid: Grid,
  rect: Rect,
  state: State,
  look: Look,
): Drawn {
  if (rightView(state).kind === "rules")
    return { page: drawRules(grid, rect, state, look), scrollMax: 0 };
  const detail = detailOf(state, look);
  const pane = drawPane(grid, rect, state.ui.focus === "right", detail.title);
  const scrolled = drawLines(grid, pane.body, detail.lines, state.ui.scroll);
  drawFooter(grid, pane, detail.hint, scrolled.above, scrolled.below);
  return { page: pane.body.height, scrollMax: scrolled.scrollMax };
}
