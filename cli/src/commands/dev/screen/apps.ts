// The Apps pane (spec cli-dev §5.1): one row per app, in the model's
// order, the selected one on a green ground even when another pane has
// focus. Symbol, name cut with …, the sparkline in full layout, and the
// meta column right-aligned.
import {
  sparkline,
  t,
  type Grid,
  type Rect,
  type Role,
  type Text,
} from "../../../kit/index.js";
import {
  APPS_FOOTER,
  APP_META,
  EMPTY,
  NO_SPARK,
  PANES,
  paneTitle,
  perMinute,
} from "../copy.js";
import {
  appRows,
  selectedApp,
  type AppRow,
  type State,
} from "../model/index.js";
import { BLANK, drawLines } from "./lines.js";
import { drawFooter, drawPane, symbolColumn, windowOf } from "./pane.js";

const SPARK = 7;
const META = 8;

/** Draws the pane and returns how many rows a page is. */
export function drawApps(
  grid: Grid,
  rect: Rect,
  state: State,
  compact: boolean,
): number {
  const pane = drawPane(
    grid,
    rect,
    state.ui.focus === "apps",
    paneTitle("1", PANES.apps),
  );
  const { body } = pane;
  const rows = appRows(state);
  if (rows.length === 0) {
    drawLines(
      grid,
      body,
      [
        { text: t.subject(EMPTY.apps.title) },
        BLANK,
        { text: EMPTY.apps.body, hang: 0 },
      ],
      0,
    );
    drawFooter(grid, pane, null, 0, 0);
    return body.height;
  }
  const chosen = selectedApp(state)?.app;
  const selected = Math.max(
    0,
    rows.findIndex((r) => r.app.app === chosen),
  );
  const shown = windowOf(rows.length, selected, body.height);
  for (let i = 0; i < body.height; i++) {
    const row = rows[shown.first + i];
    if (row === undefined) break;
    drawRow(grid, { ...body, row: body.row + i, height: 1 }, row, {
      selected: shown.first + i === selected,
      spark: !compact,
    });
  }
  drawFooter(grid, pane, APPS_FOOTER, shown.above, shown.below);
  return body.height;
}

/** How each column of a row looks, by the app's state (spec §5.1). */
function looks(row: AppRow): {
  readonly symbol: Text;
  readonly red: boolean;
  readonly meta: string;
  readonly tone: Role;
} {
  switch (row.state) {
    case "online":
      return {
        symbol: t.symbol("live"),
        red: false,
        meta: perMinute(row.perMinute),
        tone: "detail",
      };
    case "contract":
      return {
        symbol: t.symbol("live"),
        red: true,
        meta: APP_META.contract,
        tone: "bad",
      };
    case "offline":
    case "waiting":
      return {
        symbol: t.symbol("offline"),
        red: false,
        meta: APP_META[row.state],
        tone: "detail",
      };
  }
}

function drawRow(
  grid: Grid,
  line: Rect,
  row: AppRow,
  options: { readonly selected: boolean; readonly spark: boolean },
): void {
  const ground = options.selected ? ({ ground: "selection" } as const) : {};
  if (options.selected)
    grid.fill(
      { row: line.row, col: line.col - 1, width: line.width + 2, height: 1 },
      { ground: "selection" },
    );
  const look = looks(row);
  const symbol = grid
    .runsOf(look.symbol, ground)
    .map((run) =>
      look.red
        ? { ...run, style: { ...run.style, color: "red" as const } }
        : run,
    );
  grid.writeRuns(line.row, line.col, symbol);
  const lead = symbolColumn(grid.glyphs);
  const sparkWidth = options.spark ? SPARK + 1 : 0;
  const nameWidth = Math.max(1, line.width - lead - sparkWidth - (META + 1));
  grid.write(line.row, line.col + lead, row.app.app, {
    ...ground,
    max: nameWidth,
  });
  if (options.spark) {
    const offline = row.state === "offline" || row.state === "waiting";
    const spark = offline
      ? grid.glyphs
        ? NO_SPARK
        : ""
      : sparkline(row.spark, grid.glyphs);
    grid.write(line.row, line.col + lead + nameWidth + 1, spark, {
      ...ground,
      tone: look.tone,
      max: SPARK,
    });
  }
  grid.write(line.row, line.col + line.width - META, look.meta, {
    ...ground,
    tone: look.tone,
    max: META,
    align: "right",
  });
}
