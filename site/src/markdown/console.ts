// Terminal blocks (`console`, spec §1.2) and CLI usage lines (`usage`, spec
// §8.1): drawn without Shiki, because what colours them is the line's role,
// not a grammar.
import type { ElementContent } from "hast";
import { h } from "hastscript";
import { codeClass } from "../code-theme.ts";

const prompt = "$ ";

export type ConsoleLine =
  | { readonly kind: "command"; readonly text: string }
  | { readonly kind: "continuation"; readonly text: string }
  | { readonly kind: "output"; readonly text: string };

/**
 * Sorts a terminal block's lines. A line starting with "$ " is a command; a
 * line after one that ends in a backslash continues it; the rest is output.
 */
export function consoleLines(code: string): ConsoleLine[] {
  const lines: ConsoleLine[] = [];
  let continues = false;
  for (const text of code.split("\n")) {
    if (continues) {
      lines.push({ kind: "continuation", text });
    } else if (text.startsWith(prompt)) {
      lines.push({ kind: "command", text: text.slice(prompt.length) });
    } else {
      lines.push({ kind: "output", text });
      continue;
    }
    continues = text.endsWith("\\");
  }
  return lines;
}

/** What Copy writes: the commands without "$ ", or nothing. */
export function consoleCopy(
  lines: readonly ConsoleLine[],
): { readonly text: string; readonly label: string } | undefined {
  const commands = lines.filter((l) => l.kind !== "output");
  const count = lines.filter((l) => l.kind === "command").length;
  if (count === 0) return undefined;
  return {
    text: commands.map((l) => l.text).join("\n"),
    label: count === 1 ? "Copy command" : `Copy ${String(count)} commands`,
  };
}

const span = (className: string, text: string): ElementContent =>
  h("span", { class: className }, text);

/** A command's words: the first in the accent, flags muted, the rest primary. */
function commandWords(text: string, first: boolean): ElementContent[] {
  let named = !first;
  return text.split(/(\s+)/u).map((word) => {
    if (word === "" || /^\s+$/u.test(word))
      return { type: "text", value: word };
    if (!named) {
      named = true;
      return span(codeClass.value, word);
    }
    return span(word.startsWith("-") ? codeClass.muted : codeClass.key, word);
  });
}

const glyphs: Readonly<Record<string, string>> = {
  "✓": "text-accent-fg",
  "✕": "text-status-danger",
  "!": "text-status-warning",
};

function outputLine(text: string): ElementContent[] {
  const match = /^(\s*)([✓✕!])(.*)$/u.exec(text);
  const glyph = match?.[2];
  if (match === null || glyph === undefined)
    return [span(codeClass.muted, text)];
  return [
    { type: "text", value: match[1] ?? "" },
    span(glyphs[glyph] ?? codeClass.muted, glyph),
    span(codeClass.muted, match[3] ?? ""),
  ];
}

/** A terminal block's lines, as the content of its <code>. */
export function consoleCode(lines: readonly ConsoleLine[]): ElementContent[] {
  return lines.flatMap((line, i) => {
    const content: ElementContent[] =
      line.kind === "command"
        ? [
            // Hidden as on the board, but still read: a screen reader hears
            // which lines are commands.
            h("span", { class: "sr-only" }, prompt),
            ...commandWords(line.text, true),
          ]
        : line.kind === "continuation"
          ? commandWords(line.text, false)
          : outputLine(line.text);
    return i === 0 ? content : [{ type: "text", value: "\n" }, ...content];
  });
}

/**
 * A usage line (spec §8.1): the program in the accent, <placeholders> and
 * [options] muted, the rest primary.
 */
export function usageCode(code: string): ElementContent[] {
  return code.split("\n").flatMap((line, i) => {
    const parts = line.split(/(<[^>]*>|\[[^\]]*\])/u).filter((p) => p !== "");
    const content = parts.flatMap((part, j): ElementContent[] => {
      if (/^[<[]/u.test(part)) return [span(codeClass.muted, part)];
      if (j > 0) return [span(codeClass.key, part)];
      const [, program = "", rest = ""] = /^(\S*)(.*)$/su.exec(part) ?? [];
      return [
        span(codeClass.value, program),
        ...(rest === "" ? [] : [span(codeClass.key, rest)]),
      ];
    });
    return i === 0 ? content : [{ type: "text", value: "\n" }, ...content];
  });
}
