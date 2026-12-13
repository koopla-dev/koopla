// The sequences that enter and leave the full screen (ADR-0036 §6, spec
// cli-dev §4). main.ts writes them around raw mode: escape sequences live
// only in the kit.
import { ESC, RESET } from "../style.js";
import { HIDE_CURSOR, SHOW_CURSOR } from "../spinner.js";

const ALTERNATE_SCREEN = `${ESC}[?1049h`;
const NORMAL_SCREEN = `${ESC}[?1049l`;

/**
 * Every mouse mode off: clicks, drags, motion and SGR reports. The view
 * never captures the mouse, so the terminal's own selection keeps working;
 * this undoes a mode an earlier program left on.
 */
const NO_MOUSE = ["1000", "1002", "1003", "1006"]
  .map((mode) => `${ESC}[?${mode}l`)
  .join("");

/** The alternate screen, the cursor hidden, and no mouse reporting. */
export const ENTER_SCREEN = ALTERNATE_SCREEN + HIDE_CURSOR + NO_MOUSE;

/**
 * The style reset, the cursor shown and the normal screen back, with the
 * scrollback as it was. Safe to write more than once.
 */
export const LEAVE_SCREEN = RESET + SHOW_CURSOR + NORMAL_SCREEN;
