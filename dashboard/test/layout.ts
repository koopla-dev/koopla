// What jsdom doesn't do for the Events tests. It lays nothing out, so every
// element is 0 by 0, and the virtualised list reads its viewport's
// clientHeight and clientWidth to pick its rows: withViewport gives every
// element a size for the tests in the file. spoken reads a name that comes
// from content.
import { afterAll, beforeAll } from "vitest";

const KEYS = ["clientHeight", "clientWidth"] as const;

export function withViewport(height = 600, width = 900): void {
  const saved = KEYS.map(
    (key) =>
      [
        key,
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, key),
      ] as const,
  );
  beforeAll(() => {
    const size = { clientHeight: height, clientWidth: width };
    for (const key of KEYS)
      Object.defineProperty(HTMLElement.prototype, key, {
        configurable: true,
        get: () => size[key],
      });
  });
  afterAll(() => {
    for (const [key, d] of saved)
      if (d) Object.defineProperty(HTMLElement.prototype, key, d);
  });
}

/**
 * The name a screen reader hears from an element's content: its text
 * without aria-hidden parts, visually hidden text included.
 */
export function spoken(el: Element | undefined): string {
  if (el === undefined) return "";
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]'))
    hidden.remove();
  return copy.textContent.replace(/\s+/g, " ").trim();
}
