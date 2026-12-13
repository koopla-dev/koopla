// One spinner line on stderr while a step runs (OUTPUT.md §6). It never
// leaves a trace: when the step ends the line is cleared.
import { paintPieces, piece, piecesOf, type Look } from "./render.js";
import { ESC } from "./style.js";
import { spinnerFrames } from "./symbols.js";
import type { Text } from "./text.js";

export const SPINNER_DELAY_MS = 100;
export const SPINNER_TICK_MS = 90;

export const CLEAR_LINE = `\r${ESC}[2K`;
export const HIDE_CURSOR = `${ESC}[?25l`;
export const SHOW_CURSOR = `${ESC}[?25h`;

export class Spinner {
  #frame = 0;
  #visible = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #ticker: ReturnType<typeof setInterval> | undefined;
  readonly #frames: readonly string[];

  constructor(
    private readonly write: (text: string) => void,
    private readonly look: Look,
    private label: Text,
  ) {
    this.#frames = look.glyphs ? spinnerFrames.glyphs : spinnerFrames.words;
    this.#timer = setTimeout(() => {
      this.#visible = true;
      this.write(HIDE_CURSOR);
      this.redraw();
      this.#ticker = setInterval(() => {
        this.#frame = (this.#frame + 1) % this.#frames.length;
        this.redraw();
      }, SPINNER_TICK_MS);
    }, SPINNER_DELAY_MS);
  }

  /** Rewrites the label in place, as a wait's progress grows. */
  relabel(label: Text): void {
    this.label = label;
    this.redraw();
  }

  /** Clears the line so something else can print; redraw() puts it back. */
  clear(): void {
    if (this.#visible) this.write(CLEAR_LINE);
  }

  redraw(): void {
    if (!this.#visible) return;
    const frame = this.#frames[this.#frame] ?? "";
    this.write(
      CLEAR_LINE +
        paintPieces(
          [
            piece(frame, this.look.color ? "green" : null),
            piece(" "),
            ...piecesOf(this.label, this.look),
          ],
          this.look,
        ),
    );
  }

  /** Clears the line, shows the cursor and stops the timers. */
  stop(): void {
    clearTimeout(this.#timer);
    clearInterval(this.#ticker);
    if (this.#visible) this.write(CLEAR_LINE + SHOW_CURSOR);
    this.#visible = false;
  }
}
