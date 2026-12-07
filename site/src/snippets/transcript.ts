/**
 * CLI transcripts as data: the terminal session and the `koopla test` tab
 * (spec §7.1, §7.5). A transcript is written as the CLI prints it, one
 * string per line:
 *
 * - `$ ` starts a command;
 * - an empty string is a blank line, drawn as the board's 10 px gap before
 *   the next line rather than as a line of its own (spec §7.3);
 * - `{role text}` colours a span with one of the CLI's roles (OUTPUT.md §2);
 *   text outside braces is the default foreground.
 */

/** The CLI's colour roles (OUTPUT.md §2; spec §7.2). */
export type Role = "fg" | "bold" | "dim" | "green" | "red" | "yellow" | "blue";

export interface Span {
  readonly text: string;
  readonly role: Role;
}

export type Line =
  | { readonly kind: "command"; readonly text: string; readonly gap: boolean }
  | {
      readonly kind: "output";
      readonly spans: readonly Span[];
      readonly gap: boolean;
    };

const ROLES: ReadonlySet<string> = new Set<Role>([
  "fg",
  "bold",
  "dim",
  "green",
  "red",
  "yellow",
  "blue",
]);

/** Thrown for a transcript line that isn't well formed. */
export class TranscriptError extends Error {
  override readonly name = "TranscriptError";
}

const COMMAND = "$ ";

export function parseTranscript(source: readonly string[]): Line[] {
  const lines: Line[] = [];
  let gap = false;
  for (const raw of source) {
    if (raw === "") {
      gap = lines.length > 0;
      continue;
    }
    lines.push(
      raw.startsWith(COMMAND)
        ? { kind: "command", text: raw.slice(COMMAND.length), gap }
        : { kind: "output", spans: parseSpans(raw), gap },
    );
    gap = false;
  }
  return lines;
}

/** `{green ✓} wrote {bold koopla.json}` → spans. */
export function parseSpans(raw: string): Span[] {
  const spans: Span[] = [];
  const pattern = /\{(\w+) ([^{}]*)\}|([^{}]+)/gy;
  let end = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const [whole, role, styled, plain] = match;
    end += whole.length;
    if (plain !== undefined) {
      spans.push({ text: plain, role: "fg" });
    } else if (role !== undefined && styled !== undefined && isRole(role)) {
      spans.push({ text: styled, role });
    } else {
      throw new TranscriptError(`Unknown role in transcript line: ${raw}`);
    }
  }
  if (end !== raw.length) {
    throw new TranscriptError(`Unbalanced braces in transcript line: ${raw}`);
  }
  return spans;
}

function isRole(role: string): role is Role {
  return ROLES.has(role);
}

/** A line as plain text, as the CLI prints it without colour. */
export function plainText(line: Line): string {
  return line.kind === "command"
    ? COMMAND + line.text
    : line.spans.map((s) => s.text).join("");
}
