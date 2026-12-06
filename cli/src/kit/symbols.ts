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
} as const satisfies Record<string, SymbolLook>;

/** Spinner frames (OUTPUT.md §6), and the ASCII ones used without UTF-8. */
export const spinnerFrames = {
  glyphs: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  words: ["-", "\\", "|", "/"],
} as const;
