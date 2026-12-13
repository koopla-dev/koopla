// Each output stream has its own mode (ADR-0006 §2).

export interface PrettyMode {
  readonly kind: "pretty";
  /** The kit may rewrite the line: animate a spinner, redraw a prompt. */
  readonly live: boolean;
  /** Glyphs need a UTF-8 locale; without one, symbols print as words. */
  readonly glyphs: boolean;
  /** The width lines are laid out for, in terminal cells. */
  readonly width: number;
}
export interface PlainMode {
  readonly kind: "plain";
}
export interface JsonMode {
  readonly kind: "json";
}
export type StreamMode = PrettyMode | PlainMode | JsonMode;

export interface Modes {
  readonly stdout: StreamMode;
  readonly stderr: StreamMode;
  /** No --json, and both stdin and stderr are terminals. */
  readonly interactive: boolean;
}

export interface StreamInfo {
  readonly isTTY: boolean;
  readonly columns?: number | undefined;
}

export interface ModeInputs {
  readonly json: boolean;
  readonly noColor: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: StreamInfo;
  readonly stderr: StreamInfo;
  readonly stdin: { readonly isTTY: boolean };
}

export const LAYOUT_WIDTH = 80;
export const MAX_WIDTH = 100;

export function detectModes(inputs: ModeInputs): Modes {
  return {
    stdout: streamMode(inputs, inputs.stdout),
    stderr: streamMode(inputs, inputs.stderr),
    interactive: !inputs.json && inputs.stdin.isTTY && inputs.stderr.isTTY,
  };
}

function streamMode(inputs: ModeInputs, stream: StreamInfo): StreamMode {
  const { env } = inputs;
  if (inputs.json) return { kind: "json" };
  if (inputs.noColor || nonEmpty(env["NO_COLOR"])) return { kind: "plain" };
  const glyphs = utf8Locale(env);
  const forced = nonEmpty(env["FORCE_COLOR"]) && env["FORCE_COLOR"] !== "0";
  const dumb = env["TERM"] === "dumb";
  // Forced colour beats TTY detection, TERM=dumb included (OUTPUT.md §4),
  // but never animates: a dumb terminal can't rewrite a line.
  if (forced && (!stream.isTTY || dumb)) {
    return { kind: "pretty", live: false, glyphs, width: LAYOUT_WIDTH };
  }
  if (!stream.isTTY || dumb) return { kind: "plain" };
  const columns = stream.columns ?? LAYOUT_WIDTH;
  return {
    kind: "pretty",
    live: true,
    glyphs,
    width: Math.min(columns > 0 ? columns : LAYOUT_WIDTH, MAX_WIDTH),
  };
}

/**
 * Whether glyphs can print: the POSIX effective locale, the first set of
 * LC_ALL, LC_CTYPE and LANG, is UTF-8. Windows Terminal (WT_SESSION) renders
 * UTF-8 whatever the locale says. A full screen without colour still asks.
 */
export function utf8Locale(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (nonEmpty(env["WT_SESSION"])) return true;
  const locale = [env["LC_ALL"], env["LC_CTYPE"], env["LANG"]].find(nonEmpty);
  return locale !== undefined && /utf-?8/iu.test(locale);
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

/** Where output goes: a TTY or not, and its width when it is one. */
export interface OutputStream extends StreamInfo {
  write(text: string): void;
}

/** Where answers come from: node:readline reads it, and choose sets raw mode. */
export type InputStream = NodeJS.ReadableStream & {
  readonly isTTY: boolean;
  setRawMode?: (mode: boolean) => unknown;
};
