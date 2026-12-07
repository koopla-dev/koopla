// The 16-colour palette (OUTPUT.md §2). The names are the keys of
// color.terminal in design/tokens.json; the CLI hardcodes them and does not
// import @koopla/design at runtime (ADR-0002 §4).
import type { Role } from "./text.js";

export type Color =
  "green" | "red" | "yellow" | "blue" | "bright-black" | "bold-white";

/**
 * The SGR parameter for each colour. "bold-white" is bold in the default
 * foreground, never white, which is invisible on a light theme.
 */
export const sgr: Readonly<Record<Color, string>> = {
  green: "32",
  red: "31",
  yellow: "33",
  blue: "34",
  "bright-black": "90",
  "bold-white": "1",
};

/** How each role looks. null is the terminal's default foreground. */
export const roleColor: Readonly<Record<Role, Color | null>> = {
  subject: "bold-white",
  detail: "bright-black",
  advice: null,
  command: "green",
  koopla: "green",
  path: "blue",
  link: "blue",
  type: "blue",
  bad: "red",
  good: "green",
  attention: "yellow",
};

export const ESC = "\u001b";
export const RESET = `${ESC}[0m`;

/** Wraps text in its colour and a reset, so no style crosses a span. */
export function paint(text: string, color: Color | null): string {
  if (color === null || text === "") return text;
  return `${ESC}[${sgr[color]}m${text}${RESET}`;
}
