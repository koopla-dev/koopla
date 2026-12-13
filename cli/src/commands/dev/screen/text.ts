// Text helpers the panes share: joining parts, giving plain strings a role,
// and a said line as text. Separators are plain strings, so the kit never
// adds one of its own between two detail spans.
import {
  t,
  itemsOf,
  type Role,
  type Span,
  type Text,
} from "../../../kit/index.js";
import type { Said } from "../copy.js";

/** The separator between parts of a line; without UTF-8 the grid prints ", ". */
export const DOT = " · ";

/** Parts joined with a separator: ["a", "b"] → "a · b". */
export function joined(parts: readonly Text[], separator = DOT): Text {
  return parts.flatMap((part, i) =>
    i === 0 ? [...itemsOf(part)] : [separator, ...itemsOf(part)],
  );
}

/**
 * Text with its plain strings in a role, neighbours merged first so no two
 * spans of the role touch. Spans keep their own role.
 */
export function toned(text: Text, role: Role): Text {
  const merged: (string | Span)[] = [];
  for (const item of itemsOf(text)) {
    const last = merged.at(-1);
    if (typeof item === "string" && typeof last === "string")
      merged[merged.length - 1] = last + item;
    else merged.push(item);
  }
  return merged.map((item) =>
    typeof item === "string" ? { role, text: item } : item,
  );
}

export interface SaidOptions {
  /** Between the subject and the details: "  " in a timeline, " · " in a toast. */
  readonly gap: string;
  /** The role of the details' plain strings, or null for the line's own. */
  readonly details: Role | null;
}

/** "✓ Received  14:28:03.214 · schema ✓": the symbol, subject and details. */
export function saidText(said: Said, options: SaidOptions): Text {
  const details =
    said.detail.length === 0
      ? []
      : [
          options.gap,
          ...itemsOf(
            options.details === null
              ? joined(said.detail)
              : toned(joined(said.detail), options.details),
          ),
        ];
  return [
    ...(said.symbol === null ? [] : [t.symbol(said.symbol), " "]),
    ...itemsOf(said.subject),
    ...details,
  ];
}

/** The role a toast or step is written in, by its symbol (spec §7.2, §9). */
export function toneOf(said: Said): Role | undefined {
  switch (said.symbol) {
    case "done":
    case "flowsTo":
      return "good";
    case "failed":
      return "bad";
    case "attention":
      return "attention";
    default:
      return undefined;
  }
}
