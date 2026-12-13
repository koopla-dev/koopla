// The loop between the model and the terminal (ADR-0033 §6): every message
// marks the screen dirty, and a paint happens when the frame clock says
// one is due, at most 10 a second. It holds the last grid, so a paint
// writes only the cells that changed, and the last KeyView, so a key is
// sent with what the screen showed. It does no I/O and keeps no timer:
// the session asks when the next paint is due, waits with ctx.sleep, then
// paints and writes what it returns.
import { FrameClock, paintScreen, type Grid } from "../../../kit/index.js";
import type { KeyView, State } from "../model/index.js";
import { frameOf } from "./draw.js";
import type { Look, Size } from "./look.js";

export class ScreenLoop {
  readonly #clock: FrameClock;
  #last: Grid | null = null;
  #view: KeyView = { page: 1, scrollMax: 0 };
  #size: Size;

  constructor(
    readonly look: Look,
    size: Size,
    clock: FrameClock = new FrameClock(),
  ) {
    this.#size = size;
    this.#clock = clock;
  }

  /** Something changed: returns when it will be painted. */
  changed(now: number): number {
    return this.#clock.mark(now);
  }

  /** When the next paint is due, or null when nothing changed. */
  dueAt(now: number): number | null {
    return this.#clock.dueAt(now);
  }

  /** The terminal was resized: the next paint redraws every cell. */
  resize(size: Size, now: number): number {
    this.#size = size;
    this.#last = null;
    return this.changed(now);
  }

  /** The screen was left, as for the editor: the next paint redraws every cell. */
  invalidate(now: number): number {
    this.#last = null;
    return this.changed(now);
  }

  /**
   * Paints the state when a paint is due: the output to write, "" when
   * nothing on screen changed, or null when it isn't due yet.
   */
  paint(state: State, now: number): string | null {
    if (!this.#clock.due(now)) return null;
    const frame = frameOf(state, this.#size, this.look);
    const out = paintScreen(this.#last, frame.grid, { color: this.look.color });
    this.#last = frame.grid;
    this.#view = frame.view;
    // A paint that writes nothing doesn't take the slot (FrameClock.unchanged).
    if (out === "") this.#clock.unchanged();
    else this.#clock.painted(now);
    return out;
  }

  /** What a key needs, as the screen last showed it. */
  get view(): KeyView {
    return this.#view;
  }

  /** The grid last painted, or null before the first paint. */
  get grid(): Grid | null {
    return this.#last;
  }
}
