// Text says what things are, never what colour they are (ADR-0006 §3.1).
// This file imports nothing: every other kit file builds on it.

/** What a span of text is. The kit decides how each role looks. */
export type Role =
  | "subject" // what the line is about: bold, never cut
  | "detail" // context nobody needs to act on: bright black
  | "advice" // what to do, after a separator like a detail: default fg
  | "command" // a command to copy, printed as given: green, never cut
  | "koopla" // a koopla command, printed the way the user ran koopla
  | "path" // a file or document path outside the subject: blue, never cut
  | "link" // a URL: blue, never cut
  | "type" // a schema type: blue
  | "bad" // failed, breaking: red
  | "good" // passed, compatible: green
  | "attention"; // needs a look, such as a breaking change no rule uses: yellow

/** The symbols of OUTPUT.md §1, by meaning. */
export type SymbolName =
  | "done"
  | "failed"
  | "attention"
  | "retrying"
  | "live"
  | "offline"
  | "answer"
  | "flowsTo"
  | "next"
  | "added"
  | "changed"
  | "removed"
  // koopla dev only (spec cli-dev §12.1)
  | "waiting"
  | "paused"
  | "none";

export interface Span {
  readonly role: Role | "symbol";
  /** The data, or the symbol's name when the role is "symbol". */
  readonly text: string;
  /** For a koopla command: environment set before it, "KOOPLA_DEBUG=1". */
  readonly env?: string;
  /** For a koopla command: a command to run first, "cd ../.." → "cd ../.. && …". */
  readonly before?: string;
  /**
   * For a koopla command: a command whose output it reads on stdin,
   * 'printf %s "$MCP_TOKEN"' → 'printf %s "$MCP_TOKEN" | …'.
   */
  readonly pipe?: string;
}

/** A plain string is body text in the terminal's default foreground. */
export type Text = string | Span | readonly (string | Span)[];

const span =
  (role: Role) =>
  (text: string): Span => ({ role, text });

export const t = {
  subject: span("subject"),
  detail: span("detail"),
  advice: span("advice"),
  command: span("command"),
  /** A koopla command, e.g. t.koopla("rules", "apply", "my rules/"). */
  koopla: (...args: string[]): Span => ({
    role: "koopla",
    text: args.map(shellQuote).join(" "),
  }),
  path: span("path"),
  link: span("link"),
  type: span("type"),
  bad: span("bad"),
  good: span("good"),
  attention: span("attention"),
  symbol: (name: SymbolName): Span => ({ role: "symbol", text: name }),
} as const;

/** A koopla span as a command line, with its environment and runner. */
export function kooplaLine(span: Span, runner: string): string {
  return [
    span.before === undefined ? undefined : `${span.before} &&`,
    span.pipe === undefined ? undefined : `${span.pipe} |`,
    span.env,
    runner,
    span.text,
  ]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");
}

/** The items of a Text, in order. */
export function itemsOf(text: Text): readonly (string | Span)[] {
  if (typeof text === "string" || "role" in text) return [text];
  return text;
}

/** "1 action", "2 actions", "0 events". */
export function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${String(n)} ${n === 1 ? noun : plural}`;
}

/** "<0.1s", "0.3s" under a minute, then "1m 12s". */
export function duration(ms: number): string {
  if (ms < 100) return "<0.1s";
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`;
}

const SHELL_SAFE = /^[\w@%+=:,./-]+$/u;

/** Quotes one argument for a POSIX shell, only when it needs it. */
export function shellQuote(arg: string): string {
  if (SHELL_SAFE.test(arg)) return arg;
  return `"${arg.replace(/["\\$`]/gu, (c) => `\\${c}`)}"`;
}
