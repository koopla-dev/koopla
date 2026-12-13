// The Live events pane (spec cli-dev §6): one row per delivery, newest at
// the top; the title says when it holds or is paused; the filter's input
// on the first inner row; and its empty and no-match states.
import {
  clockText,
  markText,
  measure,
  t,
  type Grid,
  type Rect,
  type Role,
  type Text,
} from "../../../kit/index.js";
import {
  EMPTY,
  EVENTS_FOOTER,
  FILTER,
  PANES,
  eventsState,
  matchCount,
  noMatch,
  paneTitle,
  statusWords,
} from "../copy.js";
import {
  eventsMode,
  liveRows,
  selectedRow,
  type RowStatus,
  type ShownRow,
  type State,
} from "../model/index.js";
import { BLANK, drawLines } from "./lines.js";
import type { Look } from "./look.js";
import { drawFooter, drawPane, windowOf } from "./pane.js";
import { DOT, joined } from "./text.js";

const TIME = 8;
const GAP = 2;
const STATUS = 16;

/** "[2] Live events", then "· holding · 37 new" or "· paused" (spec §6.3, §6.4). */
function title(state: State, fresh: number): Text {
  const mode = eventsMode(state);
  const name = paneTitle("2", PANES.events);
  return mode === "live" ? name : joined([name, ...eventsState(mode, fresh)]);
}

/** The status column's colour (spec §6.2). */
function toneOf(status: RowStatus): Role | undefined {
  switch (status.kind) {
    case "delivered":
      return "good";
    case "retrying":
      return undefined;
    case "contract":
    case "failed":
      return "bad";
    default:
      return "detail";
  }
}

/** Draws the pane and returns how many rows a page is. */
export function drawEvents(
  grid: Grid,
  rect: Rect,
  state: State,
  look: Look,
): number {
  const { rows, fresh } = liveRows(state);
  const focused = state.ui.focus === "events";
  const pane = drawPane(grid, rect, focused, title(state, fresh));
  let { body } = pane;
  const filter = state.ui.filter;
  if (filter !== null) {
    drawFilter(grid, body, filter, rows.length + fresh);
    body = { ...body, row: body.row + 1, height: Math.max(0, body.height - 1) };
  }
  if (rows.length === 0) {
    drawEmpty(grid, body, state, filter?.text ?? "");
    drawFooter(grid, pane, null, 0, 0);
    return body.height;
  }
  const chosen = selectedRow(state)?.row.key;
  const selected = Math.max(
    0,
    rows.findIndex((r) => r.row.key === chosen),
  );
  const shown = windowOf(rows.length, selected, body.height);
  const marked = focused || state.ui.holding;
  for (let i = 0; i < body.height; i++) {
    const row = rows[shown.first + i];
    if (row === undefined) break;
    drawRow(grid, { ...body, row: body.row + i, height: 1 }, row, look, {
      selected: marked && shown.first + i === selected,
    });
  }
  drawFooter(grid, pane, EVENTS_FOOTER, shown.above, shown.below);
  return body.height;
}

/** "/ filter: budget▌ · 4 match", or "/ budget · 4 match · esc clears" (§6.5). */
function drawFilter(
  grid: Grid,
  body: Rect,
  filter: { readonly text: string; readonly editing: boolean },
  count: number,
): void {
  const text: Text = filter.editing
    ? [
        "/ ",
        t.detail(FILTER.label),
        " ",
        t.good(filter.text),
        markText("cursor", grid.glyphs),
        t.detail(`${DOT}${matchCount(count)}`),
      ]
    : [
        "/ ",
        t.good(filter.text),
        t.detail(`${DOT}${matchCount(count)}${DOT}${FILTER.escClears}`),
      ];
  grid.write(body.row, body.col, text, { max: body.width });
}

function drawEmpty(grid: Grid, body: Rect, state: State, filter: string): void {
  if (filter !== "" && state.rows.rows.length > 0) {
    const words = noMatch(filter);
    drawLines(
      grid,
      body,
      [{ text: t.subject(words.title) }, { text: words.hint, tone: "detail" }],
      0,
    );
    return;
  }
  const noRules = (state.rules.set?.rules.length ?? 0) === 0;
  drawLines(
    grid,
    body,
    [
      { text: t.subject(EMPTY.events.title) },
      BLANK,
      { text: EMPTY.events.body, hang: 0 },
      ...(noRules
        ? [{ text: EMPTY.events.noRules, tone: "detail" as const, hang: 0 }]
        : []),
    ],
    0,
  );
}

function drawRow(
  grid: Grid,
  line: Rect,
  row: ShownRow,
  look: Look,
  options: { readonly selected: boolean },
): void {
  const ground = options.selected ? ({ ground: "selection" } as const) : {};
  if (options.selected)
    grid.fill(
      { row: line.row, col: line.col - 1, width: line.width + 2, height: 1 },
      { ground: "selection" },
    );
  const time = clockText(look.clock(row.row.at), false);
  grid.write(line.row, line.col, time, {
    ...ground,
    tone: "detail",
    max: TIME,
  });
  const routeCol = line.col + TIME + GAP;
  const routeWidth = Math.max(1, line.width - TIME - GAP - GAP - STATUS);
  drawRoute(grid, line.row, routeCol, routeWidth, row, ground);
  const words = statusWords(row.status);
  const tone = toneOf(row.status);
  grid.write(
    line.row,
    routeCol + routeWidth + GAP,
    [t.symbol(words.symbol), ` ${words.words}`],
    { ...ground, ...(tone === undefined ? {} : { tone }), max: STATUS },
  );
}

/**
 * "{app}.{event} → {app}.{action}": the action whole, the event cut from
 * its end; when the action alone doesn't fit, it is cut too (spec §6.1).
 */
function drawRoute(
  grid: Grid,
  row: number,
  col: number,
  width: number,
  shown: ShownRow,
  ground: { readonly ground?: "selection" },
): void {
  const event = `${shown.event.app}.${shown.event.event}`;
  const d = shown.delivery;
  if (d === null) {
    grid.write(row, col, event, { ...ground, max: width });
    return;
  }
  const action = `${d.app}.${d.action}`;
  const arrow: Text = [" ", t.symbol("flowsTo"), " "];
  const options = { glyphs: grid.glyphs };
  const arrowWidth = measure(arrow, options);
  const eventWidth = measure(event, options);
  const actionWidth = measure(action, options);
  const least = Math.min(
    eventWidth,
    measure(markText("more", grid.glyphs)) + 1,
  );
  const eventRoom = Math.max(
    least,
    Math.min(eventWidth, width - arrowWidth - actionWidth),
  );
  let at = col;
  at += grid.write(row, at, event, { ...ground, max: eventRoom });
  // → dim, as on the board (spec §6.1): the kit keeps it default elsewhere.
  const dim = grid.runsOf(arrow, ground).map((run) => ({
    ...run,
    style: { ...run.style, color: "bright-black" as const },
  }));
  at += grid.writeRuns(row, at, dim);
  grid.write(row, at, action, {
    ...ground,
    max: Math.max(0, col + width - at),
  });
}
