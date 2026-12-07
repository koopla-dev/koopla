// @vitest-environment jsdom
// toc.ts: the current section in "On this page", the spec's Contents and the
// schema reference's definitions (spec §2.5, §4.6, §5.2).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enhanceToc } from "../../src/scripts/toc.ts";

const page = `
  <nav aria-label="On this page" data-toc id="toc">
    <a href="#install">Install</a>
    <a href="#run">Run</a>
    <a href="#pair">Pair</a>
    <a href="/spec/0.1/schemas/call/" aria-current="page">call</a>
  </nav>
  <main>
    <h2 id="install">Install</h2>
    <h2 id="run">Run</h2>
    <h2 id="pair">Pair</h2>
  </main>`;

let dispose: () => void = () => undefined;
let atBottom = false;

const $ = (selector: string): HTMLElement => {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`no ${selector}`);
  return element;
};

/** Places elements: their top and bottom, in viewport pixels. */
function place(element: Element, top: number, height = 20): void {
  element.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left: 0, right: 0 }) as DOMRect;
}

/** Puts each heading's top at the given offset, then scrolls. */
function scrollTo(tops: Record<string, number>): void {
  for (const [id, top] of Object.entries(tops)) place($(`#${id}`), top);
  window.dispatchEvent(new Event("scroll"));
}

const current = () =>
  [...document.querySelectorAll("#toc [aria-current=location]")].map(
    (link) => link.textContent,
  );

beforeEach(() => {
  document.body.innerHTML = page;
  atBottom = false;
  scrollTo({ install: 200, run: 900, pair: 1600 });
  dispose = enhanceToc(document, {
    schedule: (callback) => {
      callback();
    },
    isAtBottom: () => atBottom,
  });
});

afterEach(() => {
  dispose();
});

describe("enhanceToc", () => {
  it("does nothing on a page with no list", () => {
    dispose();
    document.body.innerHTML = '<main><h2 id="a">A</h2></main>';
    dispose = enhanceToc(document);
    expect(document.body.innerHTML).toBe('<main><h2 id="a">A</h2></main>');
  });

  it("marks the first entry before any heading reaches the line", () => {
    expect(current()).toEqual(["Install"]);
  });

  it("marks the last heading whose top has passed 96px from the top", () => {
    scrollTo({ install: -500, run: 96, pair: 700 });
    expect(current()).toEqual(["Run"]);
    expect($(`#toc a[href="#run"]`).hasAttribute("data-current")).toBe(true);

    scrollTo({ install: -900, run: -300, pair: 97 });
    expect(current()).toEqual(["Run"]);
  });

  it("moves the mark, leaving one current item", () => {
    scrollTo({ install: 10, run: 600, pair: 1200 });
    scrollTo({ install: -900, run: -300, pair: 40 });
    expect(current()).toEqual(["Pair"]);
    expect(document.querySelectorAll("#toc [data-current]")).toHaveLength(1);
  });

  it("marks the last heading at the bottom of the page", () => {
    atBottom = true;
    scrollTo({ install: -500, run: 50, pair: 300 });
    expect(current()).toEqual(["Pair"]);
  });

  it("leaves links to other pages alone", () => {
    scrollTo({ install: 0, run: 600, pair: 1200 });
    expect(
      $(`#toc a[href="/spec/0.1/schemas/call/"]`).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("makes a clicked item current at once, and keeps it while its heading shows", () => {
    $(`#toc a[href="#run"]`).click();
    expect(current()).toEqual(["Run"]);

    // The page can't scroll far enough to bring Run to the top.
    atBottom = true;
    scrollTo({ install: -100, run: 300, pair: 500 });
    expect(current()).toEqual(["Run"]);

    // Once the reader scrolls Run away, the position decides again.
    atBottom = false;
    scrollTo({ install: -1900, run: -1200, pair: 20 });
    expect(current()).toEqual(["Pair"]);
  });

  it("scrolls the current item into view inside the list's own box", () => {
    const toc = $("#toc");
    place(toc, 80, 400); // the box spans 80 to 480
    toc.scrollTop = 0;
    place($(`#toc a[href="#pair"]`), 500, 30); // below the box by 50

    scrollTo({ install: -900, run: -300, pair: 40 });
    expect(toc.scrollTop).toBe(50);

    place($(`#toc a[href="#install"]`), 60, 30); // above the box by 20
    scrollTo({ install: 10, run: 900, pair: 1600 });
    expect(toc.scrollTop).toBe(30);
  });
});
