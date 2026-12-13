// The full-screen toolkit (ADR-0036 §6, §13): the grid, frames, painting,
// keys and the frame clock.
import stringWidth from "string-width";
import { describe, expect, it } from "vitest";
import {
  FRAME_MS,
  FrameClock,
  Grid,
  KeyDecoder,
  drawFrame,
  linesOf,
  measure,
  hiddenCounts,
  markText,
  paintScreen,
  sparkline,
  spinnerFrame,
  t,
  type Key,
} from "../../src/kit/index.js";
import { gridText, rowText } from "../support/grid.js";

const SYNC_START = "\u001b[?2026h";
const SYNC_END = "\u001b[?2026l";

describe("the grid (ADR-0036 §6)", () => {
  it("writes text at a row and column and returns the cells it took", () => {
    const grid = new Grid(10, 2);
    expect(grid.write(1, 2, "shop")).toBe(4);
    expect(grid.text(1)).toBe("  shop    ");
    expect(grid.text(0)).toBe(" ".repeat(10));
  });

  it("cuts at a width with …", () => {
    const grid = new Grid(10, 1);
    expect(grid.write(0, 0, "abcdefgh", { max: 5 })).toBe(5);
    expect(grid.text(0)).toBe("abcd…     ");
  });

  it("cuts at the grid's edge", () => {
    const grid = new Grid(6, 1);
    grid.write(0, 2, "abcdefgh");
    expect(grid.text(0)).toBe("  abc…");
  });

  it("cuts with ... and prints symbols as words without UTF-8", () => {
    const grid = new Grid(14, 1, { glyphs: false });
    grid.write(0, 0, [t.symbol("waiting"), " shop.order.paid"]);
    expect(grid.text(0)).toBe("wait shop.o...");
  });

  it("without UTF-8, prints · → and … in text as , -> and ...", () => {
    const grid = new Grid(40, 1, { glyphs: false });
    grid.write(0, 0, ["a · b → c…", t.detail(" x·y")]);
    expect(grid.text(0).trimEnd()).toBe("a, b -> c... x,y");
  });

  describe("wrap", () => {
    const lines = (grid: Grid, runs: { text: string }[][]): string[] =>
      runs.map((line) => line.map((run) => run.text).join(""));

    it("breaks at the last space that fits, dropping it", () => {
      const grid = new Grid(0, 0);
      expect(lines(grid, grid.wrap("one two three four", 9))).toEqual([
        "one two",
        "three",
        "four",
      ]);
    });

    it("breaks at the edge, later lines hang-cells narrower", () => {
      const grid = new Grid(0, 0);
      expect(
        lines(
          grid,
          grid.wrap('"key": "abcdefghij"', 8, { edge: true, hang: 2 }),
        ),
      ).toEqual(['"key": "', "abcdef", 'ghij"']);
    });

    it("breaks a word wider than the line, and never splits a wide character", () => {
      const grid = new Grid(0, 0);
      expect(lines(grid, grid.wrap("abcdefgh", 3))).toEqual([
        "abc",
        "def",
        "gh",
      ]);
      expect(lines(grid, grid.wrap("ab漢字", 3))).toEqual(["ab", "漢", "字"]);
    });

    it("keeps each run's style", () => {
      const grid = new Grid(0, 0);
      const [first] = grid.wrap([t.subject("key"), " value"], 20);
      expect(first?.map((r) => [r.text, r.style.color])).toEqual([
        ["key", "bold-white"],
        [" value", null],
      ]);
    });
  });

  it("right-aligns within max", () => {
    const grid = new Grid(10, 1);
    expect(grid.write(0, 2, "42", { max: 6, align: "right" })).toBe(2);
    expect(grid.text(0)).toBe("      42  ");
  });

  describe("wide characters", () => {
    it("take two cells", () => {
      const grid = new Grid(6, 1);
      expect(grid.write(0, 0, "漢字")).toBe(4);
      expect(grid.cells(0).map((c) => c.width)).toEqual([2, 0, 2, 0, 1, 1]);
      expect(grid.text(0)).toBe("漢字  ");
    });

    it("never straddle a cut: the gap is padded", () => {
      const grid = new Grid(8, 2);
      grid.write(0, 0, "ab漢字", { max: 5 });
      expect(grid.text(0)).toBe("ab漢…   ");
      expect(grid.write(1, 0, "abc漢字", { max: 5 })).toBe(5);
      expect(grid.text(1)).toBe("abc…    ");
      expect(grid.cells(1).every((c) => c.width === 1)).toBe(true);
    });

    it("never straddle the grid's edge", () => {
      const grid = new Grid(5, 2);
      grid.write(0, 0, "abc漢x");
      expect(grid.text(0)).toBe("abc… ");
      grid.write(1, 4, "漢");
      expect(grid.text(1)).toBe("    …");
      grid.put(1, 4, { text: "字", width: 2, style: grid.cell(1, 0).style });
      expect(grid.text(1)).toBe("     ");
    });

    it("are never left half overwritten", () => {
      const grid = new Grid(6, 2);
      grid.write(0, 0, "漢字");
      grid.write(0, 1, "x");
      expect(grid.text(0)).toBe(" x字  ");
      grid.write(1, 0, "漢字");
      grid.write(1, 2, "y");
      expect(grid.text(1)).toBe("漢y   ");
    });

    it("emoji, flags and ZWJ sequences are one wide cell", () => {
      const grid = new Grid(8, 1);
      expect(grid.write(0, 0, "👩‍💻🇫🇷")).toBe(4);
      expect(grid.cell(0, 0).text).toBe("👩‍💻");
      expect(grid.cell(0, 2).text).toBe("🇫🇷");
    });
  });

  it("keeps combining marks with their character, in zero cells", () => {
    const grid = new Grid(6, 1);
    expect(grid.write(0, 0, "Café!")).toBe(5);
    expect(grid.cell(0, 3).text).toBe("é");
    expect(grid.text(0)).toBe("Café! ");
    expect(new Grid(4, 1).write(0, 0, "́ab")).toBe(2);
  });

  it("sanitises data first: no ANSI or OSC, tabs and newlines as \\t and \\n", () => {
    const grid = new Grid(40, 3);
    grid.write(0, 0, "shop\u001b[2J\u001b[31m!");
    grid.write(1, 0, "a\tb\nc\r");
    grid.write(2, 0, [t.subject("\u001b]8;;http://x\u0007link"), "\u009b31m"]);
    expect(grid.text(0).trimEnd()).toBe("shop!");
    expect(grid.text(1).trimEnd()).toBe("a\\tb\\nc\\x0d");
    expect(grid.text(2).trimEnd()).toBe("link");
    for (let row = 0; row < 3; row++)
      for (const cell of grid.cells(row))
        // eslint-disable-next-line no-control-regex -- matching escape sequences and controls is the point
        expect(cell.text).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/u);
  });

  it("styles text by its roles and symbols, and by a ground", () => {
    const grid = new Grid(30, 2);
    grid.write(0, 0, [
      t.symbol("done"),
      " ",
      t.subject("shop"),
      "  ",
      t.detail("3 actions"),
      t.detail("2 events"),
    ]);
    grid.fill(
      { row: 1, col: 0, width: 30, height: 1 },
      { ground: "selection" },
    );
    grid.write(1, 1, [t.symbol("live"), " budget"], { ground: "selection" });
    expect(rowText(grid, 0)).toBe(
      "{g}✓{/} {w}shop{/}  {d}3 actions · 2 events{/}",
    );
    expect(rowText(grid, 1)).toBe(`{G} ● budget${" ".repeat(21)}{/}`);
    expect(rowText(grid, 1, { color: false })).toBe(
      `{v} ● budget${" ".repeat(21)}{/}`,
    );
  });

  it("gives plain strings a tone, and bold on top", () => {
    const grid = new Grid(20, 1);
    const used = grid.write(0, 0, "Keys", { tone: "detail", bold: true });
    grid.write(0, used + 1, "x", { tone: "command" });
    expect(rowText(grid, 0)).toBe("{dw}Keys{/} {g}x{/}");
  });

  it("measures text as it writes it", () => {
    expect(measure("漢字 a")).toBe(6);
    expect(measure("shop\u001b[2J")).toBe(4);
    expect(measure("a\tb")).toBe(4);
    expect(measure([t.symbol("waiting"), " x"], { glyphs: false })).toBe(6);
  });
});

describe("sparklines (spec cli-dev §12.1)", () => {
  it("scales to its own maximum", () => {
    expect(sparkline([0, 1, 2, 3, 4, 5, 6, 7], true)).toBe("▁▂▃▄▅▆▇█");
    expect(sparkline([2, 4, 8], true)).toBe("▃▅█");
    expect(sparkline([0, 0, 0], true)).toBe("▁▁▁");
    expect(sparkline([], true)).toBe("");
  });

  it("is hidden without UTF-8", () => {
    expect(sparkline([1, 2, 3], false)).toBe("");
  });
});

describe("frames (spec cli-dev §3.2, §12)", () => {
  it("draws a light rounded frame with its title at column 2", () => {
    const grid = new Grid(20, 4);
    const inner = drawFrame(
      grid,
      { row: 0, col: 0, width: 20, height: 4 },
      { focused: false, title: "[1] Apps" },
    );
    expect(inner).toEqual({ row: 1, col: 1, width: 18, height: 2 });
    expect([0, 1, 2, 3].map((r) => grid.text(r))).toEqual([
      "╭─ [1] Apps ───────╮",
      "│                  │",
      "│                  │",
      "╰──────────────────╯",
    ]);
    expect(rowText(grid, 0)).toBe("{d}╭─ [1] Apps ───────╮{/}");
  });

  it("draws the focused pane heavy and green, its title bold", () => {
    const grid = new Grid(16, 3);
    drawFrame(
      grid,
      { row: 0, col: 0, width: 16, height: 3 },
      { focused: true, title: "[2] Events" },
    );
    expect(rowText(grid, 0)).toBe("{g}┏━ {/}{gw}[2] Events{/}{g} ━┓{/}");
    expect(grid.text(1)).toBe("┃              ┃");
    expect(grid.text(2)).toBe("┗━━━━━━━━━━━━━━┛");
    expect(rowText(grid, 0, { color: false })).toBe("┏━ {w}[2] Events{/} ━┓");
  });

  it("uses + - | without UTF-8, with = for the focused pane", () => {
    const grid = new Grid(14, 6, { glyphs: false });
    drawFrame(
      grid,
      { row: 0, col: 0, width: 14, height: 3 },
      {
        focused: true,
        title: "Apps",
      },
    );
    drawFrame(
      grid,
      { row: 3, col: 0, width: 14, height: 3 },
      {
        focused: false,
        title: "Rules",
      },
    );
    expect([0, 1, 2, 3, 4, 5].map((r) => grid.text(r))).toEqual([
      "+= Apps =====+",
      "|            |",
      "+============+",
      "+- Rules ----+",
      "|            |",
      "+------------+",
    ]);
  });

  it("cuts a title too long for its border with …", () => {
    const grid = new Grid(14, 2);
    drawFrame(
      grid,
      { row: 0, col: 0, width: 14, height: 2 },
      {
        focused: false,
        title: "shop.order.paid · 14:28:03",
      },
    );
    expect(grid.text(0)).toBe("╭─ shop.or… ─╮");
  });
});

describe("marks a screen draws (spec cli-dev §3.2, §6.5, §7.1)", () => {
  it("counts hidden rows in OUTPUT.md §1's list form", () => {
    expect(hiddenCounts(3, 12, true)).toBe("↑ 3 more · ↓ 12 more");
    expect(hiddenCounts(0, 12, true)).toBe("↓ 12 more");
    expect(hiddenCounts(3, 0, false)).toBe("3 more above");
    expect(hiddenCounts(0, 0, true)).toBe("");
  });

  it("has a cursor and spinner frames, with plain forms", () => {
    expect(markText("cursor", true)).toBe("▌");
    expect(markText("cursor", false)).toBe("_");
    expect(spinnerFrame(2, true)).toBe("⠹");
    expect(spinnerFrame(12, true)).toBe("⠹");
    expect(spinnerFrame(1, false)).toBe("\\");
  });
});

describe("a screen snapshot (ADR-0036 §6)", () => {
  /** A small screen with every style the view uses. */
  function sample(glyphs: boolean): Grid {
    const grid = new Grid(60, 9, { glyphs });
    grid.fill(
      { row: 0, col: 0, width: 60, height: 1 },
      {
        ground: "bar",
        bold: true,
      },
    );
    let col = grid.write(0, 0, " koopla dev ", {
      ground: "segment",
      bold: true,
    });
    col += grid.write(
      0,
      col,
      ` ${linesOf(false, glyphs).down} localhost:7400 `,
      {
        ground: "bar",
        bold: true,
      },
    );
    grid.write(0, col, [t.symbol("live"), " online"], {
      ground: "bar",
      bold: true,
    });
    grid.write(0, 0, "14:28:04 ", {
      ground: "bar",
      bold: true,
      align: "right",
      max: 60,
    });
    const apps = drawFrame(
      grid,
      { row: 1, col: 1, width: 24, height: 7 },
      {
        focused: true,
        title: "[1] Apps",
      },
    );
    grid.write(apps.row, apps.col + 1, [t.symbol("live"), " shop"]);
    grid.fill(
      { ...apps, row: apps.row + 1, height: 1 },
      { ground: "selection" },
    );
    grid.write(apps.row + 1, apps.col + 1, [t.symbol("offline"), " budget"], {
      ground: "selection",
    });
    grid.write(apps.row + 2, apps.col + 1, [t.symbol("waiting"), " 漢字 app"]);
    grid.write(apps.row + 4, apps.col + 1, "↓ 12 more", { tone: "detail" });
    const events = drawFrame(
      grid,
      { row: 1, col: 26, width: 33, height: 7 },
      {
        focused: false,
        title: "[2] Live events",
      },
    );
    grid.write(
      events.row,
      events.col + 1,
      [
        t.symbol("done"),
        " ",
        t.detail("14:28:03"),
        " shop.order.paid ",
        t.symbol("flowsTo"),
        " invoicer.create_invoice",
      ],
      { max: events.width - 2 },
    );
    grid.write(events.row + 1, events.col + 1, [
      t.symbol("none"),
      " ",
      t.detail("14:28:06"),
      " stock\u001b[2J.level.low",
    ]);
    grid.write(events.row + 2, events.col + 1, [
      t.symbol("paused"),
      " ",
      t.attention("paused"),
      " ",
      sparkline([1, 3, 2, 8, 5], glyphs),
    ]);
    let help = 1;
    for (const [key, label] of [
      ["1", "apps"],
      ["?", "help"],
      ["q", "quit"],
    ] as const) {
      help += grid.write(8, help, ` ${key} `, { ground: "reverse" });
      help += grid.write(8, help, ` ${label}  `, { bold: key === "1" });
    }
    return grid;
  }

  it("in colour", async () => {
    await expect(`${gridText(sample(true))}\n`).toMatchFileSnapshot(
      "../__snapshots__/screen-sample.color.txt",
    );
  });

  it("with NO_COLOR", async () => {
    await expect(
      `${gridText(sample(true), { color: false })}\n`,
    ).toMatchFileSnapshot("../__snapshots__/screen-sample.no-color.txt");
  });

  it("without UTF-8", async () => {
    await expect(`${gridText(sample(false))}\n`).toMatchFileSnapshot(
      "../__snapshots__/screen-sample.no-utf8.txt",
    );
  });
});

// eslint-disable-next-line no-control-regex -- matching escape sequences is the point
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/u;

/**
 * Applies paint output to a screen of characters, as a terminal would, and
 * fails on any sequence paint shouldn't write.
 */
function apply(screen: string[][], output: string): void {
  let row = 0;
  let col = 0;
  const tokens = output.split(new RegExp(`(${CSI.source})`, "u"));
  for (const token of tokens) {
    if (token === "") continue;
    if (token.startsWith("\u001b[")) {
      const final = token.at(-1);
      const params = token.slice(2, -1);
      if (final === "H") {
        const [r = "1", c = "1"] = params.split(";");
        row = Number(r) - 1;
        col = Number(c) - 1;
      } else if (final === "J") {
        expect(params).toBe("2");
        for (const line of screen) line.fill(" ");
      } else if (final === "m") {
        expect(params).toMatch(/^0(;(1|7|30|31|32|33|34|90|40|42))*$/u);
      } else if (final === "h" || final === "l") {
        expect(params).toBe("?2026");
      } else throw new Error(`unexpected ${JSON.stringify(token)}`);
      continue;
    }
    expect(token).not.toContain("\u001b");
    for (const { segment } of new Intl.Segmenter().segment(token)) {
      const line = screen[row];
      if (line === undefined) throw new Error("painted below the screen");
      line[col] = segment;
      const wide = stringWidth(segment) === 2;
      if (wide) line[col + 1] = "";
      col += wide ? 2 : 1;
    }
  }
}

const visibleText = (output: string): string =>
  output.replace(new RegExp(CSI.source, "gu"), "");

describe("painting (ADR-0036 §6)", () => {
  it("repaints in full with no previous grid, inside synchronized output", () => {
    const grid = new Grid(4, 2);
    grid.write(0, 0, "ab");
    const out = paintScreen(null, grid, { color: true });
    expect(out.startsWith(SYNC_START)).toBe(true);
    expect(out.endsWith(`\u001b[0m${SYNC_END}`)).toBe(true);
    expect(out).toContain("\u001b[2J");
    expect(visibleText(out)).toBe("ab      ");
  });

  it("repaints in full after a resize", () => {
    const before = new Grid(4, 2);
    const after = new Grid(5, 2);
    expect(paintScreen(before, after, { color: true })).toContain("\u001b[2J");
  });

  it("writes nothing when nothing changed", () => {
    const a = new Grid(10, 3);
    const b = new Grid(10, 3);
    a.write(1, 1, "same");
    b.write(1, 1, "same");
    expect(paintScreen(a, b, { color: true })).toBe("");
  });

  it("writes one cell when one cell changed", () => {
    const a = new Grid(10, 3);
    const b = new Grid(10, 3);
    b.write(2, 4, "x");
    expect(paintScreen(a, b, { color: true })).toBe(
      `${SYNC_START}\u001b[3;5H\u001b[0mx\u001b[0m${SYNC_END}`,
    );
  });

  it("writes a style change as one cell too", () => {
    const a = new Grid(10, 1);
    const b = new Grid(10, 1);
    a.write(0, 0, "abc");
    b.write(0, 0, ["a", t.bad("b"), "c"]);
    const out = paintScreen(a, b, { color: true });
    expect(visibleText(out)).toBe("b");
    expect(out).toBe(
      `${SYNC_START}\u001b[1;2H\u001b[0;31mb\u001b[0m${SYNC_END}`,
    );
  });

  it("rewrites a wide character whole when its second cell changed", () => {
    const a = new Grid(6, 1);
    const b = new Grid(6, 1);
    a.write(0, 0, "a漢");
    b.write(0, 0, "a漢");
    b.write(0, 2, "x");
    const out = paintScreen(a, b, { color: true });
    expect(visibleText(out)).toBe(" x");
    expect(out).toContain("\u001b[1;2H");
  });

  it("paints the grounds with colour and without (spec cli-dev §12)", () => {
    const grid = new Grid(5, 1);
    grid.write(0, 0, "a", { ground: "bar", bold: true });
    grid.write(0, 1, "b", { ground: "segment", bold: true });
    grid.write(0, 2, "c", { ground: "selection" });
    grid.write(0, 3, "d", { ground: "reverse" });
    grid.write(0, 4, [t.symbol("done")]);
    const color = paintScreen(null, grid, { color: true });
    expect(color).toContain("\u001b[0;1;30;42ma");
    expect(color).toContain("\u001b[0;1;32;40mb");
    expect(color).toContain("\u001b[0;30;42mc");
    expect(color).toContain("\u001b[0;7md");
    expect(color).toContain("\u001b[0;32m✓");
    const plain = paintScreen(null, grid, { color: false });
    expect(plain).toContain("\u001b[0;1;7ma");
    expect(plain).toContain("\u001b[0;1mb");
    expect(plain).toContain("\u001b[0;7mcd");
    expect(plain).toContain("\u001b[0m✓");
    // eslint-disable-next-line no-control-regex -- matching escape sequences and controls is the point
    expect(plain).not.toMatch(/\u001b\[[0-9;]*(3[0-7]|4[0-7]|90)[;m]/u);
  });

  it("brings the screen to the next grid, frame after frame", () => {
    const width = 24;
    const height = 6;
    const screen = Array.from({ length: height }, () =>
      Array.from({ length: width }, () => "?"),
    );
    const words = ["shop", "漢字", "budget", "👍", "x", "", "áb"];
    let seed = 7;
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    let previous: Grid | null = null;
    for (let frame = 0; frame < 200; frame++) {
      const next = new Grid(width, height);
      for (let i = 0; i < 8; i++)
        next.write(
          random(height),
          random(width),
          words[random(words.length)] ?? "",
          random(3) === 0 ? { ground: "selection" } : {},
        );
      apply(screen, paintScreen(previous, next, { color: true }));
      for (let row = 0; row < height; row++)
        expect(screen[row]?.join("")).toBe(next.text(row));
      previous = next;
    }
  });
});

describe("keys (ADR-0036 §6, spec cli-dev §4)", () => {
  const decode = (input: string): Key[] => new KeyDecoder().feed(input, 0);

  it.each([
    ["\u001b[A", "up"],
    ["\u001b[B", "down"],
    ["\u001b[C", "right"],
    ["\u001b[D", "left"],
    ["\u001bOA", "up"],
    ["\u001bOB", "down"],
    ["\u001bOC", "right"],
    ["\u001bOD", "left"],
    ["\u001b[1;5A", "up"],
    ["\u001b[5~", "pageUp"],
    ["\u001b[6~", "pageDown"],
    ["\u001b[H", "home"],
    ["\u001bOH", "home"],
    ["\u001b[1~", "home"],
    ["\u001b[7~", "home"],
    ["\u001b[F", "end"],
    ["\u001bOF", "end"],
    ["\u001b[4~", "end"],
    ["\u001b[8~", "end"],
    ["\t", "tab"],
    ["\u001b[Z", "backTab"],
    ["\r", "enter"],
    ["\n", "enter"],
    ["\r\n", "enter"],
    ["\u0003", "ctrlC"],
    ["\u007f", "backspace"],
    ["\b", "backspace"],
  ])("%j is %s", (input, name) => {
    expect(decode(input)).toEqual([{ name }]);
  });

  it("reads printable text as one key per character", () => {
    expect(decode("qj/é👍🏽")).toEqual(
      ["q", "j", "/", "é", "👍🏽"].map((text) => ({ name: "text", text })),
    );
  });

  it("reads several keys in one read", () => {
    expect(decode("\u001b[A\u001b[Bk\r")).toEqual([
      { name: "up" },
      { name: "down" },
      { name: "text", text: "k" },
      { name: "enter" },
    ]);
  });

  it("ignores keys the view doesn't use", () => {
    expect(decode("\u001b[3~\u001bx\u0001\u001b[200~")).toEqual([]);
  });

  it("waits for an escape sequence split across two reads", () => {
    const keys = new KeyDecoder();
    expect(keys.feed("\u001b", 0)).toEqual([]);
    expect(keys.feed("[A", 10)).toEqual([{ name: "up" }]);
    expect(keys.feed("\u001b[", 20)).toEqual([]);
    expect(keys.feed("5~", 30)).toEqual([{ name: "pageUp" }]);
    expect(keys.feed("\u001bO", 40)).toEqual([]);
    expect(keys.feed("H", 45)).toEqual([{ name: "home" }]);
    expect(keys.deadline()).toBeNull();
  });

  it("is a bare Esc only when nothing follows within 50 ms", () => {
    const keys = new KeyDecoder();
    expect(keys.feed("\u001b", 100)).toEqual([]);
    expect(keys.deadline()).toBe(150);
    expect(keys.flush(149)).toEqual([]);
    expect(keys.flush(150)).toEqual([{ name: "escape" }]);
    expect(keys.deadline()).toBeNull();
    expect(keys.flush(500)).toEqual([]);
  });

  it("reports a bare Esc before a key read after the wait", () => {
    const keys = new KeyDecoder();
    keys.feed("\u001b", 0);
    expect(keys.feed("q", 80)).toEqual([
      { name: "escape" },
      { name: "text", text: "q" },
    ]);
  });

  it("drops an unfinished sequence once the wait is over", () => {
    const keys = new KeyDecoder();
    keys.feed("\u001b[1;", 0);
    expect(keys.flush(50)).toEqual([]);
    expect(keys.feed("A", 60)).toEqual([{ name: "text", text: "A" }]);
  });

  it("times a lone Esc from the read it came in", () => {
    const keys = new KeyDecoder();
    keys.feed("\u001b", 0);
    expect(keys.feed("[Aj\u001b", 30)).toEqual([
      { name: "up" },
      { name: "text", text: "j" },
    ]);
    expect(keys.flush(60)).toEqual([]);
    expect(keys.flush(80)).toEqual([{ name: "escape" }]);
  });

  it("decodes UTF-8 split across reads", () => {
    const keys = new KeyDecoder();
    const bytes = new TextEncoder().encode("é👍");
    expect(keys.feed(bytes.slice(0, 1), 0)).toEqual([]);
    expect(keys.feed(bytes.slice(1, 4), 1)).toEqual([
      { name: "text", text: "é" },
    ]);
    expect(keys.feed(bytes.slice(4), 2)).toEqual([
      { name: "text", text: "👍" },
    ]);
  });
});

describe("the frame clock (ADR-0036 §6)", () => {
  it("paints a first change at once, and the next at the next 100 ms slot", () => {
    const clock = new FrameClock();
    expect(clock.dueAt(0)).toBeNull();
    expect(clock.mark(5)).toBe(5);
    expect(clock.due(5)).toBe(true);
    clock.painted(5);
    expect(clock.dirty).toBe(false);
    expect(clock.mark(20)).toBe(105);
    expect(clock.due(104)).toBe(false);
    expect(clock.due(105)).toBe(true);
    clock.painted(105);
    expect(clock.mark(400)).toBe(400);
  });

  it("keeps the slot free after a due paint that wrote nothing", () => {
    const clock = new FrameClock();
    clock.mark(0);
    clock.painted(0);
    expect(clock.mark(50)).toBe(100);
    expect(clock.due(100)).toBe(true);
    // The tick came due, but the screen showed the same cells.
    clock.unchanged();
    expect(clock.dirty).toBe(false);
    // A key just after: the last write was at 0, so it paints at once.
    expect(clock.mark(101)).toBe(101);
    clock.painted(101);
    expect(clock.mark(102)).toBe(201);
  });

  it("at 50 events a second, never paints twice within 100 ms and shows every key within 100 ms", () => {
    const clock = new FrameClock();
    const events = Array.from({ length: 3000 }, (_, i) => i * 20);
    const keys = Array.from({ length: 120 }, (_, i) => i * 499 + 7);
    const marks = [...events, ...keys].sort((a, b) => a - b);
    const paints: number[] = [];
    let waiting: number[] = [];
    let latest = 0;
    let now = 0;
    let i = 0;
    while (i < marks.length || clock.dirty) {
      const mark = marks[i] ?? Number.POSITIVE_INFINITY;
      const due = clock.dueAt(now) ?? Number.POSITIVE_INFINITY;
      if (mark < due) {
        now = mark;
        clock.mark(now);
        waiting.push(now);
        i += 1;
      } else {
        now = due;
        clock.painted(now);
        paints.push(now);
        for (const at of waiting) latest = Math.max(latest, now - at);
        waiting = [];
      }
    }
    expect(latest).toBeLessThanOrEqual(FRAME_MS);
    for (let p = 1; p < paints.length; p++)
      expect((paints[p] ?? 0) - (paints[p - 1] ?? 0)).toBeGreaterThanOrEqual(
        FRAME_MS,
      );
    for (const start of paints) {
      const inSecond = paints.filter((p) => p >= start && p < start + 1000);
      expect(inSecond.length).toBeLessThanOrEqual(10);
    }
  });
});
