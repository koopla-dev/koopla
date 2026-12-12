// The rules list, in the right pane (spec cli-dev §8.1): a block for each
// file that didn't load, then one row per rule, its symbol and meta by its
// state. The selected item is on a green ground.
import {
  t,
  type Grid,
  type Rect,
  type Role,
  type Text,
} from "../../../kit/index.js";
import {
  NO_RULES,
  PANES,
  RULES_FOOTER,
  RULE_META,
  didntLoad,
  fileProblem,
  keptRules,
  moreProblems,
  paneTitle,
  perMinute,
} from "../copy.js";
import {
  ruleLines,
  selectedRuleItem,
  type RuleLine,
  type State,
} from "../model/index.js";
import { BLANK, drawLines } from "./lines.js";
import type { Look } from "./look.js";
import { drawFooter, drawPane, symbolColumn } from "./pane.js";
import { joined } from "./text.js";

const META = 8;
/** Problems a file's block shows before "… and n more" (spec §8.1). */
const PROBLEMS = 3;

export const rulesTitle = (): Text => paneTitle("3", PANES.rules);

interface Item {
  readonly key: string;
  readonly height: number;
  /** Draws its rows from `from` on, at most `rows` of them. */
  readonly draw: (
    row: number,
    from: number,
    rows: number,
    selected: boolean,
  ) => void;
}

/** Draws the list in its pane and returns how many rows a page is. */
export function drawRules(
  grid: Grid,
  rect: Rect,
  state: State,
  look: Look,
): number {
  const pane = drawPane(grid, rect, state.ui.focus === "right", rulesTitle());
  const { body } = pane;
  const lines = ruleLines(state);
  if (lines.length === 0) {
    drawLines(
      grid,
      body,
      [
        { text: t.subject(NO_RULES.title) },
        BLANK,
        { text: NO_RULES.body, hang: 0 },
      ],
      0,
    );
    drawFooter(grid, pane, RULES_FOOTER, 0, 0);
    return body.height;
  }
  const items = lines.map((line) =>
    line.kind === "file"
      ? fileItem(grid, body, line, state, look)
      : ruleItem(grid, body, line),
  );
  const chosen = selectedRuleItem(state)?.key;
  const selected = Math.max(
    0,
    items.findIndex((i) => i.key === chosen),
  );
  const starts: number[] = [];
  let total = 0;
  for (const item of items) {
    starts.push(total);
    total += item.height;
  }
  const start = starts[selected] ?? 0;
  const end = start + (items[selected]?.height ?? 1);
  const offset = Math.max(0, Math.min(start, end - body.height));
  let above = 0;
  let below = 0;
  items.forEach((item, i) => {
    const top = starts[i] ?? 0;
    const bottom = top + item.height;
    if (top < offset) above += 1;
    if (bottom > offset + body.height) below += 1;
    const from = Math.max(0, offset - top);
    const row = body.row + Math.max(0, top - offset);
    const rows = Math.min(item.height - from, body.row + body.height - row);
    if (rows > 0) item.draw(row, from, rows, i === selected);
  });
  drawFooter(grid, pane, RULES_FOOTER, above, below);
  return body.height;
}

function select(grid: Grid, body: Rect, row: number): void {
  grid.fill(
    { row, col: body.col - 1, width: body.width + 2, height: 1 },
    { ground: "selection" },
  );
}

/** A rule's row (spec §8.1). */
function ruleItem(
  grid: Grid,
  body: Rect,
  line: Extract<RuleLine, { kind: "rule" }>,
): Item {
  const looks: Record<
    typeof line.state,
    { readonly symbol: Text; readonly meta: string; readonly tone: Role }
  > = {
    active: {
      symbol: t.symbol("live"),
      meta: perMinute(line.perMinute),
      tone: "detail",
    },
    retrying: {
      symbol: t.symbol("retrying"),
      meta: RULE_META.retrying,
      tone: "detail",
    },
    manual: {
      symbol: t.symbol("paused"),
      meta: RULE_META.paused,
      tone: "detail",
    },
    contract: {
      symbol: t.symbol("failed"),
      meta: RULE_META.paused,
      tone: "bad",
    },
  };
  const look = looks[line.state];
  return {
    key: line.key,
    height: 1,
    draw: (row, _from, _rows, selected) => {
      const ground = selected ? ({ ground: "selection" } as const) : {};
      if (selected) select(grid, body, row);
      grid.write(row, body.col, look.symbol, ground);
      const lead = symbolColumn(grid.glyphs);
      grid.write(row, body.col + lead, line.rule.rule, {
        ...ground,
        max: Math.max(1, body.width - lead - META - 1),
      });
      grid.write(row, body.col + body.width - META, look.meta, {
        ...ground,
        tone: look.tone,
        max: META,
        align: "right",
      });
    },
  };
}

/** A file that didn't load: its problems and what the hub kept (spec §8.1). */
function fileItem(
  grid: Grid,
  body: Rect,
  line: Extract<RuleLine, { kind: "file" }>,
  state: State,
  look: Look,
): Item {
  const { file } = line;
  const problems = file.problems.slice(0, PROBLEMS);
  const texts: { readonly text: Text; readonly indent: number }[] = [
    { text: [t.symbol("failed"), " ", didntLoad(file.path)], indent: 0 },
    ...problems.map((p) => ({
      text: joined(fileProblem(p.line, p.at, p.message)),
      indent: 2,
    })),
    ...(file.problems.length > PROBLEMS
      ? [{ text: moreProblems(file.problems.length - PROBLEMS), indent: 2 }]
      : []),
    {
      text: keptRules(
        state.rules.keptSince === null
          ? null
          : look.clock(state.rules.keptSince),
      ),
      indent: 2,
    },
  ];
  const rows = texts.flatMap(({ text, indent }) =>
    grid
      .wrap(text, body.width - indent, { hang: 2 })
      .map((runs, i) => ({ runs, col: indent + (i === 0 ? 0 : 2) })),
  );
  return {
    key: line.key,
    // A blank row after the block.
    height: rows.length + 1,
    draw: (row, from, count, selected) => {
      for (let i = 0; i < count; i++) {
        const laid = rows[from + i];
        if (laid === undefined) break;
        const at = row + i;
        const first = from + i === 0;
        if (first && selected) select(grid, body, at);
        grid.writeRuns(
          at,
          body.col + laid.col,
          first && selected
            ? laid.runs.map((r) => ({
                ...r,
                style: { ...r.style, ground: "selection" as const },
              }))
            : laid.runs,
          { max: body.width - laid.col },
        );
      }
    },
  };
}
