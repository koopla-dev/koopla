// e: which editor runs, and how it is told the line (ADR-0033 §6, spec
// cli-dev §8.4). Pure: session.ts runs it through Host.spawn.
import { basename } from "node:path";

/** A program and its arguments, run with no shell. */
export interface EditorRun {
  readonly command: string;
  readonly args: readonly string[];
}

/** Editors that take --goto file:line. */
const GOTO = new Set(["code", "code-insiders", "codium", "cursor"]);
/** Editors that take file:line. */
const COLON = new Set(["subl", "zed", "hx"]);

/**
 * $VISUAL, else $EDITOR, split into words without a shell: spaces separate
 * them, and single or double quotes keep spaces inside one. Null when
 * neither is set.
 */
export function editorOf(
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] | null {
  for (const name of ["VISUAL", "EDITOR"]) {
    const words = wordsOf(env[name] ?? "");
    if (words.length > 0) return words;
  }
  return null;
}

/**
 * The editor's command line for a file at a line: --goto file:line for
 * VS Code and its forks, file:line for Sublime Text, Zed and Helix, and
 * +line file for every other, which covers vi, Vim, Neovim, nano, Emacs,
 * micro and Kakoune.
 */
export function editorRun(
  words: readonly string[],
  file: string,
  line: number,
): EditorRun {
  const [command = "", ...given] = words;
  const name = basename(command)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/u, "");
  const at = `${file}:${String(line)}`;
  const args = GOTO.has(name)
    ? ["--goto", at]
    : COLON.has(name)
      ? [at]
      : [`+${String(line)}`, file];
  return { command, args: [...given, ...args] };
}

/** A command line's words, quotes taken off. */
export function wordsOf(text: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  for (const ch of text) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/u.test(ch)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += ch;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}
