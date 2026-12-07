// @vitest-environment jsdom
// search.ts: the search dialog on a fake Pagefind (spec §7, ADR-0028 §7).
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  enhanceSearch,
  type Pagefind,
  type PagefindFragment,
  type SearchDeps,
} from "../../src/scripts/search.ts";

// The markup SearchTrigger.astro and SearchDialog.astro render, without the
// classes.
const markup = `
  <button type="button" id="trigger" data-search-trigger aria-label="Search docs" hidden>
    <span>Search docs</span><kbd data-search-shortcut>⌘K</kbd>
  </button>
  <label>Name <input id="field" type="text"></label>
  <textarea id="area"></textarea>
  <select id="choice"><option>a</option></select>
  <div id="editable" contenteditable="true"></div>
  <h2 id="run">Run the hub</h2>
  <dialog data-search-dialog aria-label="Search docs">
    <input id="search-input" data-search-input role="combobox" aria-expanded="false"
      aria-controls="search-listbox" aria-autocomplete="list" maxlength="200">
    <button type="button" id="close" data-search-close><span><span class="sr-only">Close search (</span>Esc<span class="sr-only">)</span></span><span>Cancel</span></button>
    <div id="search-listbox" role="listbox" data-search-listbox>
      <div role="group" aria-labelledby="search-start-label" data-search-start>
        <div id="search-start-label">Start here</div>
        <div role="option" id="search-start-quickstart" aria-selected="false" data-href="/docs/quickstart/">Quickstart</div>
        <div role="option" id="search-start-spec" aria-selected="false" data-href="/spec/">Manifest spec</div>
        <div role="option" id="search-start-cli" aria-selected="false" data-href="/docs/cli/">CLI reference</div>
        <div role="option" id="search-start-errors" aria-selected="false" data-href="/docs/errors/">Error codes</div>
      </div>
    </div>
    <div data-search-state="loading" hidden>Loading search…</div>
    <div data-search-state="none" hidden>
      <p>No results for “<span data-search-query></span>”.</p>
      <a href="/docs/cli/">CLI reference</a>
    </div>
    <div data-search-state="error" hidden>
      <p>Search couldn't load.</p>
      <button type="button" id="retry" data-search-retry>Retry</button>
    </div>
    <span data-search-count></span>
    <p role="status" data-search-status></p>
    <template data-search-template="group">
      <div role="group"><div data-slot="label"></div></div>
    </template>
    <template data-search-template="option">
      <div role="option" aria-selected="false">
        <div data-slot="title"></div><div data-slot="where"></div><div data-slot="excerpt"></div>
      </div>
    </template>
    <template data-search-template="sub-option">
      <div role="option" aria-selected="false"><div data-slot="title"></div></div>
    </template>
  </dialog>`;

interface Sub {
  title: string;
  url: string;
  excerpt?: string;
  score?: number;
}

/** A page as Pagefind's fragment describes it. */
function page(
  title: string,
  url: string,
  section: string,
  options: { group?: string; excerpt?: string; subs?: Sub[] } = {},
): PagefindFragment {
  const subs = options.subs ?? [];
  return {
    url,
    excerpt: options.excerpt ?? `About ${title}`,
    meta: {
      title,
      ...(options.group === undefined ? {} : { group: options.group }),
    },
    filters: { section: [section] },
    sub_results: subs.map((sub) => ({
      title: sub.title,
      url: sub.url,
      excerpt: sub.excerpt ?? `In ${sub.title}`,
      weighted_locations: [
        { weight: 1, balanced_score: sub.score ?? 1, location: 0 },
      ],
    })),
  };
}

const manifestPages = [
  page("Manifest", "/docs/manifest/", "Docs", { group: "Reference" }),
  page("Koopla spec", "/spec/0.1/", "Spec"),
  page("Manifest is invalid", "/docs/errors/manifest-invalid/", "Docs", {
    group: "Errors",
  }),
  page("Changelog", "/changelog/", "Changelog"),
];

/** A Pagefind that answers every query with `answer(term)`. */
function fakePagefind(answer: (term: string) => PagefindFragment[]) {
  const searches: string[] = [];
  const pagefind: Pagefind = {
    init: () => Promise.resolve(),
    search: (term) => {
      searches.push(term);
      return Promise.resolve({
        results: answer(term).map((fragment, index) => ({
          id: String(index),
          data: () => Promise.resolve(fragment),
        })),
      });
    },
  };
  return { pagefind, searches };
}

const $ = (selector: string): HTMLElement => {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`no ${selector}`);
  return element;
};
const dialog = () => {
  const element = $("[data-search-dialog]");
  if (!(element instanceof HTMLDialogElement)) throw new Error("no dialog");
  return element;
};
const input = () => {
  const element = $("#search-input");
  if (!(element instanceof HTMLInputElement)) throw new Error("no input");
  return element;
};
const isOpen = () => dialog().hasAttribute("open");
const status = () => $("[data-search-status]").textContent;
const count = () => $("[data-search-count]").textContent;
const shown = (state: string) => !$(`[data-search-state="${state}"]`).hidden;
const options = () => [
  ...document.querySelectorAll<HTMLElement>("#search-listbox [role=option]"),
];
const titles = () =>
  options().map(
    (option) =>
      option.querySelector("[data-slot=title]")?.textContent ??
      option.textContent,
  );
const active = () =>
  options().filter((option) => option.getAttribute("aria-selected") === "true");
const groups = () =>
  [
    ...document.querySelectorAll<HTMLElement>("#search-listbox [role=group]"),
  ].map((group) => {
    const label = document.getElementById(
      group.getAttribute("aria-labelledby") ?? "",
    );
    return label?.textContent;
  });

function key(
  target: EventTarget,
  name: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: name,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

async function type(query: string): Promise<void> {
  input().value = query;
  input().dispatchEvent(new Event("input", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(120);
}

let dispose: () => void = () => undefined;
let navigate: Mock<(url: string) => void>;
let scrollIntoView: Mock<(options?: ScrollIntoViewOptions) => void>;

function setUp(deps: Partial<SearchDeps> = {}): void {
  dispose = enhanceSearch(document, {
    loadPagefind: () =>
      Promise.resolve(fakePagefind(() => manifestPages).pagefind),
    isApple: true,
    navigate,
    ...deps,
  });
}

function open(): void {
  $("#trigger").click();
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = markup;
  navigate = vi.fn<(url: string) => void>();
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  scrollIntoView = vi.fn<(options?: ScrollIntoViewOptions) => void>();
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  dispose();
  vi.useRealTimers();
});

describe("without the dialog", () => {
  it("leaves the trigger hidden and does nothing", () => {
    dialog().remove();
    setUp();
    expect($("#trigger").hidden).toBe(true);
    key(document.body, "k", { metaKey: true });
    expect(document.querySelector("dialog")).toBeNull();
  });
});

describe("the trigger (spec §7.1)", () => {
  it("shows itself with the platform's shortcut", () => {
    setUp({ isApple: true });
    expect($("#trigger").hidden).toBe(false);
    expect($("[data-search-shortcut]").textContent).toBe("⌘K");
  });

  it("reads Ctrl K elsewhere", () => {
    setUp({ isApple: false });
    expect($("[data-search-shortcut]").textContent).toBe("Ctrl K");
  });

  it("starts loading Pagefind when the pointer enters it or it gets focus, once", async () => {
    const loadPagefind = vi.fn(() =>
      Promise.resolve(fakePagefind(() => []).pagefind),
    );
    setUp({ loadPagefind });
    expect(loadPagefind).not.toHaveBeenCalled();
    $("#trigger").dispatchEvent(new MouseEvent("mouseenter"));
    $("#trigger").dispatchEvent(new FocusEvent("focus"));
    await vi.advanceTimersByTimeAsync(0);
    open();
    await type("manifest");
    expect(loadPagefind).toHaveBeenCalledTimes(1);
  });
});

describe("opening and closing (spec §7.2)", () => {
  beforeEach(() => {
    setUp();
  });

  it("opens on a click, focuses the input and shows START HERE", () => {
    open();
    expect(isOpen()).toBe(true);
    expect(document.activeElement).toBe(input());
    expect(titles()).toEqual([
      "Quickstart",
      "Manifest spec",
      "CLI reference",
      "Error codes",
    ]);
    expect(active().map((option) => option.id)).toEqual([
      "search-start-quickstart",
    ]);
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(input().getAttribute("aria-activedescendant")).toBe(
      "search-start-quickstart",
    );
    expect(count()).toBe("");
  });

  it("opens on ⌘K or Ctrl+K anywhere, even in a field, and closes on it", () => {
    $("#field").focus();
    const event = key($("#field"), "k", { metaKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(isOpen()).toBe(true);

    key(input(), "K", { ctrlKey: true, shiftKey: true });
    expect(isOpen()).toBe(false);

    key(document.body, "k", { ctrlKey: true });
    expect(isOpen()).toBe(true);
  });

  it("opens on / only outside text fields, selects and contenteditables", () => {
    for (const id of ["field", "area", "choice", "editable"]) {
      const event = key($(`#${id}`), "/");
      expect(event.defaultPrevented).toBe(false);
      expect(isOpen()).toBe(false);
    }
    const event = key(document.body, "/");
    expect(event.defaultPrevented).toBe(true);
    expect(isOpen()).toBe(true);
  });

  it("closes on Escape and gives focus back to the trigger", () => {
    open();
    key(input(), "Escape");
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe($("#trigger"));
  });

  it("closes on the Esc button", () => {
    open();
    $("#close").click();
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe($("#trigger"));
  });

  it("closes on a click on the backdrop, not inside", () => {
    open();
    dialog().getBoundingClientRect = () =>
      ({ top: 100, bottom: 500, left: 100, right: 740 }) as DOMRect;
    dialog().dispatchEvent(
      new MouseEvent("click", { bubbles: true, clientX: 300, clientY: 300 }),
    );
    expect(isOpen()).toBe(true);
    dialog().dispatchEvent(
      new MouseEvent("click", { bubbles: true, clientX: 20, clientY: 300 }),
    );
    expect(isOpen()).toBe(false);
  });

  it("keeps the query for the page view, selected", async () => {
    open();
    await type("manifest");
    key(input(), "Escape");
    open();
    expect(input().value).toBe("manifest");
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe("manifest".length);
    expect(titles()).toContain("Manifest");
  });

  it("wraps Tab inside the dialog", () => {
    open();
    $("#close").focus();
    expect(key($("#close"), "Tab").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input());
    expect(key(input(), "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe($("#close"));
  });
});

describe("results (spec §7.3, §7.5)", () => {
  it("searches 120ms after the last key, with the query trimmed", async () => {
    const fake = fakePagefind(() => manifestPages);
    setUp({ loadPagefind: () => Promise.resolve(fake.pagefind) });
    open();
    input().value = "manif";
    input().dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    input().value = "  manifest  ";
    input().dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    expect(fake.searches).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(fake.searches).toEqual(["manifest"]);
  });

  it("groups pages by section, Docs, Spec and Changelog, in Pagefind's order", async () => {
    setUp();
    open();
    await type("manifest");
    expect(groups()).toEqual(["Docs", "Spec", "Changelog"]);
    expect(titles()).toEqual([
      "Manifest",
      "Manifest is invalid",
      "Koopla spec",
      "Changelog",
    ]);
    expect(count()).toBe("4 results");
    expect(status()).toBe("4 results");
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(active()).toEqual([options()[0]]);
    expect(input().getAttribute("aria-activedescendant")).toBe(
      options()[0]?.id,
    );
  });

  it("shows a page's best heading, where it is and a safe excerpt, then two more headings", async () => {
    const fragment = page(
      "Manifest is invalid",
      "/docs/errors/manifest-invalid/",
      "Docs",
      {
        group: "Errors",
        subs: [
          {
            title: "Manifest is invalid",
            url: "/docs/errors/manifest-invalid/",
            score: 2,
          },
          {
            title: "What to try",
            url: "/docs/errors/manifest-invalid/#what-to-try",
            excerpt:
              'fails the <mark>manifest</mark> &lt;checks&gt;<img src=x onerror="alert(1)">',
            score: 9,
          },
          {
            title: "Why it happens",
            url: "/docs/errors/manifest-invalid/#why",
            score: 5,
          },
          {
            title: "Example",
            url: "/docs/errors/manifest-invalid/#example",
            score: 1,
          },
        ],
      },
    );
    setUp({
      loadPagefind: () =>
        Promise.resolve(fakePagefind(() => [fragment]).pagefind),
    });
    open();
    await type("manifest");
    const [best, ...rest] = options();
    expect(best?.querySelector("[data-slot=title]")?.textContent).toBe(
      "Manifest is invalid",
    );
    expect(best?.querySelector("[data-slot=where]")?.textContent).toBe(
      "Errors › What to try",
    );
    const excerpt = best?.querySelector("[data-slot=excerpt]");
    expect(excerpt?.innerHTML).toBe(
      "fails the <mark>manifest</mark> &lt;checks&gt;",
    );
    expect(best?.dataset["href"]).toBe(
      "/docs/errors/manifest-invalid/#what-to-try",
    );
    expect(rest.map((option) => option.textContent.trim())).toEqual([
      "Why it happens",
      "Manifest is invalid",
    ]);
    expect(count()).toBe("1 result");
  });

  it("hides where a page is when it has no group or heading", async () => {
    setUp();
    open();
    await type("manifest");
    const spec = options()[2];
    expect(spec?.querySelector<HTMLElement>("[data-slot=where]")?.hidden).toBe(
      true,
    );
  });

  it("keeps the previous results while the next query waits", async () => {
    setUp();
    open();
    await type("manifest");
    const before = options();
    input().value = "manifest inv";
    input().dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(60);
    expect(options()).toEqual(before);
  });

  it("shows only the newest query's results", async () => {
    const slow = page("Slow", "/docs/slow/", "Docs");
    const fast = page("Fast", "/docs/fast/", "Docs");
    const pagefind: Pagefind = {
      search: (term) =>
        new Promise((resolve) => {
          const fragment = term === "slow" ? slow : fast;
          setTimeout(
            () => {
              resolve({
                results: [{ id: term, data: () => Promise.resolve(fragment) }],
              });
            },
            term === "slow" ? 500 : 10,
          );
        }),
    };
    setUp({ loadPagefind: () => Promise.resolve(pagefind) });
    open();
    await type("slow");
    await type("fast");
    await vi.advanceTimersByTimeAsync(600);
    expect(titles()).toEqual(["Fast"]);
  });

  it("shows the first 20 options of many and says how many there are", async () => {
    const many = Array.from({ length: 43 }, (_, index) =>
      page(`Page ${String(index)}`, `/docs/p${String(index)}/`, "Docs"),
    );
    setUp({
      loadPagefind: () => Promise.resolve(fakePagefind(() => many).pagefind),
    });
    open();
    await type("page");
    expect(options()).toHaveLength(20);
    expect(count()).toBe("20 of 43 results. Add a word to narrow them.");
  });

  it("says when nothing matches, and Enter does nothing", async () => {
    setUp({
      loadPagefind: () => Promise.resolve(fakePagefind(() => []).pagefind),
    });
    open();
    await type("zzz");
    expect(shown("none")).toBe(true);
    expect($("[data-search-query]").textContent).toBe("zzz");
    expect(status()).toBe("No results for zzz");
    expect(count()).toBe("");
    expect(options()).toEqual([]);
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    key(input(), "Enter");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("shows No results when Pagefind only matches far shorter words", async () => {
    // Pagefind matches a query word's prefix: "qwrtplkjh" finds the word "q".
    const short = page("Keys", "/docs/keys/", "Docs", {
      excerpt: "Press <mark>q</mark> to quit",
    });
    setUp({
      loadPagefind: () => Promise.resolve(fakePagefind(() => [short]).pagefind),
    });
    open();
    await type("qwrtplkjh");
    expect(shown("none")).toBe(true);
    expect(status()).toBe("No results for qwrtplkjh");
    expect(options()).toEqual([]);
  });

  it("keeps a page whose match is a longer word, or half the query word's length", async () => {
    const pairing = page("Pairing", "/docs/pairing/", "Docs", {
      excerpt: "A <mark>pairing</mark> code works once",
    });
    const short = page("Keys", "/docs/keys/", "Docs", {
      excerpt: "Press <mark>q</mark> to quit",
    });
    const sub = page("Rules", "/docs/rules/", "Docs", {
      excerpt: "Nothing marked here",
      subs: [
        {
          title: "Pins",
          url: "/docs/rules/#pins",
          excerpt: "<mark>pai</mark>",
        },
      ],
    });
    setUp({
      loadPagefind: () =>
        Promise.resolve(fakePagefind(() => [pairing, short, sub]).pagefind),
    });
    open();
    await type("pair");
    expect(count()).toBe("2 results");
    expect(titles()).not.toContain("Keys");
  });

  it("goes back to START HERE when the query is cleared or only spaces", async () => {
    const fake = fakePagefind(() => manifestPages);
    setUp({ loadPagefind: () => Promise.resolve(fake.pagefind) });
    open();
    await type("manifest");
    await type("   ");
    expect(titles()[0]).toBe("Quickstart");
    expect(count()).toBe("");
    expect(fake.searches).toEqual(["manifest"]);
  });
});

describe("loading and failing (spec §7.5)", () => {
  it("shows Loading only after 300ms, so a fast load never flashes", async () => {
    let finish: (pagefind: Pagefind) => void = () => undefined;
    setUp({
      loadPagefind: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    open();
    await type("manifest");
    await vi.advanceTimersByTimeAsync(299);
    expect(shown("loading")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(shown("loading")).toBe(true);
    expect($("#search-listbox").hidden).toBe(true);
    expect(status()).toBe("Loading search");

    finish(fakePagefind(() => manifestPages).pagefind);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown("loading")).toBe(false);
    expect(titles()).toHaveLength(4);
  });

  it("offers Retry when Pagefind can't load, which loads again and repeats the query", async () => {
    const loadPagefind = vi
      .fn<() => Promise<Pagefind>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(fakePagefind(() => manifestPages).pagefind);
    setUp({ loadPagefind });
    open();
    await type("manifest");
    expect(shown("error")).toBe(true);
    expect(status()).toBe("Search couldn't load");
    expect(input().disabled).toBe(false);

    $("#retry").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(loadPagefind).toHaveBeenCalledTimes(2);
    expect(shown("error")).toBe(false);
    expect(titles()).toHaveLength(4);
  });

  it("offers Retry when a search throws", async () => {
    setUp({
      loadPagefind: () =>
        Promise.resolve({
          search: () => Promise.reject(new Error("bad index")),
        }),
    });
    open();
    await type("manifest");
    expect(shown("error")).toBe(true);
  });

  it("wraps Tab through Retry in the error state", async () => {
    setUp({ loadPagefind: () => Promise.reject(new Error("offline")) });
    open();
    await type("manifest");
    $("#retry").focus();
    key($("#retry"), "Tab");
    expect(document.activeElement).toBe(input());
  });
});

describe("keyboard and opening a result (spec §7.4)", () => {
  beforeEach(async () => {
    setUp();
    open();
    await type("manifest");
  });

  it("moves with ↓ and ↑, wrapping, while focus stays in the input", () => {
    const ids = options().map((option) => option.id);
    expect(key(input(), "ArrowDown").defaultPrevented).toBe(true);
    expect(input().getAttribute("aria-activedescendant")).toBe(ids[1]);
    key(input(), "ArrowDown");
    key(input(), "ArrowDown");
    key(input(), "ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(ids[0]);
    key(input(), "ArrowUp");
    expect(input().getAttribute("aria-activedescendant")).toBe(ids[3]);
    expect(active()).toEqual([options()[3]]);
    expect(document.activeElement).toBe(input());
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "nearest",
    });
  });

  it("makes the option under the pointer active", () => {
    options()[2]?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(active()).toEqual([options()[2]]);
  });

  it("opens the active option on Enter", () => {
    key(input(), "ArrowDown");
    key(input(), "Enter");
    expect(navigate).toHaveBeenCalledWith("/docs/errors/manifest-invalid/");
  });

  it("opens an option on a click", () => {
    options()[3]?.click();
    expect(navigate).toHaveBeenCalledWith("/changelog/");
  });

  it("opens a START HERE option", async () => {
    await type("");
    key(input(), "ArrowDown");
    key(input(), "Enter");
    expect(navigate).toHaveBeenCalledWith("/spec/");
  });

  it("closes and focuses the heading for a result on this page", async () => {
    dispose();
    document.body.innerHTML = markup;
    const here = page("Here", "/", "Docs", {
      subs: [{ title: "Run the hub", url: "/#run", score: 3 }],
    });
    setUp({
      loadPagefind: () => Promise.resolve(fakePagefind(() => [here]).pagefind),
    });
    open();
    await type("run");
    key(input(), "Enter");
    expect(navigate).not.toHaveBeenCalled();
    expect(isOpen()).toBe(false);
    expect(window.location.hash).toBe("#run");
    expect(document.activeElement).toBe($("#run"));
    expect($("#run").getAttribute("tabindex")).toBe("-1");
  });
});
