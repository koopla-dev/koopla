// How the full screen looks, and how big it is (spec cli-dev §3, §12). The
// grid holds roles, never colours: colour is chosen when it is painted.
import type { ClockTime } from "../../../kit/index.js";

export interface Look {
  /** Colour, or NO_COLOR and --no-color: used when the grid is painted. */
  readonly color: boolean;
  /** A UTF-8 locale: false draws ASCII frames and symbols as words. */
  readonly glyphs: boolean;
  /** How koopla commands are printed: "npx koopla" or "koopla". */
  readonly runner: string;
  /** A moment as a local time of day: the kit's clockTime, or a test's. */
  readonly clock: (ms: number) => ClockTime;
}

/** The terminal, in cells. */
export interface Size {
  readonly columns: number;
  readonly rows: number;
}
