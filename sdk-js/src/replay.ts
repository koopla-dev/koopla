/**
 * The calls this process has run, by id and attempt, so a replayed call is
 * refused (spec §7, ADR-0011 §5). Best effort: each process has its own.
 *
 * @module
 */

/** Twice the signature's 5-minute tolerance. */
export const replayWindowMs = 10 * 60_000;

/** Entries beyond this drop the oldest. */
export const replayCapacity = 10_000;

export class ReplayCache {
  // Insertion order is age order, because entries are only ever added.
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly windowMs = replayWindowMs,
    private readonly capacity = replayCapacity,
  ) {}

  /** Whether the attempt has run in the window. */
  has(id: string, attempt: number): boolean {
    this.expire();
    return this.seen.has(key(id, attempt));
  }

  /** Records the attempt. False when it was already there. */
  add(id: string, attempt: number): boolean {
    this.expire();
    const k = key(id, attempt);
    if (this.seen.has(k)) {
      return false;
    }
    this.seen.set(k, Date.now() + this.windowMs);
    while (this.seen.size > this.capacity) {
      this.dropOldest();
    }
    return true;
  }

  private expire(): void {
    const now = Date.now();
    for (const [k, expires] of this.seen) {
      if (expires > now) {
        return;
      }
      this.seen.delete(k);
    }
  }

  private dropOldest(): void {
    for (const k of this.seen.keys()) {
      this.seen.delete(k);
      return;
    }
  }
}

function key(id: string, attempt: number): string {
  return `${String(attempt)} ${id}`;
}
