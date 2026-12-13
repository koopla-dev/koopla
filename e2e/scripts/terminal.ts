// A real terminal's screen, for dev-load.ts's screenshot (spec cli-dev
// §17): the output koopla dev wrote to its pseudo-terminal, replayed into a
// grid of cells, and the grid drawn as an SVG in the tokens' terminal
// colours. It knows only the sequences the kit's screen writes
// (cli/src/kit/screen/paint.ts, terminal.ts): cursor moves, SGR, clearing,
// and the modes for the alternate screen, the cursor, the mouse and
// synchronized output. Anything else on the alternate screen is an error,
// so the picture can't silently differ from what a terminal shows.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "../src/paths.ts";

/** The colours SGR sets: the kit's 16-colour-safe names (OUTPUT.md §2). */
export type Ink =
  "green" | "red" | "yellow" | "blue" | "bright-black" | "black";

export interface Pen {
  readonly fg: Ink | null;
  readonly bg: "green" | "black" | null;
  readonly bold: boolean;
  readonly reverse: boolean;
}

export interface Cell {
  /** One grapheme, or "" for the cell a wide one covers. */
  readonly text: string;
  readonly pen: Pen;
}

const BLANK: Pen = { fg: null, bg: null, bold: false, reverse: false };

const FG: Readonly<Record<string, Ink>> = {
  "30": "black",
  "31": "red",
  "32": "green",
  "33": "yellow",
  "34": "blue",
  "90": "bright-black",
};

/** The modes the kit sets and resets, which change nothing in the cells. */
const QUIET_MODES = new Set(["25", "1000", "1002", "1003", "1006", "2026"]);

/**
 * East Asian wide and emoji graphemes take 2 cells. An approximation of
 * string-width, which the kit uses: enough for the names a load run shows.
 */
const WIDE =
  /\p{Extended_Pictographic}|[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3FFFD}]/u;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/** The alternate screen of a terminal of a fixed size, as output reaches it. */
export class Screen {
  private cells: Cell[][];
  private row = 0;
  private col = 0;
  private pen: Pen = BLANK;
  private alternate = false;
  /** An escape sequence split across two writes. */
  private rest = "";

  constructor(
    readonly columns: number,
    readonly rows: number,
  ) {
    this.cells = this.blank();
  }

  /** Feeds output, in the order the terminal got it. */
  write(chunk: string): void {
    const text = this.rest + chunk;
    this.rest = "";
    let at = 0;
    while (at < text.length) {
      const esc = text.indexOf("\u001b", at);
      const plain = esc === -1 ? text.slice(at) : text.slice(at, esc);
      this.print(plain);
      if (esc === -1) return;
      // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
      const match = /^\u001b\[(\??)([0-9;]*)([A-Za-z])/u.exec(text.slice(esc));
      if (match === null) {
        // Incomplete: wait for the rest of it.
        // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
        if (/^\u001b(\[\??[0-9;]*)?$/u.test(text.slice(esc))) {
          this.rest = text.slice(esc);
          return;
        }
        if (this.alternate) {
          this.fail(
            `an unknown sequence ${JSON.stringify(text.slice(esc, esc + 8))}`,
          );
        }
        at = esc + 1;
        continue;
      }
      const [whole, privateMode, params, final] = match as unknown as [
        string,
        string,
        string,
        string,
      ];
      this.csi(privateMode === "?", params, final);
      at = esc + whole.length;
    }
  }

  /** The alternate screen's cells, row by row. */
  grid(): readonly (readonly Cell[])[] {
    return this.cells;
  }

  /** The screen as plain text, one line per row, for the report. */
  text(): string {
    return this.cells
      .map((row) =>
        row
          .map((cell) => cell.text)
          .join("")
          .trimEnd(),
      )
      .join("\n");
  }

  private blank(): Cell[][] {
    return Array.from({ length: this.rows }, () =>
      Array.from({ length: this.columns }, () => ({ text: " ", pen: BLANK })),
    );
  }

  private print(text: string): void {
    // The normal screen holds the start lines and spinners: not drawn.
    if (!this.alternate || text === "") return;
    for (const { segment } of segmenter.segment(text)) {
      if (segment === "\r" || segment === "\n" || segment === "\r\n") {
        this.fail("a line break: the screen only moves the cursor");
      }
      const width = WIDE.test(segment) ? 2 : 1;
      if (this.row >= this.rows || this.col + width > this.columns) continue;
      const line = this.cells[this.row];
      if (line === undefined) continue;
      line[this.col] = { text: segment, pen: this.pen };
      if (width === 2) line[this.col + 1] = { text: "", pen: this.pen };
      this.col += width;
    }
  }

  private csi(privateMode: boolean, params: string, final: string): void {
    if (privateMode) {
      if (final !== "h" && final !== "l") this.fail(`CSI ?${params}${final}`);
      if (params === "1049") {
        this.alternate = final === "h";
        if (this.alternate) this.cells = this.blank();
      } else if (!QUIET_MODES.has(params)) this.fail(`CSI ?${params}${final}`);
      return;
    }
    switch (final) {
      case "H": {
        const [row = "1", col = "1"] = params.split(";");
        this.row = Number(row || "1") - 1;
        this.col = Number(col || "1") - 1;
        return;
      }
      case "m":
        this.sgr(params);
        return;
      case "J":
        if (params === "2" && this.alternate) this.cells = this.blank();
        return;
      case "K":
        // The spinner's line clear, on the normal screen only.
        if (this.alternate) this.fail(`CSI ${params}K`);
        return;
      case "G":
      case "A":
        // The start steps' spinner, on the normal screen only.
        if (this.alternate) this.fail(`CSI ${params}${final}`);
        return;
      default:
        if (this.alternate) this.fail(`CSI ${params}${final}`);
    }
  }

  private sgr(params: string): void {
    let pen = this.pen;
    for (const code of (params === "" ? "0" : params).split(";")) {
      if (code === "0") pen = BLANK;
      else if (code === "1") pen = { ...pen, bold: true };
      else if (code === "7") pen = { ...pen, reverse: true };
      else if (code === "22") pen = { ...pen, bold: false };
      else if (code === "39") pen = { ...pen, fg: null };
      else if (code === "42") pen = { ...pen, bg: "green" };
      else if (code === "40") pen = { ...pen, bg: "black" };
      else if (code in FG) pen = { ...pen, fg: FG[code] ?? null };
      else if (this.alternate) this.fail(`SGR ${code}`);
    }
    this.pen = pen;
  }

  private fail(what: string): never {
    throw new Error(
      `The screen wrote ${what}, which terminal.ts doesn't know.`,
    );
  }
}

/** The colours a screenshot uses, from design/tokens.json. */
export interface Palette {
  /** The terminal's background: color.bg.sidebar, the terminal panes'. */
  readonly background: string;
  /** The default foreground: color.terminal.bold-white. */
  readonly foreground: string;
  readonly ink: Readonly<Record<Ink, string>>;
}

/** Reads the palette from the tokens, resolving {references}. */
export function paletteOf(
  tokensFile = join(root, "design/tokens.json"),
): Palette {
  const tokens = JSON.parse(readFileSync(tokensFile, "utf8")) as unknown;
  const at = (path: string): string => {
    let node: unknown = tokens;
    for (const key of path.split(".")) {
      node = (node as Record<string, unknown> | undefined)?.[key];
    }
    const value = (node as { $value?: unknown } | undefined)?.$value;
    if (typeof value !== "string") {
      throw new Error(`${path} isn't a colour in design/tokens.json`);
    }
    const reference = /^\{(.+)\}$/u.exec(value);
    return reference?.[1] === undefined ? value : at(reference[1]);
  };
  return {
    background: at("color.bg.sidebar"),
    foreground: at("color.terminal.bold-white"),
    ink: {
      green: at("color.terminal.green"),
      red: at("color.terminal.red"),
      yellow: at("color.terminal.yellow"),
      blue: at("color.terminal.blue"),
      "bright-black": at("color.terminal.bright-black"),
      // Black text sits on the green bar: the page colour, as on the board.
      black: at("color.bg.canvas"),
    },
  };
}

/** One cell's size in the SVG, in px: the board's 160 × 44 at 14 px. */
const CELL_W = 8.4;
const CELL_H = 19;
const FONT_SIZE = 14;
const PAD = 16;

const escapeXml = (text: string): string =>
  text.replace(/[<>&"]/gu, (c) => `&#${String(c.codePointAt(0))};`);

/** The screen as an SVG: each run of one style a rect and a text. */
export function svgOf(screen: Screen, palette: Palette): string {
  const width = screen.columns * CELL_W + 2 * PAD;
  const height = screen.rows * CELL_H + 2 * PAD;
  const colours = (pen: Pen): { fg: string; bg: string | null } => {
    const fg = pen.fg === null ? palette.foreground : palette.ink[pen.fg];
    const bg =
      pen.bg === "green"
        ? palette.ink.green
        : pen.bg === "black"
          ? palette.ink.black
          : null;
    if (!pen.reverse) return { fg, bg };
    return { fg: bg ?? palette.background, bg: fg };
  };
  const parts: string[] = [];
  screen.grid().forEach((line, row) => {
    const y = PAD + row * CELL_H;
    // Backgrounds: one rect per run of a style that has one.
    let col = 0;
    while (col < line.length) {
      const pen = line[col]?.pen ?? BLANK;
      let end = col;
      while (end < line.length && line[end]?.pen === pen) end += 1;
      const { bg } = colours(pen);
      if (bg !== null) {
        parts.push(
          `<rect x="${(PAD + col * CELL_W).toFixed(1)}" y="${String(y)}" width="${((end - col) * CELL_W).toFixed(1)}" height="${String(CELL_H)}" fill="${bg}"/>`,
        );
      }
      col = end;
    }
    // Text: one element per run of non-blank cells in one style, placed at
    // its column and fitted to its cells, so a fallback font can't drift.
    col = 0;
    while (col < line.length) {
      const pen = line[col]?.pen ?? BLANK;
      if ((line[col]?.text ?? " ") === " ") {
        col += 1;
        continue;
      }
      let end = col;
      let text = "";
      while (
        end < line.length &&
        line[end]?.pen === pen &&
        (line[end]?.text ?? " ") !== " "
      ) {
        text += line[end]?.text ?? "";
        end += 1;
      }
      const { fg } = colours(pen);
      parts.push(
        `<text x="${(PAD + col * CELL_W).toFixed(1)}" y="${(y + CELL_H * 0.72).toFixed(1)}" fill="${fg}"${pen.bold ? ' font-weight="700"' : ""} textLength="${((end - col) * CELL_W).toFixed(1)}" lengthAdjust="spacingAndGlyphs">${escapeXml(text)}</text>`,
      );
      col = end;
    }
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(0)}" height="${String(height)}" viewBox="0 0 ${width.toFixed(0)} ${String(height)}">`,
    `<rect width="100%" height="100%" fill="${palette.background}"/>`,
    `<g font-family="'Geist Mono', ui-monospace, Menlo, monospace" font-size="${String(FONT_SIZE)}">`,
    ...parts,
    "</g>",
    "</svg>",
    "",
  ].join("\n");
}
