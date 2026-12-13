// One meaning per symbol (OUTPUT.md §1). A new glyph goes into OUTPUT.md and
// this table first.
import type { Color } from "./style.js";
import type { SymbolName } from "./text.js";

export interface SymbolLook {
  readonly glyph: string;
  readonly color: Color | null;
  /** Printed instead of the glyph in plain mode and without UTF-8. */
  readonly word: string;
}

export const symbols: Readonly<Record<SymbolName, SymbolLook>> = {
  done: { glyph: "✓", color: "green", word: "ok" },
  failed: { glyph: "✕", color: "red", word: "fail" },
  attention: { glyph: "!", color: "yellow", word: "warn" },
  retrying: { glyph: "↻", color: null, word: "retry" },
  live: { glyph: "●", color: "green", word: "live" },
  offline: { glyph: "○", color: "bright-black", word: "off" },
  answer: { glyph: "›", color: "green", word: "ask" },
  flowsTo: { glyph: "→", color: null, word: "->" },
  next: { glyph: "┃", color: "green", word: "next" },
  added: { glyph: "+", color: "green", word: "add" },
  changed: { glyph: "~", color: "yellow", word: "edit" },
  removed: { glyph: "-", color: "red", word: "del" },
  // koopla dev only (spec cli-dev §12.1).
  waiting: { glyph: "◌", color: "bright-black", word: "wait" },
  paused: { glyph: "❚", color: "bright-black", word: "pause" },
  none: { glyph: "–", color: "bright-black", word: "none" },
};

/** The word that heads an error block in plain mode. */
export const ERROR_WORD = "error";

/** Plain mode prints symbol words in a fixed column this wide. */
export const WORD_COLUMN = 6;

/** Glyphs that only one block uses, with their plain forms. */
export const marks = {
  selected: { glyph: "◉", color: "green", word: "[x]" },
  unselected: { glyph: "◯", color: "bright-black", word: "[ ]" },
  separator: { glyph: " · ", color: null, word: ", " },
  more: { glyph: "…", color: null, word: "..." },
  // A choose list's hidden rows: "↑ 3 more · ↓ 43 more" (spec cli-init §3.4).
  above: { glyph: "↑", color: "bright-black", word: "above" },
  below: { glyph: "↓", color: "bright-black", word: "below" },
  // The text cursor of a full-screen input, such as koopla dev's filter.
  cursor: { glyph: "▌", color: null, word: "_" },
} as const satisfies Record<string, SymbolLook>;

export type MarkName = keyof typeof marks;

/** A mark as text: its glyph, or its word without UTF-8. */
export function markText(name: MarkName, glyphs: boolean): string {
  return glyphs ? marks[name].glyph : marks[name].word;
}

/**
 * Hidden rows of a list, in OUTPUT.md §1's list form: "↑ 3 more · ↓ 43
 * more", or "3 more above, 43 more below" without UTF-8. Only the parts
 * that aren't 0; "" when nothing is hidden.
 */
export function hiddenCounts(
  above: number,
  below: number,
  glyphs: boolean,
): string {
  const parts = glyphs
    ? [
        above > 0 ? `${marks.above.glyph} ${String(above)} more` : "",
        below > 0 ? `${marks.below.glyph} ${String(below)} more` : "",
      ]
    : [
        above > 0 ? `${String(above)} more ${marks.above.word}` : "",
        below > 0 ? `${String(below)} more ${marks.below.word}` : "",
      ];
  return parts
    .filter((part) => part !== "")
    .join(markText("separator", glyphs));
}

/** Spinner frames (OUTPUT.md §6), and the ASCII ones used without UTF-8. */
export const spinnerFrames = {
  glyphs: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  words: ["-", "\\", "|", "/"],
} as const;

/** The spinner's frame at a step, for a screen that draws it itself. */
export function spinnerFrame(step: number, glyphs: boolean): string {
  const frames = glyphs ? spinnerFrames.glyphs : spinnerFrames.words;
  const at =
    ((Math.floor(step) % frames.length) + frames.length) % frames.length;
  return frames[at] ?? frames[0];
}

/** A sparkline's eight heights, lowest first (spec cli-dev §12.1). */
export const SPARK_BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;

/**
 * Values as a sparkline, one cell each, scaled to their own maximum: 0 is
 * the lowest block and the maximum the highest. Without UTF-8 a sparkline
 * is hidden, so this is "" (spec cli-dev §12).
 */
export function sparkline(values: readonly number[], glyphs: boolean): string {
  if (!glyphs) return "";
  const max = Math.max(0, ...values);
  const top = SPARK_BLOCKS.length - 1;
  return values
    .map((value) => {
      const level = max > 0 ? Math.round((Math.max(0, value) / max) * top) : 0;
      return SPARK_BLOCKS[level] ?? SPARK_BLOCKS[0];
    })
    .join("");
}

/** One set of frame lines: corners, the top and bottom, and the sides. */
export interface FrameLines {
  readonly topLeft: string;
  readonly topRight: string;
  readonly bottomLeft: string;
  readonly bottomRight: string;
  /** The top and bottom border. */
  readonly across: string;
  /** The left and right border, and the status bar's separator. */
  readonly down: string;
}

/**
 * Pane frames (spec cli-dev §3.2, §12.1): light rounded, heavy for the
 * focused pane, and ASCII without UTF-8, where = marks the focused pane's
 * top and bottom. A heavy ┃ here is a frame, not the Next block's mark.
 */
export const frameLines = {
  light: {
    topLeft: "╭",
    topRight: "╮",
    bottomLeft: "╰",
    bottomRight: "╯",
    across: "─",
    down: "│",
  },
  heavy: {
    topLeft: "┏",
    topRight: "┓",
    bottomLeft: "┗",
    bottomRight: "┛",
    across: "━",
    down: "┃",
  },
  ascii: {
    topLeft: "+",
    topRight: "+",
    bottomLeft: "+",
    bottomRight: "+",
    across: "-",
    down: "|",
  },
  asciiFocused: {
    topLeft: "+",
    topRight: "+",
    bottomLeft: "+",
    bottomRight: "+",
    across: "=",
    down: "|",
  },
} as const satisfies Record<string, FrameLines>;
