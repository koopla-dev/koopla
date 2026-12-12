// A full screen as a grid of cells (ADR-0033 §6). Each cell holds one
// grapheme, its width in cells and its style. Text goes in through the kit's
// roles and sanitiser, so nothing written here can move the cursor, and a
// wide character never straddles a column edge.
import stringWidth from "string-width";
import { piecesOf, type Look } from "../render.js";
import { roleColor, type Color } from "../style.js";
import { marks } from "../symbols.js";
import { itemsOf, type Role, type Span, type Text } from "../text.js";

/**
 * What sits behind a cell's text, beyond OUTPUT.md §2's colours (spec
 * cli-dev §12). paint.ts decides how each looks with and without colour.
 *
 * - bar: the status bar, black text on green
 * - selection: the selected row, black text on green
 * - segment: the status bar's "koopla dev", green text on black
 * - reverse: reverse video, such as the help bar's key caps
 */
export type Ground = "bar" | "selection" | "segment" | "reverse";

export interface CellStyle {
  /** The foreground; "bold-white" is bold in the default colour. */
  readonly color: Color | null;
  readonly bold: boolean;
  readonly ground: Ground | null;
}

export interface Cell {
  /** One grapheme, or "" for the second cell of a wide one. */
  readonly text: string;
  /** 1, 2 for a wide grapheme, 0 for the cell a wide one covers. */
  readonly width: 0 | 1 | 2;
  readonly style: CellStyle;
}

export interface Rect {
  readonly row: number;
  readonly col: number;
  readonly width: number;
  readonly height: number;
}

export interface GridOptions {
  /** A UTF-8 locale: false cuts with "..." and prints symbols as words. */
  readonly glyphs?: boolean;
  /** How koopla commands are printed: "npx koopla" or "koopla". */
  readonly runner?: string;
}

export interface WriteOptions {
  /** At most this many cells; longer text is cut with … Default: to the edge. */
  readonly max?: number;
  /** "right" ends the text at col + max. */
  readonly align?: "left" | "right";
  /** Behind the text, such as the selection. */
  readonly ground?: Ground;
  /** Bold, on top of what the text's roles say. */
  readonly bold?: boolean;
  /** The role of plain strings in the text: default fg when not given. */
  readonly tone?: Role;
}

/** A run of text in one style, as the kit's own blocks lay it out. */
export interface StyledRun {
  readonly text: string;
  readonly style: CellStyle;
}

export const PLAIN: CellStyle = { color: null, bold: false, ground: null };

const BLANK: Cell = { text: " ", width: 1, style: PLAIN };

const segmenter = new Intl.Segmenter();

export function sameStyle(a: CellStyle, b: CellStyle): boolean {
  return a.color === b.color && a.bold === b.bold && a.ground === b.ground;
}

export function sameCell(a: Cell, b: Cell): boolean {
  return (
    a.text === b.text && a.width === b.width && sameStyle(a.style, b.style)
  );
}

export class Grid {
  readonly #rows: Cell[][];
  readonly #look: Look;

  constructor(
    readonly width: number,
    readonly height: number,
    options: GridOptions = {},
  ) {
    this.#rows = Array.from({ length: Math.max(0, height) }, () =>
      Array.from({ length: Math.max(0, width) }, () => BLANK),
    );
    this.#look = {
      pretty: true,
      color: true,
      glyphs: options.glyphs ?? true,
      width: null,
      runner: options.runner ?? "koopla",
    };
  }

  get glyphs(): boolean {
    return this.#look.glyphs;
  }

  /** The cell at (row, col); a blank one outside the grid. */
  cell(row: number, col: number): Cell {
    return this.#rows[row]?.[col] ?? BLANK;
  }

  /** A row's cells, left to right. */
  cells(row: number): readonly Cell[] {
    return this.#rows[row] ?? [];
  }

  /** A row's text as it shows, without styles. */
  text(row: number): string {
    return this.cells(row)
      .map((cell) => cell.text)
      .join("");
  }

  /**
   * Writes text at (row, col) and returns the cells it took. The text is
   * sanitised (OUTPUT.md §8, with tabs and newlines as \t and \n), measured
   * in cells, and cut at max with … when it is wider. A wide character that
   * would straddle the cut or the edge is left out and the gap padded, so a
   * cut text fills exactly max cells.
   */
  write(
    row: number,
    col: number,
    text: Text,
    options: WriteOptions = {},
  ): number {
    return this.writeRuns(row, col, this.runsOf(text, options), options);
  }

  /** Text as styled runs, after sanitising: what write() lays out. */
  runsOf(
    text: Text,
    options: Pick<WriteOptions, "ground" | "bold" | "tone"> = {},
  ): StyledRun[] {
    const base = options.tone === undefined ? null : roleColor[options.tone];
    return piecesOf(visible(text), this.#look, base).map((piece) => ({
      text: piece.text,
      style: {
        color: piece.color,
        bold: options.bold === true,
        ground: options.ground ?? null,
      },
    }));
  }

  /** Lays out styled runs at (row, col), as write() does. */
  writeRuns(
    row: number,
    col: number,
    runs: readonly StyledRun[],
    options: Pick<WriteOptions, "max" | "align"> = {},
  ): number {
    if (row < 0 || row >= this.height || col >= this.width) return 0;
    const room = this.width - col;
    const max = Math.min(options.max ?? room, room);
    if (max <= 0) return 0;
    const laid = layout(
      runs,
      max,
      this.#look.glyphs ? marks.more.glyph : marks.more.word,
    );
    const used = laid.reduce((sum, cell) => sum + cell.width, 0);
    let at = options.align === "right" ? col + max - used : col;
    for (const cell of laid) {
      this.put(row, at, cell);
      at += cell.width;
    }
    return used;
  }

  /** Fills a rectangle with spaces in a style, such as a selected row's ground. */
  fill(rect: Rect, style: Partial<CellStyle> = {}): void {
    const cell: Cell = { text: " ", width: 1, style: { ...PLAIN, ...style } };
    for (let r = rect.row; r < rect.row + rect.height; r++)
      for (let c = rect.col; c < rect.col + rect.width; c++)
        this.put(r, c, cell);
  }

  /**
   * Sets one cell. A wide cell takes the next one too, and a wide character
   * that this write cuts in half becomes a space, so no half of one is left.
   */
  put(row: number, col: number, cell: Cell): void {
    const cells = this.#rows[row];
    if (cells === undefined || col < 0 || col >= this.width) return;
    if (cell.width === 0) return;
    if (cell.width === 2 && col + 1 >= this.width) {
      this.put(row, col, { text: " ", width: 1, style: cell.style });
      return;
    }
    this.#split(cells, col);
    cells[col] = cell;
    if (cell.width === 2) {
      this.#split(cells, col + 1);
      cells[col + 1] = { text: "", width: 0, style: cell.style };
    }
  }

  /** Breaks the wide character that covers col, leaving spaces. */
  #split(cells: Cell[], col: number): void {
    const here = cells[col];
    if (here === undefined) return;
    if (here.width === 0 && col > 0) {
      const lead = cells[col - 1];
      if (lead !== undefined)
        cells[col - 1] = { text: " ", width: 1, style: lead.style };
      cells[col] = { text: " ", width: 1, style: here.style };
    } else if (here.width === 2) {
      const next = cells[col + 1];
      if (next !== undefined)
        cells[col + 1] = { text: " ", width: 1, style: next.style };
    }
  }
}

/** Text's width in cells, after sanitising, as write() measures it. */
export function measure(text: Text, options: GridOptions = {}): number {
  const grid = new Grid(0, 0, options);
  return grid
    .runsOf(text)
    .reduce(
      (sum, run) => sum + graphemes(run.text).reduce((w, g) => w + g.width, 0),
      0,
    );
}

/** Tabs and newlines in data show as \t and \n (spec cli-dev §15). */
function visible(text: Text): Text {
  const show = (s: string): string =>
    s.replaceAll("\t", "\\t").replaceAll("\n", "\\n");
  return itemsOf(text).map((item): string | Span =>
    typeof item === "string"
      ? show(item)
      : item.role === "symbol"
        ? item
        : { ...item, text: show(item.text) },
  );
}

interface Grapheme {
  readonly text: string;
  readonly width: 1 | 2;
}

/**
 * Graphemes and their widths. Intl.Segmenter keeps combining marks with
 * their base; a zero-width grapheme on its own joins the one before it, or
 * is dropped when nothing comes before it.
 */
function graphemes(text: string): Grapheme[] {
  const out: Grapheme[] = [];
  for (const { segment } of segmenter.segment(text)) {
    const width = stringWidth(segment);
    if (width === 0) {
      const last = out.pop();
      if (last !== undefined) out.push({ ...last, text: last.text + segment });
      continue;
    }
    out.push({ text: segment, width: width >= 2 ? 2 : 1 });
  }
  return out;
}

/** Runs as cells, cut at max with the ellipsis when they're wider. */
function layout(
  runs: readonly StyledRun[],
  max: number,
  ellipsis: string,
): Cell[] {
  const all: Cell[] = runs.flatMap((run) =>
    graphemes(run.text).map((g) => ({
      text: g.text,
      width: g.width,
      style: run.style,
    })),
  );
  const total = all.reduce((sum, cell) => sum + cell.width, 0);
  if (total <= max) return all;
  const more = graphemes(ellipsis);
  const moreWidth = more.reduce((sum, g) => sum + g.width, 0);
  const room = max >= moreWidth ? max - moreWidth : max;
  const kept: Cell[] = [];
  let used = 0;
  for (const cell of all) {
    if (used + cell.width > room) break;
    kept.push(cell);
    used += cell.width;
  }
  const style = all[kept.length]?.style ?? PLAIN;
  if (max >= moreWidth)
    for (const g of more) {
      kept.push({ text: g.text, width: g.width, style });
      used += g.width;
    }
  // A wide character that didn't fit leaves a gap: pad it, so the cut text
  // fills max exactly.
  for (; used < max; used++) kept.push({ text: " ", width: 1, style });
  return kept;
}
