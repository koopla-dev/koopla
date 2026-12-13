// The frame clock (ADR-0036 §6): at most one paint per 100 ms. Anything that
// changes what's shown marks it dirty, and the paint happens at the next
// slot, so a key shows within 100 ms however fast rows arrive. It keeps no
// timer: the caller asks when the next paint is due, waits with ctx.sleep
// and paints, so tests drive it with a fake clock.

/** 10 frames a second, at most. */
export const FRAME_MS = 100;

export class FrameClock {
  #dirty = false;
  #painted = Number.NEGATIVE_INFINITY;

  constructor(readonly interval: number = FRAME_MS) {}

  /** Something changed: returns when it will be painted. */
  mark(now: number): number {
    this.#dirty = true;
    return this.dueAt(now) ?? now;
  }

  /**
   * When the next paint is due, or null when nothing changed: now, or one
   * interval after the last paint when that is later.
   */
  dueAt(now: number): number | null {
    if (!this.#dirty) return null;
    return Math.max(now, this.#painted + this.interval);
  }

  /** Whether to paint now. */
  due(now: number): boolean {
    const at = this.dueAt(now);
    return at !== null && at <= now;
  }

  /** A paint happened: clean until the next mark. */
  painted(now: number): void {
    this.#dirty = false;
    this.#painted = now;
  }

  /**
   * A paint was due, but nothing on screen changed, so nothing was written:
   * clean, and the slot stays free. A key just after it paints at once
   * rather than a whole interval later, and writes stay 100 ms apart.
   */
  unchanged(): void {
    this.#dirty = false;
  }

  get dirty(): boolean {
    return this.#dirty;
  }
}
