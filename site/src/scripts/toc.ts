// The current section in a list of the page's headings: "On this page" (spec
// §2.5), the spec's Contents (§4.6) and the schema reference's definitions
// (§5.2). Without JS the list is plain links with no current item.
//
// The markup contract: a `[data-toc]` element (the `<nav>`, which is also the
// box that scrolls when the list is taller than the viewport) holding links to
// `#ids` on the page. Links to other pages are left alone. The current link
// gets `aria-current="location"` and `data-current` (for `data-current:`
// styles); the others lose both.
//
// The current section is the last heading whose top has passed `offset` px
// below the viewport top, the first before any has (the boards), or the last
// heading at the bottom of the page. A
// scroll handler, throttled to one frame, measures the headings: the rule needs
// their positions, which an IntersectionObserver reports only at crossings.

export interface TocDeps {
  /** The line below the viewport top that a heading must pass, in px. */
  offset: number;
  /** Runs a measurement; one frame later in the browser. */
  schedule: (callback: () => void) => void;
  /** Whether the page is scrolled to its end. */
  isAtBottom: () => boolean;
}

const defaults: TocDeps = {
  offset: 96,
  schedule: (callback) => {
    requestAnimationFrame(callback);
  },
  isAtBottom: () =>
    window.innerHeight + window.scrollY >=
    document.documentElement.scrollHeight - 1,
};

interface Entry {
  link: HTMLAnchorElement;
  heading: HTMLElement;
}

/** Enhances every `[data-toc]` under `root`, and returns a function that stops. */
export function enhanceToc(
  root: Document,
  deps: Partial<TocDeps> = {},
): () => void {
  const { offset, schedule, isAtBottom } = { ...defaults, ...deps };
  const lists = [...root.querySelectorAll<HTMLElement>("[data-toc]")].map(
    (box) => ({ box, entries: entriesOf(box, root) }),
  );
  if (lists.every(({ entries }) => entries.length === 0))
    return () => undefined;
  const controller = new AbortController();

  let pinned: Entry | undefined;
  let queued = false;

  const update = () => {
    queued = false;
    for (const { box, entries } of lists) {
      if (pinned !== undefined && entries.includes(pinned)) {
        if (isOnScreen(pinned.heading)) {
          mark(box, entries, pinned);
          continue;
        }
        pinned = undefined;
      }
      mark(box, entries, currentOf(entries, offset, isAtBottom()));
    }
  };
  const request = () => {
    if (queued) return;
    queued = true;
    schedule(update);
  };

  for (const { box, entries } of lists) {
    box.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const entry = entries.find(({ link }) => link.contains(target));
        if (entry === undefined) return;
        pinned = entry;
        mark(box, entries, entry);
      },
      { signal: controller.signal },
    );
  }
  const options = { passive: true, signal: controller.signal };
  window.addEventListener("scroll", request, options);
  window.addEventListener("resize", request, options);
  update();
  return () => {
    controller.abort();
  };
}

function entriesOf(box: HTMLElement, root: Document): Entry[] {
  const entries: Entry[] = [];
  for (const link of box.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
    const id = decodeURIComponent(link.hash.slice(1));
    const heading = root.getElementById(id);
    if (heading !== null) entries.push({ link, heading });
  }
  return entries;
}

function currentOf(
  entries: Entry[],
  offset: number,
  atBottom: boolean,
): Entry | undefined {
  if (atBottom) return entries.at(-1);
  return (
    entries.findLast(
      ({ heading }) => heading.getBoundingClientRect().top <= offset,
    ) ?? entries[0]
  );
}

function isOnScreen(element: Element): boolean {
  const { top, bottom } = element.getBoundingClientRect();
  return bottom > 0 && top < window.innerHeight;
}

function mark(
  box: HTMLElement,
  entries: Entry[],
  current: Entry | undefined,
): void {
  for (const entry of entries) {
    if (entry === current) {
      entry.link.setAttribute("aria-current", "location");
      entry.link.setAttribute("data-current", "");
    } else {
      entry.link.removeAttribute("aria-current");
      entry.link.removeAttribute("data-current");
    }
  }
  if (current !== undefined) scrollIntoBox(box, current.link);
}

/**
 * Brings `item` into view inside `box` only, like scrollIntoView's
 * `block: "nearest"` without scrolling the page.
 */
function scrollIntoBox(box: HTMLElement, item: HTMLElement): void {
  const outer = box.getBoundingClientRect();
  const inner = item.getBoundingClientRect();
  if (inner.top < outer.top) box.scrollTop -= outer.top - inner.top;
  else if (inner.bottom > outer.bottom)
    box.scrollTop += inner.bottom - outer.bottom;
}
