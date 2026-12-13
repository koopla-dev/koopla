// The why of a dev hub that failed (ADR-0036 §2): the last level=ERROR line
// in hub.log, as Go's slog text handler writes it: key=value pairs, with a
// value quoted when it holds a space, a quote or an equals sign.
import { readOptional } from "../daemon/index.js";

/** What the hub said when it failed, in its own words. */
export interface LoggedError {
  readonly msg: string;
  /** The error it logged with msg, when it logged one. */
  readonly error: string | undefined;
}

const PAIR = /([^\s=]+)=("(?:[^"\\]|\\.)*"|\S*)/gu;

/** The last level=ERROR line of a log's text, or undefined. */
export function lastLoggedError(
  log: string | undefined,
): LoggedError | undefined {
  if (log === undefined) return undefined;
  const lines = log.split(/\r?\n/u);
  for (let i = lines.length - 1; i >= 0; i--) {
    const fields = fieldsOf(lines[i] ?? "");
    if (fields.get("level") !== "ERROR") continue;
    return { msg: fields.get("msg") ?? "", error: fields.get("error") };
  }
  return undefined;
}

/** The last level=ERROR line of the log file, or undefined without one. */
export async function readLoggedError(
  file: string,
): Promise<LoggedError | undefined> {
  return lastLoggedError(await readOptional(file));
}

function fieldsOf(line: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const [, key, value] of line.matchAll(PAIR))
    if (key !== undefined && value !== undefined && !fields.has(key))
      fields.set(key, unquoted(value));
  return fields;
}

/** A Go-quoted value: JSON reads every escape slog writes but \x and \a. */
function unquoted(value: string): string {
  if (!value.startsWith('"')) return value;
  try {
    return JSON.parse(value) as string;
  } catch {
    return value.slice(1, -1).replaceAll(/\\(.)/gu, "$1");
  }
}
