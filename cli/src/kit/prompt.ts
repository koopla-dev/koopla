// The three prompts, on stderr, only in a terminal (OUTPUT.md §7, ADR-0006
// §3.3). confirm and input read a line with node:readline; choose reads
// keypresses in raw mode.
import { Writable } from "node:stream";
import { createInterface, emitKeypressEvents } from "node:readline";
import { CancelledError } from "./errors.js";
import type { InputStream, OutputStream } from "./mode.js";
import {
  fit,
  leadPiece,
  markPiece,
  paintPieces,
  piece,
  piecesOf,
  padTo,
  widthOf,
  type Look,
  type Piece,
} from "./render.js";
import { ESC, type Color } from "./style.js";
import { marks } from "./symbols.js";
import { itemsOf, type Text } from "./text.js";
import { HIDE_CURSOR, SHOW_CURSOR } from "./spinner.js";

export interface Terminal {
  readonly stdin: InputStream;
  readonly stderr: OutputStream;
  readonly look: Look;
  readonly signal: AbortSignal;
}

/** The line a prompt asks on: › Question (hint) */
export function promptPieces(
  message: Text,
  hint: Text | undefined,
  look: Look,
): Piece[] {
  return [
    ...leadPiece("answer", look),
    ...piecesOf(message, look),
    ...(hint === undefined
      ? []
      : [
          piece(" "),
          ...piecesOf(
            ["(", ...itemsOf(hint), ")"],
            look,
            look.color ? "bright-black" : null,
          ),
        ]),
  ];
}

/**
 * Reads one line. Ctrl-C, end of input or the run's signal cancel it.
 * Returns the line as typed; the caller rewrites the prompt with the answer.
 * secret: nothing typed or pasted is echoed, not even its length, and the
 * line is kept in no history (ADR-0030 §8).
 */
export function readLine(
  terminal: Terminal,
  prompt: readonly Piece[],
  secret = false,
): Promise<string> {
  const { stdin, stderr, look, signal } = terminal;
  // Once a secret's prompt is drawn, readline's echo and its redraws are
  // dropped. Only the line break that Enter writes gets through, so the
  // cursor ends where it does after any other prompt.
  let muted = false;
  const output = Object.assign(
    new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        const text = chunk.toString();
        if (!muted || text === "\r\n") stderr.write(text);
        callback();
      },
    }),
    { columns: look.width ?? 80, isTTY: true },
  );
  return new Promise<string>((resolve, reject) => {
    const rl = createInterface({
      input: stdin,
      output,
      terminal: true,
      ...(secret ? { historySize: 0 } : {}),
    });
    let settled = false;
    const finish = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      rl.close();
      outcome();
    };
    const cancel = (reason: "SIGINT" | "SIGTERM"): void => {
      finish(() => {
        stderr.write("\n");
        reject(new CancelledError(reason));
      });
    };
    const onAbort = (): void => {
      cancel(signal.reason === "SIGTERM" ? "SIGTERM" : "SIGINT");
    };
    signal.addEventListener("abort", onAbort);
    rl.on("SIGINT", () => {
      cancel("SIGINT");
    });
    rl.on("close", () => {
      cancel("SIGINT");
    });
    rl.on("line", (line) => {
      finish(() => {
        resolve(line);
      });
    });
    rl.setPrompt(`${paintPieces(prompt, look)} `);
    rl.prompt();
    muted = secret;
  });
}

/**
 * A prompt with its answer. When they don't fit on one line, the question
 * and its hint stay whole on the first line and the answer goes on its own
 * line at indent 2, wrapped at spaces, so nothing is cut (OUTPUT.md §8).
 */
export function answerLines(
  message: Text,
  hint: Text | undefined,
  answer: Text,
  look: Look,
): string[] {
  const prompt = promptPieces(message, hint, look);
  const answered = piecesOf(answer, look);
  const whole = [...prompt, piece(" "), ...answered];
  if (look.width === null || widthOf(whole) <= look.width)
    return [paintPieces(whole, look)];
  const lead = leadPiece("answer", look);
  const indent = piece(" ".repeat(ANSWER_INDENT));
  return [
    ...fit(
      { lead, hang: widthOf(lead), body: prompt.slice(lead.length) },
      look,
    ),
    ...fit({ lead: [indent], hang: ANSWER_INDENT, body: answered }, look),
  ];
}

/** Where an answer too wide for its prompt's line starts. */
const ANSWER_INDENT = 2;

/**
 * Moves back over the prompt just answered, which took rows terminal rows
 * with what was typed, and prints it with its answer.
 */
export function rewriteAnswered(
  stderr: OutputStream,
  lines: readonly string[],
  rows = 1,
): void {
  stderr.write(`${ESC}[${String(rows)}A\r${ESC}[0J${lines.join("\n")}\n`);
}

/** How many terminal rows a prompt and what was typed after it take. */
export function promptRows(
  prompt: readonly Piece[],
  typed: string,
  look: Look,
): number {
  const width = look.width ?? Number.MAX_SAFE_INTEGER;
  const used = widthOf(prompt) + 1 + widthOf([piece(typed)]);
  return Math.max(1, Math.ceil(used / width));
}

export interface Choice<T> {
  readonly value: T;
  readonly label: string;
  readonly detail?: Text;
  readonly chosen: boolean;
}

/** A choose list shows this many rows, and scrolls past them. */
export const CHOOSE_ROWS = 12;

/**
 * A multi-select list: ↑/↓ (and j/k) move, space toggles, a toggles all,
 * Enter confirms, Ctrl-C cancels. Returns which choices are selected. Past
 * CHOOSE_ROWS items the list scrolls, and a dim line says what's hidden.
 */
export function readChoices<T>(
  terminal: Terminal,
  message: Text,
  choices: readonly Choice<T>[],
  extra: {
    /** Dim lines under the hint, at indent 2, such as what isn't listed. */
    readonly footer?: readonly Text[];
    /**
     * Enter with nothing selected keeps the list open and shows this as an
     * attention line under the hint, until something is selected.
     */
    readonly required?: Text;
  } = {},
): Promise<boolean[]> {
  const { stdin, stderr, look, signal } = terminal;
  const selected = choices.map((choice) => choice.chosen);
  let cursor = 0;
  let top = 0;
  let drawn = 0;
  let refused = false;
  const dim: Color | null = look.color ? "bright-black" : null;

  const draw = (active: boolean): void => {
    if (cursor < top) top = cursor;
    if (cursor >= top + CHOOSE_ROWS) top = cursor - CHOOSE_ROWS + 1;
    const lines = [
      ...choiceLines(message, choices, selected, look, {
        top,
        ...(active ? { cursor } : {}),
      }),
      paintPieces(
        [
          piece(look.glyphs ? "  " : "      "),
          piece(
            ["space to toggle", "a for all", "enter to confirm"].join(
              look.glyphs ? " · " : ", ",
            ),
            look.color ? "bright-black" : null,
          ),
        ],
        look,
      ),
      // Wrapped to the width, so each line is the rows the redraw counts.
      ...(extra.footer ?? []).flatMap((line) =>
        fit(
          { lead: [piece("  ")], hang: 2, body: piecesOf(line, look, dim) },
          look,
        ),
      ),
      ...(refused && extra.required !== undefined
        ? fit(
            {
              lead: [piece("  "), ...leadPiece("attention", look)],
              hang: 2 + widthOf(leadPiece("attention", look)),
              body: piecesOf(extra.required, look),
            },
            look,
          )
        : []),
    ];
    const up = drawn > 0 ? `${ESC}[${String(drawn)}A\r${ESC}[0J` : "";
    stderr.write(up + lines.map((line) => `${line}\n`).join(""));
    drawn = lines.length;
  };

  return new Promise<boolean[]>((resolve, reject) => {
    emitKeypressEvents(stdin);
    stdin.setRawMode?.(true);
    stdin.resume();
    stderr.write(HIDE_CURSOR);
    const finish = (outcome: () => void): void => {
      stdin.removeListener("keypress", onKey);
      signal.removeEventListener("abort", onAbort);
      stdin.setRawMode?.(false);
      stdin.pause();
      stderr.write(SHOW_CURSOR);
      outcome();
    };
    const onAbort = (): void => {
      finish(() => {
        reject(
          new CancelledError(
            signal.reason === "SIGTERM" ? "SIGTERM" : "SIGINT",
          ),
        );
      });
    };
    const onKey = (
      _chunk: string | undefined,
      key: { name?: string; ctrl?: boolean } | undefined,
    ): void => {
      const name = key?.name ?? _chunk;
      if (key?.ctrl === true && name === "c") {
        finish(() => {
          reject(new CancelledError("SIGINT"));
        });
        return;
      }
      if (name === "up" || name === "k")
        cursor = (cursor + choices.length - 1) % choices.length;
      else if (name === "down" || name === "j")
        cursor = (cursor + 1) % choices.length;
      else if (name === "space") selected[cursor] = selected[cursor] !== true;
      else if (name === "a") selected.fill(!selected.every(Boolean));
      else if (name === "return" || name === "enter") {
        if (extra.required !== undefined && !selected.some(Boolean)) {
          refused = true;
          draw(true);
          return;
        }
        refused = false;
        draw(false);
        finish(() => {
          resolve(selected);
        });
        return;
      } else return;
      draw(true);
    };
    signal.addEventListener("abort", onAbort);
    stdin.on("keypress", onKey);
    draw(true);
  });
}

/**
 * A choose list as it stands: the question, then up to CHOOSE_ROWS rows from
 * top, each marked selected or not, and a dim line saying what's hidden. The
 * row at cursor, when given, carries the pointer. readChoices draws it while
 * keys are read, and --yes prints it once, so both show the same rows.
 */
export function choiceLines<T>(
  message: Text,
  choices: readonly Choice<T>[],
  selected: readonly boolean[],
  look: Look,
  at: { readonly top: number; readonly cursor?: number } = { top: 0 },
): string[] {
  const dim: Color | null = look.color ? "bright-black" : null;
  const column =
    Math.max(...choices.map((c) => widthOf(piecesOf(c.label, look)))) + 4;
  const shown = choices.slice(at.top, at.top + CHOOSE_ROWS);
  const hidden = hiddenLine(
    at.top,
    choices.length - at.top - shown.length,
    look,
  );
  return [
    paintPieces(
      piecesOf(message, look, look.color ? "bold-white" : null),
      look,
    ),
    ...shown.map((choice, offset) => {
      const i = at.top + offset;
      const on = selected[i] === true;
      const pointer =
        i === at.cursor
          ? leadPiece("answer", look)
          : [piece(look.glyphs ? "  " : "      ")];
      const mark = markPiece(on ? marks.selected : marks.unselected, look);
      const row = [
        mark,
        piece(" "),
        ...padTo(piecesOf(choice.label, look), column),
        ...(choice.detail === undefined
          ? []
          : piecesOf(choice.detail, look, dim)),
      ];
      // An unselected row is dim as a whole, as on the init artboard.
      const styled = on ? row : row.map((p) => ({ ...p, color: dim }));
      return paintPieces([...pointer, ...styled], look);
    }),
    ...(hidden === undefined
      ? []
      : [
          paintPieces(
            [piece(look.glyphs ? "  " : "      "), piece(hidden, dim)],
            look,
          ),
        ]),
  ];
}

/** "↑ 3 more · ↓ 43 more", or undefined when nothing is hidden. */
function hiddenLine(
  above: number,
  below: number,
  look: Look,
): string | undefined {
  const parts = look.glyphs
    ? [
        above > 0 ? `${marks.above.glyph} ${String(above)} more` : "",
        below > 0 ? `${marks.below.glyph} ${String(below)} more` : "",
      ]
    : [
        above > 0 ? `${String(above)} more ${marks.above.word}` : "",
        below > 0 ? `${String(below)} more ${marks.below.word}` : "",
      ];
  const kept = parts.filter((part) => part !== "");
  if (kept.length === 0) return undefined;
  return kept.join(look.glyphs ? marks.separator.glyph : marks.separator.word);
}
