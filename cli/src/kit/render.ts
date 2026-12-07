// Text to strings: escaping data, measuring width, styling, dropping details
// and wrapping (OUTPUT.md §8). Only the kit writes escape sequences.
import stringWidth from "string-width";
import type { PlainMode, PrettyMode } from "./mode.js";
import { paint, roleColor, type Color } from "./style.js";
import { marks, symbols, type SymbolLook } from "./symbols.js";
import {
  itemsOf,
  kooplaLine,
  type Span,
  type SymbolName,
  type Text,
} from "./text.js";

/** How a non-JSON stream looks. */
export interface Look {
  readonly pretty: boolean;
  readonly color: boolean;
  readonly glyphs: boolean;
  /** The width to fit lines to, or null to never shorten or wrap. */
  readonly width: number | null;
  /** How koopla commands are printed: "npx koopla" or "koopla". */
  readonly runner: string;
}

export function lookOf(mode: PrettyMode | PlainMode, runner: string): Look {
  return mode.kind === "pretty"
    ? {
        pretty: true,
        color: true,
        glyphs: mode.glyphs,
        width: mode.width,
        runner,
      }
    : { pretty: false, color: false, glyphs: false, width: null, runner };
}

/** A run of text in one colour. Atomic pieces are never broken or cut. */
export interface Piece {
  readonly text: string;
  readonly color: Color | null;
  readonly atomic: boolean;
}

export const piece = (
  text: string,
  color: Color | null = null,
  atomic = true,
): Piece => ({
  text,
  color,
  atomic,
});

// CSI and OSC sequences, and single-character escapes such as ESC c.
const SEQUENCES =
  // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u009b[0-?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/gu;
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/gu;

/**
 * Makes data safe to print: strips ANSI and OSC sequences and shows other
 * control characters as \x1b-style escapes, so no data can move the cursor,
 * change colours or forge a line.
 */
export function escapeData(text: string): string {
  return text
    .replace(SEQUENCES, "")
    .replace(
      CONTROLS,
      (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`,
    );
}

/** A symbol as a piece: its glyph, or its word when glyphs are off. */
export function symbolPiece(name: SymbolName, look: Look): Piece {
  return markPiece(symbols[name], look);
}

export function markPiece(mark: SymbolLook, look: Look): Piece {
  return piece(
    look.glyphs ? mark.glyph : mark.word,
    look.color ? mark.color : null,
  );
}

/** The symbol that starts a line: "✓ " pretty, "ok    " plain. */
export function leadPiece(name: SymbolName | null, look: Look): Piece[] {
  if (name === null) return [];
  const mark = symbols[name];
  if (look.glyphs)
    return [piece(mark.glyph, look.color ? mark.color : null), piece(" ")];
  return [
    piece(mark.word, look.color ? mark.color : null),
    piece(" ".repeat(Math.max(1, 6 - mark.word.length))),
  ];
}

export const separator = (look: Look): Piece =>
  piece(
    look.glyphs ? marks.separator.glyph : marks.separator.word,
    look.color ? "bright-black" : null,
  );

/**
 * The pieces of a Text. Plain strings take the base colour. A detail or
 * advice span that follows a subject, a type, another detail or a word gets
 * the kit's separator, so
 * [t.detail("3 actions"), t.detail("2 events")] reads "3 actions · 2 events",
 * or "3 actions, 2 events" in plain mode. Advice keeps the default colour:
 * nothing needed in order to act is only dim (OUTPUT.md §2).
 */
export function piecesOf(
  text: Text,
  look: Look,
  base: Color | null = null,
): Piece[] {
  const pieces: Piece[] = [];
  let previous: string | Span | undefined;
  for (const item of itemsOf(text)) {
    if (typeof item === "string") {
      // Spaces between spans carry no style: Plan, then " for koopla.json".
      const styled = look.color && item.trim() !== "" ? base : null;
      pieces.push(piece(escapeData(item), styled, false));
    } else {
      // So does one that follows words with no space before it:
      // ["isn't a hub address", t.detail("use https://")].
      const follows =
        (typeof previous === "object" &&
          (previous.role === "detail" ||
            previous.role === "subject" ||
            previous.role === "type")) ||
        (typeof previous === "string" && /[\p{L}\p{N}]$/u.test(previous));
      if ((item.role === "detail" || item.role === "advice") && follows)
        pieces.push(separator(look));
      const rendered = spanPiece(item, look);
      // A symbol with no colour of its own, like ↻, takes the text's
      // colour. → is never dim (OUTPUT.md §1), so it keeps the default.
      const inherits =
        item.role === "symbol" &&
        rendered.color === null &&
        !(item.text === "flowsTo" && base === "bright-black");
      pieces.push(
        inherits ? { ...rendered, color: look.color ? base : null } : rendered,
      );
    }
    previous = item;
  }
  return pieces;
}

/** Koopla's own sites show without https:// in pretty mode (OUTPUT.md §5). */
const KOOPLA_LINK = /^https:\/\/(?=koopla\.dev\b|github\.com\/koopla-dev\b)/u;

function spanPiece(span: Span, look: Look): Piece {
  if (span.role === "symbol") return symbolPiece(span.text as SymbolName, look);
  const color = look.color ? roleColor[span.role] : null;
  const text = escapeData(span.text);
  switch (span.role) {
    case "koopla":
      return piece(kooplaLine({ ...span, text }, look.runner), color);
    case "link":
      return piece(look.pretty ? text.replace(KOOPLA_LINK, "") : text, color);
    case "detail":
    case "advice":
      return piece(text, color, false);
    default:
      return piece(text, color);
  }
}

/** Display width in terminal cells. */
export function widthOf(pieces: readonly Piece[]): number {
  return pieces.reduce((sum, p) => sum + stringWidth(p.text), 0);
}

export function cells(text: string): number {
  return stringWidth(text);
}

/** Pieces to a string, with colour when the look has it. */
export function paintPieces(pieces: readonly Piece[], look: Look): string {
  return pieces
    .map((p) => (look.color ? paint(p.text, p.color) : p.text))
    .join("");
}

export interface FitInput {
  /** The start of the first line: indent and symbol. */
  readonly lead: readonly Piece[];
  /** Where later lines start, in cells. */
  readonly hang: number;
  readonly body: readonly Piece[];
  /** Detail items, dropped from the end when the line is too wide. */
  readonly details?: readonly (readonly Piece[])[];
  /** What goes between the body and the details. */
  readonly gap?: readonly Piece[];
}

/**
 * Lays one logical line out in the look's width: drops whole detail items
 * from the end (marking the drop with …), then wraps the body at spaces with
 * a hanging indent. Atomic pieces are never broken. Without a width, the
 * line is returned whole.
 */
export function fit(input: FitInput, look: Look): string[] {
  const details = input.details ?? [];
  const tail = (
    kept: readonly (readonly Piece[])[],
    dropped: boolean,
    gap = true,
  ): Piece[] => {
    if (kept.length === 0 && !dropped) return [];
    const out: Piece[] = gap ? [...(input.gap ?? [])] : [];
    kept.forEach((item, i) => {
      if (i > 0) out.push(separator(look));
      out.push(...item);
    });
    if (dropped) {
      const more = look.glyphs ? marks.more.glyph : marks.more.word;
      out.push(
        piece(
          kept.length > 0 ? ` ${more}` : more,
          look.color ? "bright-black" : null,
        ),
      );
    }
    return out;
  };
  const whole = [...input.lead, ...input.body, ...tail(details, false)];
  if (look.width === null || widthOf(whole) <= look.width) {
    return [paintPieces(whole, look)];
  }
  const width = look.width;
  const fits = (pieces: readonly Piece[], from = 0): boolean =>
    from + widthOf(pieces) <= width;
  const keep = (
    from: number,
    before: readonly Piece[],
    gap = true,
  ): Piece[] => {
    // Drop whole detail items from the end until the rest fits.
    for (let n = details.length; n >= 0; n--) {
      const end = tail(details.slice(0, n), n < details.length, gap);
      if (fits([...before, ...end], from)) return end;
    }
    return tail([], details.length > 0, gap);
  };

  const oneLine = [...input.lead, ...input.body];
  const end = keep(0, oneLine);
  if (fits([...oneLine, ...end]))
    return [paintPieces([...oneLine, ...end], look)];

  // Still too wide: wrap the body at spaces, then end with the details that fit.
  const lines: Piece[][] = [];
  let current: Piece[] = [...input.lead];
  let used = widthOf(current);
  let fresh = true;
  const indent = piece(" ".repeat(input.hang));
  for (const word of wordsOf(input.body)) {
    const w = widthOf(word.pieces);
    // A word that doesn't fit starts a new line, even one wider than the
    // line itself, which then starts at the hanging indent.
    if (!fresh && word.space !== "" && used + word.space.length + w > width) {
      lines.push(current);
      current = [indent];
      used = input.hang;
      fresh = true;
    }
    if (!fresh && word.space !== "") {
      // A space between two words of one colour takes that colour, so the
      // run paints as one span instead of a span per word.
      const before = current.at(-1)?.color;
      const color = before === word.pieces[0]?.color ? (before ?? null) : null;
      current.push(piece(word.space, color, false));
      used += word.space.length;
    }
    current.push(...word.pieces);
    // A word wider than the terminal is printed whole and soft-wrapped by
    // the terminal, so the cursor ends where the terminal puts it.
    used += w;
    if (used > width) used %= width;
    fresh = false;
  }
  const last = keep(used, []);
  if (fits(last, used)) {
    current.push(...last);
  } else {
    // The details go on a line of their own, under the body.
    lines.push(current);
    current = [indent, ...keep(input.hang, [], false)];
  }
  lines.push(current);
  return lines.map((line) => paintPieces(joinRuns(line), look));
}

/** Joins neighbouring pieces of one colour into one piece. */
function joinRuns(line: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const p of line) {
    const last = out.at(-1);
    if (last !== undefined && last.color !== null && last.color === p.color)
      out[out.length - 1] = piece(last.text + p.text, p.color, false);
    else out.push(p);
  }
  return out;
}

interface Word {
  readonly pieces: Piece[];
  /** The spaces before it, kept as written when the line doesn't break. */
  readonly space: string;
}

/** Splits pieces into words at the spaces of non-atomic pieces. */
function wordsOf(pieces: readonly Piece[]): Word[] {
  const words: Word[] = [];
  let current: Piece[] = [];
  let space = "";
  const flush = (): void => {
    if (current.length > 0) words.push({ pieces: current, space });
    current = [];
    space = "";
  };
  for (const p of pieces) {
    if (p.atomic) {
      current.push(p);
      continue;
    }
    const parts = p.text.split(/( +)/u);
    parts.forEach((part) => {
      if (part === "") return;
      if (part.trim() === "") {
        flush();
        space = part;
        return;
      }
      current.push(piece(part, p.color, false));
    });
  }
  flush();
  if (words[0] !== undefined) words[0] = { ...words[0], space: "" };
  return words;
}

/** The width of the widest word in pieces, as fit wraps them. */
export function widestWord(pieces: readonly Piece[]): number {
  return Math.max(0, ...wordsOf(pieces).map((word) => widthOf(word.pieces)));
}

/** Pads pieces with spaces to a width in cells. */
export function padTo(pieces: readonly Piece[], width: number): Piece[] {
  const missing = width - widthOf(pieces);
  return missing > 0 ? [...pieces, piece(" ".repeat(missing))] : [...pieces];
}
