// The search dialog (spec §7, ADR-0028 §7): Pagefind's JavaScript API behind
// our own modal, loaded the first time someone searches or goes near the
// trigger. Without JS the triggers stay hidden.
//
// The markup contract (SearchTrigger.astro and SearchDialog.astro):
//
// - `[data-search-trigger]` buttons, `hidden` in the HTML. A
//   `[data-search-shortcut]` inside one gets "⌘K" or "Ctrl K".
// - One `dialog[data-search-dialog]` holding:
//   - `[data-search-input]`, the combobox, and `[data-search-close]`
//   - `[data-search-listbox]`, whose `[data-search-start]` group of
//     `[role=option][data-href]` options is the empty-query state
//   - `[data-search-state="loading"|"none"|"error"]`, each `hidden`; "none"
//     holds `[data-search-query]`, and "error" holds `[data-search-retry]`
//   - `[data-search-count]` and the `[data-search-status]` live region
//   - `template[data-search-template="group"|"option"|"sub-option"]`, whose
//     elements carry `[data-slot="label"|"title"|"where"|"excerpt"]`
//
// Pagefind indexes each page's `data-pagefind-body`. Results are grouped by
// the `section` filter and labelled with the `group` meta (Errors, Reference).

/** A heading inside a page that matched, from Pagefind's fragment. */
export interface PagefindSubResult {
  title: string;
  url: string;
  excerpt: string;
  weighted_locations?: {
    weight: number;
    balanced_score: number;
    location: number;
  }[];
}

/** What Pagefind's `result.data()` returns for one page. */
export interface PagefindFragment {
  url: string;
  excerpt: string;
  meta: Record<string, string | undefined>;
  filters: Record<string, string[] | undefined>;
  sub_results: PagefindSubResult[];
}

/** The part of Pagefind's JavaScript API that the dialog uses. */
export interface Pagefind {
  init?: () => Promise<void>;
  search: (term: string) => Promise<{
    results: { id: string; data: () => Promise<PagefindFragment> }[];
  }>;
}

export interface SearchDeps {
  loadPagefind: () => Promise<Pagefind>;
  /** Shows "⌘K" when true and "Ctrl K" otherwise. */
  isApple: boolean;
  /** Goes to a result on another page. */
  navigate: (url: string) => void;
}

const PAGEFIND_URL = "/pagefind/pagefind.js";
const DEBOUNCE_MS = 120; // spec §7.5 Typing
const LOADING_DELAY_MS = 300; // spec §7.5 Loading
const MAX_OPTIONS = 20; // spec §7.3
const MORE_HEADINGS = 2; // spec §7.3: a page's headings after its best hit
const SECTIONS = ["Docs", "Spec", "Changelog"];
const NOT_TEXT = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function defaults(): SearchDeps {
  return {
    loadPagefind: async () => {
      const module: unknown = await import(/* @vite-ignore */ PAGEFIND_URL);
      return module as Pagefind;
    },
    isApple: /Mac|iPhone|iPad|iPod/.test(navigator.userAgent),
    navigate: (url) => {
      window.location.assign(url);
    },
  };
}

/** Finds the dialog's parts, or null when any is missing. */
function partsOf(dialog: HTMLDialogElement) {
  const one = (selector: string) => dialog.querySelector<HTMLElement>(selector);
  const template = (name: string) =>
    dialog.querySelector<HTMLTemplateElement>(
      `template[data-search-template="${name}"]`,
    );
  return allFound({
    input: dialog.querySelector<HTMLInputElement>("input[data-search-input]"),
    close: one("[data-search-close]"),
    listbox: one("[data-search-listbox]"),
    start: one("[data-search-start]"),
    loading: one('[data-search-state="loading"]'),
    none: one('[data-search-state="none"]'),
    error: one('[data-search-state="error"]'),
    query: one("[data-search-query]"),
    retry: one("[data-search-retry]"),
    count: one("[data-search-count]"),
    status: one("[data-search-status]"),
    group: template("group"),
    option: template("option"),
    "sub-option": template("sub-option"),
  });
}

type Found<T> = { [K in keyof T]: NonNullable<T[K]> };

function allFound<T extends Record<string, unknown>>(
  parts: T,
): Found<T> | null {
  return Object.values(parts).every((part) => part !== null)
    ? (parts as Found<T>)
    : null;
}

/** One page in the results, ready to draw. */
interface Hit {
  section: string;
  title: string;
  where: string;
  url: string;
  excerpt: string;
  more: { title: string; url: string }[];
}

/**
 * Turns Pagefind's pages into hits: each page's best heading, then up to two
 * more, with no more than `MAX_OPTIONS` options in all.
 */
function hitsOf(pages: PagefindFragment[]): Hit[] {
  const hits: Hit[] = [];
  let room = MAX_OPTIONS;
  for (const page of pages) {
    if (room === 0) break;
    const ranked = [...page.sub_results].sort((a, b) => score(b) - score(a));
    const best = ranked[0];
    const title = page.meta["title"] ?? best?.title ?? page.url;
    const heading =
      best !== undefined && best.title !== title ? best.title : "";
    const more = ranked
      .slice(1, 1 + Math.min(MORE_HEADINGS, room - 1))
      .map(({ title: moreTitle, url }) => ({ title: moreTitle, url }));
    hits.push({
      section: page.filters["section"]?.[0] ?? "Docs",
      title,
      where: [page.meta["group"], heading]
        .filter((part) => part !== undefined && part !== "")
        .join(" › "),
      url: best?.url ?? page.url,
      excerpt: best?.excerpt ?? page.excerpt,
      more,
    });
    room -= 1 + more.length;
  }
  const order = (hit: Hit) => {
    const index = SECTIONS.indexOf(hit.section);
    return index === -1 ? SECTIONS.length : index;
  };
  return hits.sort((a, b) => order(a) - order(b));
}

/**
 * Whether Pagefind's match is worth showing. Pagefind matches a prefix of each
 * query word, so a nonsense word such as "qwrtplkjh" finds the word "q". A
 * page counts when one of its marked words is at least half as long as a
 * query word; a page with no marks isn't judged. Otherwise "No results" (spec §7.5) never shows.
 */
export function isRelevant(page: PagefindFragment, term: string): boolean {
  const marked = [page.excerpt, ...page.sub_results.map((sub) => sub.excerpt)]
    .flatMap((excerpt) => [...excerpt.matchAll(/<mark>(.*?)<\/mark>/gu)])
    .map((match) => match[1] ?? "");
  if (marked.length === 0) return true;
  const words = term.split(/\s+/u).filter((word) => word !== "");
  return marked.some((word) =>
    words.some((query) => word.length * 2 >= query.length),
  );
}

function score(sub: PagefindSubResult): number {
  return (sub.weighted_locations ?? []).reduce(
    (sum, location) => sum + location.balanced_score,
    0,
  );
}

/**
 * Pagefind's excerpt as nodes: its text and its `<mark>`s, and nothing else,
 * so markup in the indexed text can never become elements on the page.
 */
function excerptNodes(html: string, doc: Document): Node[] {
  const parsed = doc.createElement("template");
  parsed.innerHTML = html;
  const walk = (node: Node): Node[] => {
    if (node.nodeType === Node.TEXT_NODE) {
      return [doc.createTextNode(node.textContent ?? "")];
    }
    if (node.nodeName === "MARK") {
      const mark = doc.createElement("mark");
      mark.textContent = node.textContent;
      return [mark];
    }
    return [...node.childNodes].flatMap(walk);
  };
  return [...parsed.content.childNodes].flatMap(walk);
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('[contenteditable]:not([contenteditable="false"])')) {
    return true;
  }
  if (target instanceof HTMLInputElement) return !NOT_TEXT.has(target.type);
  return (
    target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
  );
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Enhances the page's search dialog and triggers, and returns a function that
 * stops listening. Does nothing on a page without the dialog.
 */
export function enhanceSearch(
  root: Document,
  deps: Partial<SearchDeps> = {},
): () => void {
  const { loadPagefind, isApple, navigate } = { ...defaults(), ...deps };
  const dialog = root.querySelector<HTMLDialogElement>(
    "dialog[data-search-dialog]",
  );
  const parts = dialog === null ? null : partsOf(dialog);
  if (dialog === null || parts === null) return () => undefined;
  const { input, listbox, start } = parts;
  const states = {
    loading: parts.loading,
    none: parts.none,
    error: parts.error,
  };
  const triggers = [
    ...root.querySelectorAll<HTMLElement>("[data-search-trigger]"),
  ];
  const startOptions = [
    ...start.querySelectorAll<HTMLElement>("[role=option]"),
  ];
  const controller = new AbortController();
  const on = { signal: controller.signal };

  let loading: Promise<Pagefind> | undefined;
  let ready = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let loadingTimer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;
  let query = "";
  let options: HTMLElement[] = [];
  let active = -1;
  let opener: HTMLElement | null = null;
  let returnFocus: HTMLElement | null = null;

  /** Loads Pagefind once; a failed load is tried again next time. */
  const load = (): Promise<Pagefind> => {
    if (loading !== undefined) return loading;
    const attempt = (async () => {
      const pagefind = await loadPagefind();
      await pagefind.init?.();
      ready = true;
      return pagefind;
    })();
    loading = attempt;
    void attempt.catch(() => {
      if (loading === attempt) loading = undefined;
    });
    return attempt;
  };
  const preload = () => {
    load().catch(() => undefined);
  };

  const announce = (message: string) => {
    parts.status.textContent = message;
  };
  const show = (view: "list" | keyof typeof states) => {
    listbox.hidden = view !== "list";
    if (listbox.hidden) listbox.replaceChildren();
    for (const [name, element] of Object.entries(states)) {
      element.hidden = name !== view;
    }
  };
  const setActive = (index: number, scroll: boolean) => {
    active = index;
    options.forEach((option, i) => {
      option.setAttribute("aria-selected", String(i === index));
    });
    const current = options[index];
    if (current === undefined) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    input.setAttribute("aria-activedescendant", current.id);
    if (scroll) current.scrollIntoView({ block: "nearest" });
  };
  const setOptions = (next: HTMLElement[]) => {
    options = next;
    input.setAttribute("aria-expanded", String(next.length > 0));
    setActive(next.length > 0 ? 0 : -1, false);
  };
  const cancel = () => {
    run += 1;
    clearTimeout(debounce);
    clearTimeout(loadingTimer);
  };

  const showStart = () => {
    cancel();
    query = "";
    listbox.replaceChildren(start);
    show("list");
    setOptions(startOptions);
    parts.count.textContent = "";
  };

  const clone = (name: "group" | "option" | "sub-option"): HTMLElement => {
    const element = parts[name].content.firstElementChild?.cloneNode(true);
    if (!(element instanceof HTMLElement)) {
      throw new TypeError(`search: the ${name} template has no element`);
    }
    return element;
  };
  const slot = (element: HTMLElement, name: string) =>
    element.querySelector<HTMLElement>(`[data-slot="${name}"]`);

  const renderHits = (hits: Hit[], total: number) => {
    const next: HTMLElement[] = [];
    const groups = new Map<string, HTMLElement>();
    const option = (name: "option" | "sub-option", url: string) => {
      const element = clone(name);
      element.id = `search-option-${String(next.length)}`;
      element.dataset["href"] = url;
      next.push(element);
      return element;
    };
    for (const hit of hits) {
      let group = groups.get(hit.section);
      if (group === undefined) {
        group = clone("group");
        const label = slot(group, "label");
        if (label !== null) {
          label.id = `search-group-${String(groups.size)}`;
          label.textContent = hit.section;
          group.setAttribute("aria-labelledby", label.id);
        }
        groups.set(hit.section, group);
      }
      const main = option("option", hit.url);
      const title = slot(main, "title");
      const where = slot(main, "where");
      const excerpt = slot(main, "excerpt");
      if (title !== null) title.textContent = hit.title;
      if (where !== null) {
        where.textContent = hit.where;
        where.hidden = hit.where === "";
      }
      excerpt?.replaceChildren(...excerptNodes(hit.excerpt, root));
      group.append(main);
      for (const more of hit.more) {
        const sub = option("sub-option", more.url);
        const subTitle = slot(sub, "title");
        if (subTitle !== null) subTitle.textContent = more.title;
        group.append(sub);
      }
    }
    listbox.replaceChildren(...groups.values());
    show("list");
    setOptions(next);
    const message =
      hits.length < total
        ? `${String(hits.length)} of ${String(total)} results. Add a word to narrow them.`
        : plural(total, "result");
    parts.count.textContent = message;
    announce(message);
  };

  const renderNone = (term: string) => {
    parts.query.textContent = term;
    show("none");
    setOptions([]);
    parts.count.textContent = "";
    announce(`No results for ${term}`);
  };

  const search = async (term: string) => {
    cancel();
    const token = run;
    query = term;
    if (!ready) {
      loadingTimer = setTimeout(() => {
        show("loading");
        setOptions([]);
        announce("Loading search");
      }, LOADING_DELAY_MS);
    }
    try {
      const pagefind = await load();
      const { results } = await pagefind.search(term);
      const fetched = await Promise.all(
        results.slice(0, MAX_OPTIONS).map((result) => result.data()),
      );
      if (token !== run) return;
      clearTimeout(loadingTimer);
      const pages = fetched.filter((page) => isRelevant(page, term));
      // Only the fetched pages are judged; the rest of the total stands.
      const total = results.length - (fetched.length - pages.length);
      if (pages.length === 0) renderNone(term);
      else renderHits(hitsOf(pages), total);
    } catch {
      if (token !== run) return;
      clearTimeout(loadingTimer);
      show("error");
      setOptions([]);
      parts.count.textContent = "";
      announce("Search couldn't load");
    }
  };

  const open = (from: HTMLElement | null) => {
    if (dialog.open) return;
    opener = from;
    returnFocus = null;
    dialog.showModal();
    input.focus();
    input.select();
  };
  const activate = (option: HTMLElement | undefined) => {
    const href = option?.dataset["href"];
    if (href === undefined) return;
    const url = new URL(href, root.baseURI);
    const here = window.location;
    const target =
      url.origin === here.origin &&
      url.pathname === here.pathname &&
      url.hash !== ""
        ? root.getElementById(decodeURIComponent(url.hash.slice(1)))
        : null;
    if (target === null) {
      navigate(href);
      return;
    }
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    returnFocus = target;
    dialog.close();
    here.hash = url.hash;
  };

  for (const trigger of triggers) {
    trigger.hidden = false;
    const shortcut = trigger.querySelector("[data-search-shortcut]");
    if (shortcut !== null) shortcut.textContent = isApple ? "⌘K" : "Ctrl K";
    trigger.addEventListener(
      "click",
      () => {
        open(trigger);
      },
      on,
    );
    trigger.addEventListener("mouseenter", preload, on);
    trigger.addEventListener("focus", preload, on);
  }

  root.addEventListener(
    "keydown",
    (event) => {
      const isK =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "k";
      if (isK) {
        event.preventDefault();
        if (dialog.open) dialog.close();
        else open(focused(root));
        return;
      }
      const isSlash =
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !dialog.open &&
        !isTextEntry(event.target);
      if (isSlash) {
        event.preventDefault();
        open(focused(root));
      }
    },
    on,
  );

  dialog.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        dialog.close();
      } else if (event.key === "Tab") {
        const focusable = [
          ...dialog.querySelectorAll<HTMLElement>("input, button, a[href]"),
        ].filter((element) => element.closest("[hidden]") === null);
        const first = focusable[0];
        const last = focusable.at(-1);
        const edge = event.shiftKey ? first : last;
        if (edge !== undefined && root.activeElement === edge) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    },
    on,
  );
  dialog.addEventListener(
    "click",
    (event) => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      const inside =
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom;
      if (!inside) dialog.close();
    },
    on,
  );
  dialog.addEventListener(
    "close",
    () => {
      const target = returnFocus ?? opener ?? triggers[0];
      returnFocus = null;
      target?.focus();
    },
    on,
  );
  parts.close.addEventListener(
    "click",
    () => {
      dialog.close();
    },
    on,
  );
  parts.retry.addEventListener(
    "click",
    () => {
      input.focus();
      if (query !== "") void search(query);
    },
    on,
  );

  input.addEventListener(
    "input",
    () => {
      clearTimeout(debounce);
      const term = input.value.trim();
      if (term === "") {
        showStart();
        return;
      }
      debounce = setTimeout(() => {
        void search(term);
      }, DEBOUNCE_MS);
    },
    on,
  );
  input.addEventListener(
    "keydown",
    (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step !== undefined) {
        event.preventDefault();
        if (options.length > 0) {
          setActive((active + step + options.length) % options.length, true);
        }
      } else if (event.key === "Enter" && options.length > 0) {
        event.preventDefault();
        activate(options[active]);
      }
    },
    on,
  );
  listbox.addEventListener(
    "mousemove",
    (event) => {
      const index = options.findIndex(
        (option) =>
          event.target instanceof Node && option.contains(event.target),
      );
      if (index !== -1 && index !== active) setActive(index, false);
    },
    on,
  );
  listbox.addEventListener(
    "click",
    (event) => {
      activate(
        options.find(
          (option) =>
            event.target instanceof Node && option.contains(event.target),
        ),
      );
    },
    on,
  );

  showStart();
  return () => {
    cancel();
    controller.abort();
  };
}

/** The element that has focus, if it isn't the page itself. */
function focused(root: Document): HTMLElement | null {
  const element = root.activeElement;
  return element instanceof HTMLElement && element !== root.body
    ? element
    : null;
}
