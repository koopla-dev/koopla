// koopla dev's full screen (spec cli-dev §3–§12, §15, §17): the grid for
// every state, written as snapshots in test/__snapshots__/dev/ with the
// markup of test/support/grid.ts. The Designer reviews them against
// design/artboards/cli/dev.png.
import type { App, EventDetail } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import { type MsgBody } from "../../../src/commands/dev/model/index.js";
import {
  draw,
  keyView,
  layoutOf,
  type Look,
  type Size,
} from "../../../src/commands/dev/screen/index.js";
import { gridText } from "../../support/grid.js";
import {
  FAILING_PREVIEW,
  FILES,
  LOOK,
  NOW,
  OPENED_ID,
  RULE_SET,
  board,
  boardApps,
  checked,
  manifestOf,
  openedDetail,
  routed,
} from "./board.js";
import {
  Run,
  T0,
  app,
  config,
  event,
  evt,
  iso,
  key,
  ruleSet,
} from "./fixtures.js";

const BOARD: Size = { columns: 160, rows: 44 };
const MEDIUM: Size = { columns: 140, rows: 30 };
const COMPACT: Size = { columns: 100, rows: 24 };

type Mode = "color" | "no-color" | "no-utf8";

function lookOf(mode: Mode): Look {
  return {
    ...LOOK,
    color: mode !== "no-color",
    glyphs: mode !== "no-utf8",
  };
}

function screen(run: Run, size: Size = BOARD, mode: Mode = "color"): string {
  const look = lookOf(mode);
  return `${gridText(draw(run.state, size, look), { color: look.color })}\n`;
}

/** The grid as a snapshot, in each mode given. */
async function shot(
  name: string,
  run: Run,
  size: Size = BOARD,
  modes: readonly Mode[] = ["color"],
): Promise<void> {
  for (const mode of modes)
    await expect(screen(run, size, mode)).toMatchFileSnapshot(
      `../../__snapshots__/dev/screen-${name}.${mode}.txt`,
    );
}

/** Keys as the session sends them: each with the screen's view at size. */
function press(run: Run, size: Size, ...keys: readonly string[]): Run {
  for (const k of keys)
    run.send({
      type: "key",
      key: key(k),
      view: keyView(run.state, size, LOOK),
    });
  run.take();
  return run;
}

/** The plain text of the grid's rows, for assertions. */
function rows(run: Run, size: Size = BOARD, mode: Mode = "color"): string[] {
  const look = lookOf(mode);
  const grid = draw(run.state, size, look);
  return Array.from({ length: grid.height }, (_, r) => grid.text(r));
}

/** Opens the 14:28:03 event, the second row, and answers its read. */
function openEvent(
  run: Run,
  size: Size,
  detail: EventDetail = openedDetail(),
): Run {
  press(run, size, "2", "down", "enter");
  return run.send({ type: "event-detail", detail });
}

describe("layout (spec §3)", () => {
  it("gives Apps 38, Live events the rest and the right pane round(W × 0.28)", () => {
    const at = (columns: number) => {
      const l = layoutOf({ columns, rows: 44 }, false);
      return [l.apps.width, l.events?.width, l.right?.width];
    };
    expect(at(160)).toEqual([38, 73, 45]);
    expect(at(140)).toEqual([38, 58, 40]);
    expect(at(220)).toEqual([38, 122, 56]);
  });

  it("is compact from 100 to 139: Apps 28, and the right pane in Live events' place", () => {
    const closed = layoutOf(COMPACT, false);
    expect([closed.compact, closed.apps.width, closed.events?.width]).toEqual([
      true,
      28,
      69,
    ]);
    expect(closed.right).toBeNull();
    const open = layoutOf(COMPACT, true);
    expect([open.events, open.right?.width]).toEqual([null, 69]);
  });

  it("has 19 list rows a pane at 24 rows (spec §11)", () => {
    const run = board();
    expect(keyView(run.state, COMPACT, LOOK).page).toBe(19);
    expect(keyView(run.state, BOARD, LOOK).page).toBe(39);
  });

  it("fills every row: the status bar first, the help bar last", () => {
    const shown = rows(board());
    expect(shown).toHaveLength(44);
    expect(shown[0]).toMatch(/^ koopla dev │ localhost:7400 ● online/u);
    expect(shown[43]).toMatch(/^ {2}1 {2}apps {2}/u);
  });
});

describe("the board's state (spec §17)", () => {
  it("at 160 × 44: Budget selected, Apps focused", async () => {
    await shot("board", board(), BOARD, ["color", "no-color", "no-utf8"]);
  });

  it("at 140 × 30", async () => {
    await shot("board-140x30", board(), MEDIUM);
  });

  it("at 100 × 24, compact", async () => {
    await shot("board-100x24", board(), COMPACT, ["color", "no-color"]);
  });

  it("with Live events focused", async () => {
    await shot("focus-events", press(board(), BOARD, "2"));
  });

  it("with Rules focused", async () => {
    await shot("focus-rules", press(board(), BOARD, "3"));
  });

  it("with Rules focused, compact: the right pane takes Live events' place", async () => {
    await shot("focus-rules-100x24", press(board(), COMPACT, "3"), COMPACT);
  });

  it("with the app's details focused, every finding shows", async () => {
    const run = press(board(), BOARD, "enter");
    expect(rows(run).join("\n")).toContain("add_row.input.note");
    await shot("focus-details", run);
  });
});

describe("the status bar (spec §3.1)", () => {
  it("drops the sparkline, then the clock, the rate and the rules when narrow", () => {
    const run = board();
    const bar = (columns: number) => rows(run, { columns, rows: 24 })[0] ?? "";
    expect(bar(160)).toMatch(/ev\/s [▁-█]{12} +14:28:04 $/u);
    expect(bar(120)).toMatch(/ev\/s [▁-█]{12} +14:28:04 $/u);
    expect(bar(110)).toMatch(/ 1\.0 ev\/s +14:28:04 $/u);
    expect(bar(100)).toMatch(/3 paused │ 1\.0 ev\/s +$/u);
    expect(bar(90)).toMatch(/1 offline │ 14 rules · 3 paused +$/u);
    expect(bar(80)).toMatch(/● online │ 8 apps · 1 offline +$/u);
  });

  it("says reconnecting when the stream broke off", async () => {
    const run = board().send({ type: "stream-lost" });
    expect(rows(run)[0]).toContain("↻ reconnecting");
    await shot("reconnecting", run);
  });
});

describe("the help bar (spec §3.3)", () => {
  it("shortens two labels under 120 cells and fits 100", () => {
    const bar = rows(board(), COMPACT)[23] ?? "";
    expect(bar).toContain(" r  replay   o  open   ?  help");
    expect(bar.trimEnd().length).toBeLessThanOrEqual(100);
  });

  it("puts a toast at the right", async () => {
    const run = press(board(), BOARD, "o");
    expect(rows(run)[43]).toMatch(
      /quit {2,}→ Opened http:\/\/localhost:7400\/apps\/budget $/u,
    );
    await shot("toast", run);
  });

  it("gives a toast that doesn't fit the bar's place, keeping ? and q", async () => {
    const run = press(board(), COMPACT, "o");
    expect(rows(run, COMPACT)[23]).toBe(
      ` → Opened http://localhost:7400/apps/budget${" ".repeat(39)}?  help   q  quit `,
    );
    await shot("toast-100x24", run, COMPACT);
  });

  it("bolds the pressed keys, and p reads resume while paused", () => {
    const run = press(board(), BOARD, "p");
    expect(rows(run)[43]).toContain(" p  resume ");
    expect(screen(run).split("\n")[43]).toContain("{v} p {/}{w} resume{/}");
  });
});

describe("Live events (spec §6)", () => {
  it("holds when moving down, counting the rows that arrive", async () => {
    const run = press(board(), BOARD, "2", "down", "down");
    run
      .later(1000)
      .activity(
        routed(
          500,
          NOW + 1000,
          "shop.order.paid",
          "invoicer.create_invoice",
          "ok",
        ),
      );
    run.activity(
      routed(501, NOW + 1000, "stock.level.low", "shop.set_stock_flag", "ok"),
    );
    expect(rows(run)[1]).toContain("[2] Live events · holding · 2 new");
    await shot("holding", run);
  });

  it("freezes when paused, the rest updating", async () => {
    const run = press(board(), BOARD, "p");
    run.later(1000);
    for (let i = 0; i < 3; i++)
      run.activity(
        routed(
          600 + i,
          NOW + 1000,
          "shop.order.paid",
          "invoicer.create_invoice",
          "ok",
        ),
      );
    expect(rows(run)[1]).toContain("[2] Live events · paused · 3 new");
    await shot("paused", run);
  });

  it("filters while typing, and keeps the filter after enter", async () => {
    const typing = press(board(), BOARD, "/", "b", "u", "d", "g", "e", "t");
    expect(rows(typing)[2]).toContain("/ filter: budget▌ · 41 match");
    await shot("filter-typing", typing);
    const kept = press(typing, BOARD, "enter");
    expect(rows(kept)[2]).toContain("/ budget · 41 match · esc clears");
    await shot("filter", kept);
  });

  it("says when the filter matches nothing", async () => {
    const run = press(board(), BOARD, "/", "z", "z", "z");
    expect(rows(run)[3]).toContain('No events match "zzz"');
    await shot("filter-no-match", run);
  });

  it("keeps the action whole and cuts the event when a route is too long", () => {
    const run = board();
    run.activity(
      event({
        id: evt(700),
        app: "shop",
        event: "order.payment_reconciliation_completed_for_the_whole_quarter",
        receivedAt: iso(NOW),
      }),
    );
    expect(rows(run)[2]).toContain(
      "14:28:04  shop.order.payment_reconciliation_comple…  – no rule",
    );
  });
});

describe("one event (spec §7.1)", () => {
  it("shows the timeline, the payload and a section per call", async () => {
    const run = openEvent(board(), BOARD);
    const text = rows(run).join("\n");
    expect(text).toContain("shop.order.paid · 14:28:03");
    expect(text).toContain("✓ Matched 2 rules  invoice-on-order,");
    expect(text).toContain("✕ budget.add_row");
    await shot("event", run);
  });

  it("scrolls the detail with the keys, to its end", async () => {
    const run = openEvent(board(), BOARD);
    press(run, BOARD, "G");
    expect(rows(run).join("\n")).toContain("✕ /amount: must be a number");
    await shot("event-end", run);
  });

  it("is loading, with a spinner after 300 ms", async () => {
    const run = press(board(), BOARD, "2", "down", "enter");
    expect(rows(run).join("\n")).not.toContain("Loading the event");
    run.later(400).send({ type: "tick" });
    expect(rows(run).join("\n")).toContain("Loading the event");
    await shot("event-loading", run);
  });

  it("failed to load", async () => {
    const run = press(board(), BOARD, "2", "down", "enter");
    run.send({
      type: "event-failed",
      id: OPENED_ID,
      problem: "The hub didn't answer",
    });
    await shot("event-failed", run);
  });

  it("cuts a 1 MB payload at 500 lines, and draws it fast", async () => {
    const big = openedDetail();
    const payload = {
      rows: Array.from({ length: 12_000 }, (_, i) => ({
        id: `row_${String(i)}`,
        note: "x".repeat(60),
      })),
    };
    const detail = { ...big, payload };
    const run = openEvent(board(), BOARD, detail);
    const began = performance.now();
    for (let i = 0; i < 20; i++) draw(run.state, BOARD, LOOK);
    expect(performance.now() - began).toBeLessThan(5000);
    const cut = /… 1\.\d MB in all · o opens it in the/u;
    for (let i = 0; i < 40 && !cut.test(rows(run).join("\n")); i++)
      press(run, BOARD, "pageDown");
    expect(rows(run).join("\n")).toMatch(cut);
    await shot("event-1mb", run);
  });
});

describe("rules (spec §8)", () => {
  /** Rules focused, invoice-to-budget selected: the fifth rule. */
  const toBudget = (run: Run, size: Size = BOARD): Run =>
    press(run, size, "3", "down", "down", "down", "down");

  it("opens a rule", async () => {
    await shot("rule", press(toBudget(board()), BOARD, "enter"));
  });

  it("tests a rule: running, then its result", async () => {
    const run = press(toBudget(board()), BOARD, "t");
    await shot("rule-test-running", run);
    run.send({
      type: "preview",
      rule: "invoice-to-budget",
      preview: FAILING_PREVIEW,
    });
    const text = rows(run).join("\n");
    expect(text).toContain("✕ Input doesn't match add_row's schema:");
    expect(text).toContain("/amount must be a number");
    expect(text).toContain("– Nothing was sent to budget.");
    await shot("rule-test", run);
  });

  it("a test that couldn't run", async () => {
    const run = press(toBudget(board()), BOARD, "t");
    run.send({
      type: "preview-failed",
      rule: "invoice-to-budget",
      problem: "The hub didn't answer",
    });
    await shot("rule-test-failed", run);
  });

  it("a file that didn't load sits above the list", async () => {
    const run = board();
    const broken = {
      ...FILES[4],
      path: "rules/invoice-to-budget.yaml",
      file: "/work/shop/rules/invoice-to-budget.yaml",
      rules: [{ id: "invoice-to-budget", line: 3 }],
      problems: [
        {
          line: 12,
          column: 11,
          code: "map_unknown",
          at: "/map/amount",
          message: "$.total isn't in shop.order.paid",
        },
      ],
    };
    run.send({
      type: "applied",
      outcome: {
        kind: "refused",
        byHub: false,
        files: FILES.map((f, i) => (i === 4 ? broken : f)),
      },
    });
    press(run, BOARD, "3");
    const text = rows(run).join("\n");
    expect(text).toContain("✕ rules/invoice-to-budget.yaml didn't");
    // The board's world last applied its rules at 14:26:04.
    expect(text).toMatch(
      /The hub keeps the rules it had at\s[^\n]*\n[^\n]*14:26:04\./u,
    );
    expect(rows(run)[0]).toContain("14 rules · 1 file not loaded");
    await shot("rules-not-loaded", run);
  });
});

describe("the help overlay (spec §4.1)", () => {
  it("is centred over the screen", async () => {
    const run = press(board(), BOARD, "?");
    expect(rows(run).join("\n")).toContain("┏━ Keys ━");
    await shot("help", run);
  });
});

describe("empty, loading and error states (spec §10)", () => {
  /** A hub with nothing on it yet: no app, no rule, no event. */
  const bare = (more: Parameters<typeof config>[0] = {}): Run =>
    new Run(config({ now: NOW, ...more })).send(
      { type: "apps", apps: [] },
      { type: "rules", set: ruleSet([]), states: [] },
      { type: "applied", outcome: { kind: "unchanged", files: [] } },
    );

  it("no apps, no events, no rules", async () => {
    const run = bare();
    const text = rows(run).join("\n");
    expect(text).toContain("No apps yet");
    expect(text).toContain("Run npx koopla dev in an app's");
    expect(text).toContain("no rules yet, so nothing is routed");
    await shot("empty", run);
  });

  it("no rules", async () => {
    await shot("no-rules", press(bare(), BOARD, "3"));
  });

  it("the current app hasn't connected", async () => {
    const run = new Run(
      config({ now: NOW, paired: { app: "shop", at: NOW - 2000 } }),
    ).send(
      {
        type: "apps",
        apps: [
          app("shop", {
            presence: { status: "online", lastSeenAt: iso(NOW - 3000) },
          }),
        ],
      },
      { type: "rules", set: RULE_SET, states: [] },
    );
    const text = rows(run).join("\n");
    expect(text).toContain("○ shop");
    expect(text).toContain("Waiting for shop to connect");
    await shot("waiting", run);
  });

  it("no events yet, with rules", async () => {
    const run = new Run(config({ now: NOW })).send(
      { type: "apps", apps: boardApps() },
      { type: "rules", set: RULE_SET, states: [] },
    );
    const text = rows(run).join("\n");
    expect(text).toContain("No events yet");
    expect(text).not.toContain("no rules yet");
    await shot("no-events", run);
  });

  it("an app with no actions or events and no calls", async () => {
    const run = new Run(config({ now: NOW })).send({
      type: "apps",
      apps: [app("quiet")],
    });
    run.send({
      type: "app-detail",
      app: "quiet",
      manifest: checked("ManifestDetail", {
        ...manifestOf("calendar"),
        app: "quiet",
        version: "1.0.0",
        actions: 0,
        events: 0,
        manifest: {
          koopla: "0.1",
          app: "quiet",
          version: "1.0.0",
          actions: {},
          events: {},
        },
      }),
      check: null,
    });
    run.send({ type: "tick" });
    const text = rows(run).join("\n");
    expect(text).toMatch(/ACTIONS *│ *\n.*none/u);
    expect(text).toContain("no calls yet");
    await shot("app-empty", run);
  });

  it("an offline app's details", async () => {
    const run = press(board(), BOARD, "up", "up");
    expect(rows(run).join("\n")).toContain("○ offline 12 min");
    await shot("offline-app", run);
  });
});

describe("long and odd data (spec §15)", () => {
  /** A hub whose apps are given, each with one event. */
  function withApps(
    apps: readonly App[],
    events: readonly MsgBody[] = [],
  ): Run {
    const run = new Run(config({ now: NOW }));
    run.send(
      { type: "apps", apps: [...apps] },
      { type: "rules", set: RULE_SET, states: [] },
    );
    run.send(...events);
    return run;
  }

  it("never lets an app's name move the cursor", async () => {
    const run = withApps(
      [app("shop\u001b[2J\u001b[31m"), app("tab\there")],
      [
        {
          type: "stream",
          event: {
            kind: "activity",
            events: [
              event({
                id: evt(1),
                app: "shop\u001b[2J",
                event: "order\npaid",
                receivedAt: iso(NOW),
              }),
            ],
          },
        },
      ],
    );
    const text = screen(run);
    // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/u);
    expect(text).toContain("shop.order\\npaid");
    await shot("odd-ansi", run);
  });

  it("measures CJK and emoji names in cells", async () => {
    const run = withApps([
      app("会計ソフト会計ソフト会計"),
      app("📦stock📦stock📦stock"),
      app("café"),
    ]);
    await shot("odd-wide", run);
  });

  it("scrolls 40 apps, with the footer's counts", async () => {
    const apps = Array.from({ length: 40 }, (_, i) =>
      app(`app-${String(i + 1).padStart(2, "0")}`, {
        firstSeenAt: iso(T0 - 100_000 + i),
      }),
    );
    const run = withApps(apps);
    press(run, COMPACT, ...Array.from({ length: 30 }, () => "down"));
    expect(rows(run, COMPACT).join("\n")).toContain("↑ 12 more · ↓ 9 more");
    await shot("odd-40-apps", run);
    await shot("odd-40-apps-100x24", run, COMPACT);
  });
});
