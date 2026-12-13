// The log line block (ADR-0033 §11): one line per thing that happened, for a
// command that streams, such as koopla dev's log view. Plain is the exact
// format of spec cli-dev §13.1, pretty that of §13.2.
import {
  escapeData,
  fit,
  leadPiece,
  paintPieces,
  piece,
  piecesOf,
  widthOf,
  type Look,
  type Piece,
} from "./render.js";
import { WORD_COLUMN } from "./symbols.js";
import { itemsOf, type SymbolName, type Text } from "./text.js";

/** A local time of day, as the log prints it. */
export interface ClockTime {
  readonly hours: number;
  readonly minutes: number;
  readonly seconds: number;
  readonly milliseconds: number;
}

/** A moment as this machine's local time of day. */
export function clockTime(epochMs: number): ClockTime {
  const date = new Date(epochMs);
  return {
    hours: date.getHours(),
    minutes: date.getMinutes(),
    seconds: date.getSeconds(),
    milliseconds: date.getMilliseconds(),
  };
}

/** "14:28:03", or "14:28:03.255" with milliseconds. */
export function clockText(time: ClockTime, milliseconds: boolean): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  const base = `${two(time.hours)}:${two(time.minutes)}:${two(time.seconds)}`;
  return milliseconds
    ? `${base}.${String(time.milliseconds).padStart(3, "0")}`
    : base;
}

/** A fact under a log line: where, and what's wrong there. */
export interface LogProblem {
  /**
   * A pointer or a dotted path: "/amount", "add_row.output.amount". Empty
   * for a problem with no place but its line, such as a YAML syntax error.
   */
  readonly at: string;
  readonly message: Text;
}

export interface LogLine {
  /** Its word in plain mode: ok, fail, retry, live, off, wait, none, warn. */
  readonly symbol: SymbolName;
  /** When it happened. Start and stop lines have none. */
  readonly time?: ClockTime;
  /**
   * What it is about, in the default colour: "shop.order.paid",
   * t.symbol("flowsTo"), "invoicer.create_invoice". Never cut.
   */
  readonly subject: Text;
  /** Parts joined by ", " in plain and " · " in pretty. */
  readonly detail?: readonly Text[];
  /** The event's id: last on a plain line, left out of a pretty one. */
  readonly id?: string;
  /** Each a line of its own under it, every one in both modes. */
  readonly problems?: readonly LogProblem[];
}

/** Symbols whose details you act on stay in the default colour. */
const ACTED_ON: ReadonlySet<SymbolName> = new Set([
  "failed",
  "retrying",
  "attention",
]);

const PROBLEM_INDENT = 4;

export function logLines(line: LogLine, look: Look): string[] {
  return look.pretty ? prettyLines(line, look) : plainLines(line, look);
}

/**
 * {word}{time}  {subject}  {detail}  {event id}, then a "problem:" line for
 * each problem. Nothing is cut or wrapped, and data is sanitised, so one
 * record is one line.
 */
function plainLines(line: LogLine, look: Look): string[] {
  const text = (value: Text): string =>
    paintPieces(piecesOf(value, look), look);
  const fields = [
    ...(line.time === undefined ? [] : [clockText(line.time, true)]),
    text(line.subject),
    ...((line.detail ?? []).length === 0
      ? []
      : [(line.detail ?? []).map(text).join(", ")]),
    ...(line.id === undefined ? [] : [escapeData(line.id)]),
  ];
  return [
    paintPieces(leadPiece(line.symbol, look), look) + fields.join("  "),
    ...(line.problems ?? []).map(
      (problem) =>
        `${" ".repeat(WORD_COLUMN)}problem: ${problem.at === "" ? "" : `${escapeData(problem.at)}: `}${text(problem.message)}`,
    ),
  ];
}

/**
 * Symbol, the time dim, the subject, then the details, dropped from the end
 * with … when the line is too wide. No event id. Problems are · items at
 * indent 4.
 */
function prettyLines(line: LogLine, look: Look): string[] {
  const dim = look.color ? "bright-black" : null;
  const lead: Piece[] = [
    ...leadPiece(line.symbol, look),
    ...(line.time === undefined
      ? []
      : [piece(clockText(line.time, false), dim), piece("  ")]),
  ];
  const base = ACTED_ON.has(line.symbol) ? null : dim;
  const bullet = [
    piece(" ".repeat(PROBLEM_INDENT)),
    piece(look.glyphs ? "·" : "-", dim),
    piece(" "),
  ];
  return [
    ...fit(
      {
        lead,
        hang: widthOf(lead),
        body: piecesOf(line.subject, look),
        details: (line.detail ?? []).map((part) => piecesOf(part, look, base)),
        gap: [piece("  ")],
      },
      look,
    ),
    ...(line.problems ?? []).flatMap((problem) =>
      fit(
        {
          lead: bullet,
          hang: widthOf(bullet),
          body: piecesOf(
            [
              ...(problem.at === "" ? [] : [problem.at, ": "]),
              ...itemsOf(problem.message),
            ],
            look,
          ),
        },
        look,
      ),
    ),
  ];
}
