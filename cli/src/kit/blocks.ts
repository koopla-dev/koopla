// The blocks of OUTPUT.md §9, each laid out for a non-JSON look. A block
// returns its lines; the Ui decides the stream and the blank lines between.
import type { CliError } from "./errors.js";
import { docsUrl } from "./codes.js";
import {
  cells,
  fit,
  leadPiece,
  padTo,
  paintPieces,
  piece,
  piecesOf,
  separator,
  symbolPiece,
  widestWord,
  widthOf,
  type Look,
  type Piece,
} from "./render.js";
import { ERROR_WORD, WORD_COLUMN } from "./symbols.js";
import { itemsOf, t, type Span, type SymbolName, type Text } from "./text.js";

export interface Row {
  /**
   * The symbol that starts the row. null leaves a symbol's width blank, so a
   * row that continues the one above lines up with it.
   */
  readonly symbol?: SymbolName | null;
  /** All but the last are padded to the block's widest, up to 32 cells. */
  readonly cells: readonly [Text, ...Text[]];
  /**
   * Dim details after the last cell, behind a separator, dropped from the
   * end with … when the row is too wide.
   */
  readonly details?: readonly Text[];
  /** Facts under the row, as bullets, such as a paused rule's problems. */
  readonly notes?: readonly Text[];
}
export interface PlanItem {
  /** paused: a rule the plan leaves paused, marked ! (OUTPUT.md §1). */
  readonly change: "added" | "changed" | "removed" | "paused";
  readonly name: string;
  /** Wraps when the line is too wide: it is never dropped. */
  readonly detail: Text;
  /** Details after it, dropped from the end with … when the line is too wide. */
  readonly more?: readonly Text[];
  /** Facts under the row, as bullets, such as a paused rule's problems. */
  readonly notes?: readonly Text[];
}
export interface NextStep {
  /** "Pair this app" */
  readonly label?: string;
  /** t.koopla("pair") or t.command("docker run -p 127.0.0.1:7400:7400 koopla/hub") */
  readonly command: Span;
}
export interface SectionOptions {
  /** The first column's minimum width, in cells: help uses 17. */
  readonly column?: number;
  /**
   * The rows' indent, with the title 2 to the left of it. Defaults to 4 with
   * a title and 2 without. Step results that line up use 0.
   */
  readonly indent?: number;
  /**
   * The gap after each padded column, in cells; 4 for any not given. A
   * column's width is its widest cell plus its gap.
   */
  readonly gaps?: readonly number[];
  /**
   * Plain mode starts the title and the rows at column 0, as result lines
   * do, so their word column lines up with the steps around them.
   */
  readonly flush?: boolean;
}
/** What a warning line shows (OUTPUT.md §9.3). */
export interface WarningLine {
  readonly message: Text;
  /** Dim details after two spaces, such as where it was found. */
  readonly context?: readonly Text[];
  /** Dim lines under it, before the fix, such as the ids it is about. */
  readonly items?: readonly Text[];
}

/** A name column never grows past this; longer names break alignment. */
export const COLUMN_CAP = 32;
const SECTION_GAP = 4;
const FIELDS_GAP = 3;
const NEXT_GAP = 5;

const indent = (n: number): Piece => piece(" ".repeat(n));
const dim = (look: Look): "bright-black" | null =>
  look.color ? "bright-black" : null;
const bold = (look: Look): "bold-white" | null =>
  look.color ? "bold-white" : null;

/** koopla 0.1.0 · wire your apps together */
/** The header, then a blank line, as on every board. */
export function headerLines(
  version: string,
  tagline: Text,
  look: Look,
): string[] {
  const lines = fit(
    {
      lead: [indent(2)],
      hang: 2,
      body: [
        piece("koopla", bold(look)),
        piece(` ${version}`, dim(look)),
        separator(look),
        ...piecesOf(tagline, look, dim(look)),
      ],
    },
    look,
  );
  return [...lines, ""];
}

/**
 * A result, warning or status line: symbol, text, then its details. Trailing
 * detail spans of the text count as details. They follow two spaces when the
 * text ends with its subject ("Published shop@2.4.1  3 actions"), and a
 * separator otherwise ("2 rules use shop · all compatible") or when
 * "separated" ("Applied in 0.3s · no events dropped").
 */
export function lineLines(
  symbol: SymbolName | null,
  text: Text,
  details: readonly Text[],
  look: Look,
  at = 0,
  spaced: boolean | "joined" | "separated" = false,
  /**
   * Details that are needed to act: they wrap with the body instead of being
   * dropped when the line is too wide. "joined" implies it.
   */
  keep = false,
): string[] {
  const items = [...itemsOf(text)];
  const trailing: Text[] = [];
  for (let last = items.at(-1); isDetail(last); last = items.at(-1)) {
    trailing.unshift(last);
    items.pop();
  }
  const all = [...trailing, ...details];
  const lead = [indent(at), ...leadPiece(symbol, look)].filter(
    (p) => p.text !== "",
  );
  const endsWithSubject = (() => {
    const last = items.at(-1);
    return typeof last === "object" && last.role === "subject";
  })();
  const gap =
    spaced === "joined"
      ? [piece(" ")]
      : spaced === "separated" || !(endsWithSubject || spaced)
        ? [separator(look)]
        : [piece("  ")];
  const detailPieces = all.map((d) => piecesOf(d, look, dim(look)));
  if ((keep || spaced === "joined") && detailPieces.length > 0) {
    // Needed to act, so part of the body: it wraps, and is never dropped.
    const kept = detailPieces.flatMap((d, i) => [
      ...(i > 0 ? [separator(look)] : []),
      ...d,
    ]);
    return fit(
      {
        lead,
        hang: widthOf(lead),
        body: [...piecesOf(items, look), ...gap, ...kept],
      },
      look,
    );
  }
  return fit(
    {
      lead,
      hang: widthOf(lead),
      body: piecesOf(items, look),
      details: detailPieces,
      gap,
    },
    look,
  );
}

function isDetail(item: string | Span | undefined): item is Span {
  return typeof item === "object" && item.role === "detail";
}

/** A bold title and aligned rows: help groups, results under a step. */
export function sectionLines(
  title: Text | null,
  rows: readonly Row[],
  look: Look,
  options: SectionOptions = {},
): string[] {
  const lines: string[] = [];
  const flush = options.flush === true && !look.pretty;
  const at = flush ? 0 : (options.indent ?? (title === null ? 2 : 4));
  if (title !== null)
    lines.push(...titleLines(title, look, Math.max(0, at - 2)));
  lines.push(
    ...table(
      rows.map((row) => ({
        lead: rowLead(row.symbol, look),
        cells: row.cells.map((cell) => piecesOf(cell, look)),
        details: (row.details ?? []).map((detail) =>
          piecesOf(detail, look, dim(look)),
        ),
        notes: (row.notes ?? []).map((note) => piecesOf(note, look)),
      })),
      at,
      options.gaps ?? [],
      options.column ?? 0,
      look,
    ),
  );
  return lines;
}

/** A row's symbol, or for null a symbol's width of spaces. */
function rowLead(symbol: SymbolName | null | undefined, look: Look): Piece[] {
  if (symbol === undefined) return [];
  if (symbol !== null) return leadPiece(symbol, look);
  return [indent(widthOf(leadPiece("done", look)))];
}

function titleLines(title: Text, look: Look, at = 2): string[] {
  return fit(
    {
      lead: at > 0 ? [indent(at)] : [],
      hang: at,
      body: piecesOf(title, look, bold(look)),
    },
    look,
  );
}

/**
 * Warnings, then one line saying how to fix them, in the default foreground
 * so it is never only dim (OUTPUT.md §2). Under a step result the warnings
 * sit at indent 2. Plain mode keeps its word column instead.
 */
export function warningLines(
  warnings: readonly WarningLine[],
  fix: Text | undefined,
  look: Look,
  under = false,
): string[] {
  const at = look.pretty && under ? 2 : 0;
  const fixAt = look.pretty ? 4 : WORD_COLUMN;
  return [
    ...warnings.flatMap((warning) => [
      ...lineLines(
        "attention",
        warning.message,
        warning.context ?? [],
        look,
        at,
        (warning.context ?? []).length > 0,
      ),
      ...(warning.items ?? []).flatMap((item) =>
        fit(
          {
            lead: [indent(fixAt)],
            hang: fixAt,
            body: piecesOf(item, look, dim(look)),
          },
          look,
        ),
      ),
    ]),
    ...(fix === undefined ? [] : fixLines(fix, look)),
  ];
}

/**
 * How to fix what the line above says: indent 4 in the default foreground,
 * or under the word column in plain mode (OUTPUT.md §9.3).
 */
export function fixLines(fix: Text, look: Look): string[] {
  const at = look.pretty ? 4 : WORD_COLUMN;
  return fit({ lead: [indent(at)], hang: at, body: piecesOf(fix, look) }, look);
}

/** A paragraph at indent 2: a note under a result, or a dim aside. */
export function asideLines(text: Text, look: Look, quiet: boolean): string[] {
  return fit(
    {
      lead: [indent(2)],
      hang: 2,
      body: piecesOf(text, look, quiet ? dim(look) : null),
    },
    look,
  );
}

/**
 * + ~ - ! rows and the "1 to add · 2 to change" summary, with ending as its
 * last part when given: "14 to remove · no rules left". unchanged counts
 * the rules the plan leaves alone and doesn't list.
 */
export function planLines(
  title: Text,
  items: readonly PlanItem[],
  unchanged: number,
  look: Look,
  ending?: string,
): string[] {
  const tally = (change: PlanItem["change"]): number =>
    items.filter((item) => item.change === change).length;
  const parts = [
    [tally("added"), "to add"],
    [tally("changed"), "to change"],
    [tally("removed"), "to remove"],
    [tally("paused"), tally("paused") === 1 ? "stays paused" : "stay paused"],
  ] as const;
  const summary = parts
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${String(n)} ${what}`);
  if (unchanged > 0) summary.push(`${String(unchanged)} unchanged`);
  if (summary.length === 0) summary.push("nothing to change");
  if (ending !== undefined) summary.push(ending);
  return [
    ...titleLines(title, look),
    "",
    ...planRows(items, 2, look),
    "",
    ...fit(
      {
        lead: [indent(2)],
        hang: 2,
        body: summary.flatMap((part, i) => [
          ...(i > 0 ? [separator(look)] : []),
          piece(part, dim(look), false),
        ]),
      },
      look,
    ),
  ];
}

/**
 * A plan's rows right under their title, with no summary: what another
 * command would change, which nobody confirms here, such as koopla test's
 * "What koopla init would change". Plain mode starts both at column 0.
 */
export function changesLines(
  title: Text,
  items: readonly PlanItem[],
  look: Look,
): string[] {
  const at = look.pretty ? 2 : 0;
  return [...titleLines(title, look, at), ...planRows(items, at, look)];
}

function planRows(
  items: readonly PlanItem[],
  at: number,
  look: Look,
): string[] {
  return table(
    items.map((item) => ({
      lead: leadPiece(
        item.change === "paused" ? "attention" : item.change,
        look,
      ),
      cells: [
        [piece(item.name, bold(look))],
        piecesOf(item.detail, look, dim(look)),
      ],
      details: (item.more ?? []).map((more) => piecesOf(more, look, dim(look))),
      notes: (item.notes ?? []).map((note) => piecesOf(note, look)),
    })),
    at,
    [],
    0,
    look,
  );
}

/** A field's value: text, or a list joined by the kit's separator. */
export type FieldValue = Text | { readonly list: readonly Text[] };

/**
 * scopes      actions:serve · events:publish. The keys sit at indent 4, or
 * under the word column in plain mode (OUTPUT.md §1).
 */
export function fieldsLines(
  entries: readonly (readonly [key: string, value: FieldValue])[],
  look: Look,
): string[] {
  return table(
    entries.map(([key, value]) => ({
      lead: [],
      cells: [[piece(escape(key), dim(look))], fieldPieces(value, look)],
    })),
    look.pretty ? 4 : WORD_COLUMN,
    [FIELDS_GAP],
    0,
    look,
  );
}

function fieldPieces(value: FieldValue, look: Look): Piece[] {
  if (!isList(value)) return valuePieces(value, look);
  // The separator's word, in the value's colour: the list is the value.
  const { text } = separator(look);
  return valuePieces(
    value.list.flatMap((item, i) => [
      ...(i > 0 ? [text] : []),
      ...itemsOf(item),
    ]),
    look,
  );
}

function isList(
  value: FieldValue,
): value is { readonly list: readonly Text[] } {
  return typeof value === "object" && "list" in value;
}

/** An empty value prints "none", so columns don't collapse. */
function valuePieces(value: Text, look: Look): Piece[] {
  const pieces = piecesOf(value, look);
  return widthOf(pieces) === 0 ? [piece("none", dim(look))] : pieces;
}

/** The closing hint: detail style, with commands in green. */
export function noteLines(text: Text, look: Look, link?: string): string[] {
  const body = (more: Text = []): Piece[] =>
    piecesOf([...itemsOf(text), ...itemsOf(more)], look, dim(look));
  if (link === undefined) return fit({ lead: [], hang: 0, body: body() }, look);
  // An empty detail puts the separator before the link.
  const whole = body([t.detail(""), t.link(link)]);
  if (look.width === null || widthOf(whole) <= look.width)
    return [paintPieces(whole, look)];
  return [
    ...fit({ lead: [], hang: 0, body: body() }, look),
    ...fit(
      { lead: [piece("  ")], hang: 2, body: piecesOf(t.link(link), look) },
      look,
    ),
  ];
}

/** ┃ Next  npx koopla dev, or a numbered list. */
export function nextLines(
  steps: readonly NextStep[],
  look: Look,
  wide = false,
): string[] {
  const bar = symbolPiece("next", look);
  const command = (step: NextStep): Piece[] => piecesOf(step.command, look);
  const [only] = steps;
  if (wide && steps.length === 1 && only?.label !== undefined) {
    // One step whose command is long: the label stays on the Next line and
    // the command goes whole on its own (cli-link §7.1).
    const label = piece(escape(only.label), null);
    if (!look.glyphs) {
      const lead = [bar, piece(" ".repeat(WORD_COLUMN - cells(bar.text)))];
      return fit(
        {
          lead,
          hang: widthOf(lead),
          body: [label, piece(": "), ...command(only)],
        },
        look,
      );
    }
    const head = [bar, piece(" "), piece("Next", bold(look)), piece("  ")];
    const under = [bar, piece(" ".repeat(widthOf(head) - widthOf([bar])))];
    return [
      paintPieces([...head, label], look),
      ...fit({ lead: under, hang: widthOf(under), body: command(only) }, look),
    ];
  }
  if (steps.length === 1 && only !== undefined && only.label === undefined) {
    const lead = look.glyphs
      ? [bar, piece(" "), piece("Next", bold(look)), piece("  ")]
      : [bar, piece(" ".repeat(WORD_COLUMN - cells(bar.text)))];
    return fit({ lead, hang: widthOf(lead), body: command(only) }, look);
  }
  const labels = steps.map((step) => piece(escape(step.label ?? ""), null));
  const column = Math.min(
    Math.max(...labels.map((l) => widthOf([l]))),
    COLUMN_CAP,
  );
  const rowLead = look.glyphs
    ? [bar, piece(" ")]
    : [bar, piece(" ".repeat(WORD_COLUMN - cells(bar.text)))];
  const lines = look.glyphs
    ? [paintPieces([bar, piece(" "), piece("Next", bold(look))], look)]
    : [];
  steps.forEach((step, i) => {
    const label = labels[i] ?? piece("");
    const number = piece(String(i + 1), dim(look));
    const labelled =
      column === 0
        ? []
        : widthOf([label]) > column
          ? [label, piece("  ")]
          : padTo([label], column + NEXT_GAP);
    const lead = [...rowLead, number, piece("  "), ...labelled];
    lines.push(
      ...fit({ lead, hang: widthOf(lead), body: command(step) }, look),
    );
  });
  return lines;
}

/** The error block of OUTPUT.md §5, in the help artboard's layout. */
export function errorLines(error: CliError, look: Look): string[] {
  const docs = docsUrl(error.code);
  if (!look.pretty) {
    const head = [piece(ERROR_WORD.padEnd(WORD_COLUMN))];
    const sub = (label: string, text: readonly Piece[]): string =>
      paintPieces([indent(WORD_COLUMN), piece(`${label}: `), ...text], look);
    return [
      paintPieces([...head, ...piecesOf(error.title, look)], look),
      ...(error.suggestion === undefined
        ? []
        : [sub("try", piecesOf(error.suggestion.command, look))]),
      ...(error.why === undefined
        ? []
        : [sub("why", piecesOf(error.why, look))]),
      ...error.list.map((item) =>
        sub("-", piecesOf(item, look)).replace("-: ", "- "),
      ),
      ...error.groups.flatMap((group) => [
        sub("-", piecesOf(group.title, look)).replace("-: ", "- "),
        ...group.items.map((item) =>
          paintPieces(
            [indent(WORD_COLUMN + 2), piece("- "), ...piecesOf(item, look)],
            look,
          ),
        ),
      ]),
      ...error.output.map((line) => sub("out", piecesOf(line, look))),
      ...error.tries.map((attempt) =>
        sub("try", tryPieces(attempt.label, attempt.command, look)),
      ),
      paintPieces(
        [indent(WORD_COLUMN), piece(`code: ${error.code}  docs: ${docs}`)],
        look,
      ),
    ];
  }
  const lead = [indent(2), symbolPiece("failed", look), piece(" ")];
  const bullet = [
    indent(4),
    piece(look.glyphs ? "·" : "-", dim(look)),
    piece(" "),
  ];
  const lines = [
    ...fit(
      { lead, hang: 4, body: piecesOf(error.title, look, bold(look)) },
      look,
    ),
  ];
  if (error.suggestion !== undefined) {
    lines.push(
      ...fit(
        {
          lead: [indent(4)],
          hang: 4,
          body: piecesOf(error.suggestion.line, look),
        },
        look,
      ),
    );
  }
  if (error.why !== undefined) {
    lines.push(
      ...fit(
        {
          lead: [indent(4)],
          hang: 4,
          body: piecesOf(error.why, look, dim(look)),
        },
        look,
      ),
    );
  }
  if (error.list.length > 0) lines.push("");
  for (const item of error.list) {
    lines.push(
      ...fit({ lead: bullet, hang: 6, body: piecesOf(item, look) }, look),
    );
  }
  // Each group: its title at indent 4, its items as bullets, a blank line
  // between groups.
  for (const group of error.groups) {
    lines.push(
      "",
      ...fit(
        { lead: [indent(4)], hang: 4, body: piecesOf(group.title, look) },
        look,
      ),
    );
    for (const item of group.items) {
      lines.push(
        ...fit({ lead: bullet, hang: 6, body: piecesOf(item, look) }, look),
      );
    }
  }
  if (error.output.length > 0) lines.push("");
  for (const line of error.output) {
    lines.push(
      ...fit(
        { lead: [indent(4)], hang: 4, body: piecesOf(line, look, dim(look)) },
        look,
      ),
    );
  }
  if (error.tries.length > 0) {
    lines.push("", paintPieces([indent(4), piece("Try", bold(look))], look));
    for (const attempt of error.tries) {
      lines.push(
        ...fit(
          {
            lead: bullet,
            hang: 6,
            body: tryPieces(attempt.label, attempt.command, look),
          },
          look,
        ),
      );
    }
  }
  lines.push(
    "",
    ...fit(
      {
        lead: [indent(2)],
        hang: 2,
        body: [
          piece(error.code, dim(look)),
          separator(look),
          ...piecesOf({ role: "link", text: docs }, look).map((p) => ({
            ...p,
            color: dim(look),
          })),
        ],
      },
      look,
    ),
  );
  return lines;
}

function tryPieces(
  label: Text,
  command: Span | undefined,
  look: Look,
): Piece[] {
  const labelPieces = piecesOf(label, look);
  return command === undefined
    ? labelPieces
    : [...labelPieces, piece(": ", null, false), ...piecesOf(command, look)];
}

interface TableRow {
  readonly lead: readonly Piece[];
  readonly cells: readonly (readonly Piece[])[];
  /** After the last cell, behind separators: dropped from the end to fit. */
  readonly details?: readonly (readonly Piece[])[];
  /** Bullets under the row, under its name in plain mode: they wrap, never drop. */
  readonly notes?: readonly (readonly Piece[])[];
}

/**
 * Aligned rows: every cell but the last is padded to its column's widest,
 * capped at 32 cells plus the gap. A longer cell keeps a two-space gap on its
 * own row instead of pushing the whole block right. Plain mode aligns too, but
 * never wraps.
 */
function table(
  rows: readonly TableRow[],
  at: number,
  gaps: readonly number[],
  minColumn: number,
  look: Look,
): string[] {
  const columns = Math.max(0, ...rows.map((row) => row.cells.length - 1));
  // A cell over the cap doesn't count, so it can't push the block right.
  const widths = Array.from({ length: columns }, (_, c) =>
    Math.max(
      0,
      ...rows
        .map((row) =>
          c < row.cells.length - 1 ? widthOf(row.cells[c] ?? []) : 0,
        )
        .filter((w) => w <= COLUMN_CAP),
    ),
  );
  return rows.flatMap((row) => {
    const lead: Piece[] = [indent(at), ...row.lead];
    row.cells.slice(0, -1).forEach((cell, c) => {
      const gap = gaps[c] ?? SECTION_GAP;
      const width = Math.max((widths[c] ?? 0) + gap, c === 0 ? minColumn : 0);
      lead.push(
        ...(widthOf(cell) > width - gap
          ? [...cell, piece("  ")]
          : padTo(cell, width)),
      );
    });
    const last = row.cells.at(-1) ?? [];
    const head: Piece[] = [indent(at), ...row.lead];
    // When a word of the last cell can't fit after the padded columns, the
    // whole row wraps at its spaces and continues under the first cell, so
    // no word is left to the terminal's soft wrap (OUTPUT.md §8).
    const under =
      look.width !== null && widthOf(lead) + widestWord(last) > look.width;
    const bullet = look.pretty
      ? [indent(at + 2), piece(look.glyphs ? "·" : "-", dim(look)), piece(" ")]
      : [indent(at + WORD_COLUMN), piece("- ")];
    return [
      ...fit(
        {
          lead: under ? head : lead,
          hang: widthOf(under ? head : lead),
          body: under
            ? [...lead.slice(head.length).map(breakable), ...last]
            : last,
          details: row.details ?? [],
          gap: [separator(look)],
        },
        look,
      ),
      ...(row.notes ?? []).flatMap((note) =>
        fit({ lead: bullet, hang: widthOf(bullet), body: note }, look),
      ),
    ];
  });
}

/** Padding as plain spaces, so a row that wraps can break there. */
function breakable(p: Piece): Piece {
  return p.text.trim() === "" ? { ...p, atomic: false } : p;
}

function escape(text: string): string {
  return piecesOf(text, {
    pretty: false,
    color: false,
    glyphs: false,
    width: null,
    runner: "",
  })
    .map((p) => p.text)
    .join("");
}
