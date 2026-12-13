/**
 * One thing at a time: shortcuts often drive a GUI app, and two at once can
 * fight over it (ADR-0039 §6).
 *
 * @module
 */
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();

  /** Runs `task` once every task given before it has finished, whatever its outcome. */
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
