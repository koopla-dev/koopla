/**
 * When each line of the terminal session shows, from the board's timings
 * (spec §7.4). Computed at build time and set as custom properties on each
 * line (ADR-0027 §5).
 */
import type { Line } from "./transcript.ts";

/** spec §7.4, in milliseconds. */
export const TIMING = {
  /** The first command appears (Main.dc.html). */
  start: 300,
  /** A command types this long after it appears. */
  typeAfter: 100,
  /** 40 characters a second… */
  perChar: 25,
  /** …and never faster than this. */
  minType: 500,
  /** The first output line after typing ends. */
  firstOutput: 400,
  /** koopla test's first line: its spinner, which isn't drawn. */
  slowFirstOutput: 800,
  /** Between output lines. */
  nextOutput: 200,
  /** The next command after the last output line, or after typing. */
  nextCommand: 500,
  /** The cursor line after the last line. */
  cursor: 400,
} as const;

/** Commands whose first output waits for a check (spec §7.4). */
const SLOW = /\bkoopla test\b/;

export interface Timed {
  readonly line: Line;
  /** When the line shows. */
  readonly delay: number;
  /** A command's typing: when it starts and how long it takes. */
  readonly type?: { readonly delay: number; readonly duration: number };
}

export interface Timeline {
  readonly lines: readonly Timed[];
  /** When the cursor line shows: the session's end. */
  readonly cursor: number;
}

export function timeline(lines: readonly Line[]): Timeline {
  const timed: Timed[] = [];
  let at: number = TIMING.start;
  let first = true;
  let slow = false;
  let last = at;
  for (const line of lines) {
    if (line.kind === "command") {
      if (timed.length > 0) at = last + TIMING.nextCommand;
      const duration = Math.max(
        TIMING.minType,
        line.text.length * TIMING.perChar,
      );
      const type = { delay: at + TIMING.typeAfter, duration };
      timed.push({ line, delay: at, type });
      last = type.delay + duration;
      first = true;
      slow = SLOW.test(line.text);
    } else {
      const wait = first
        ? slow
          ? TIMING.slowFirstOutput
          : TIMING.firstOutput
        : TIMING.nextOutput;
      at = last + wait;
      timed.push({ line, delay: at });
      last = at;
      first = false;
    }
  }
  return { lines: timed, cursor: last + TIMING.cursor };
}
