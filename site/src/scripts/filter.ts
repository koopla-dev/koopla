// Filter chips: aria-pressed buttons that show only one kind of item (ADR-0028
// §8). Two pages use it: the spec's compatibility table (spec §4.5) and the
// changelog's areas (spec §6.4). Without JS the chips stay hidden and every
// item shows.
//
// The markup contract, inside one element with `data-filter`:
//
// - `[data-filter-group]`: the `role="group"` of chips, `hidden` in the HTML.
//   `data-filter-kind` picks the wording: "changes" (the spec page) or "areas"
//   (the changelog).
// - `button[data-filter-value]` in the group, with `aria-pressed`. The value
//   `all` shows everything; any other value shows the items with that value.
// - `[data-filter-status]`: a polite live region for the outcome.
// - `[data-filter-item="<value>"]`: the items.
// - `[data-filter-container]`, optional: hidden while none of its items show
//   (a changelog group, or the breaking box).
// - `[data-filter-scope]`, optional: one release. Its `[data-filter-empty]`
//   (`hidden` in the HTML) says "No CLI changes in this release." while none of
//   its items show. The area's name is the pressed chip's text.

type Kind = "changes" | "areas";

const ALL = "all";

/** Enhances every `[data-filter]` under `root`. */
export function enhanceFilters(root: ParentNode): void {
  for (const filter of root.querySelectorAll<HTMLElement>("[data-filter]")) {
    enhanceFilter(filter);
  }
}

function enhanceFilter(filter: HTMLElement): void {
  const group = filter.querySelector<HTMLElement>("[data-filter-group]");
  if (group === null) return;
  const buttons = [
    ...group.querySelectorAll<HTMLButtonElement>("button[data-filter-value]"),
  ];
  const status = filter.querySelector<HTMLElement>("[data-filter-status]");
  const kind: Kind =
    group.dataset["filterKind"] === "areas" ? "areas" : "changes";
  const items = [...filter.querySelectorAll<HTMLElement>("[data-filter-item]")];
  const containers = [
    ...filter.querySelectorAll<HTMLElement>("[data-filter-container]"),
  ];
  const scopes = [
    ...filter.querySelectorAll<HTMLElement>("[data-filter-scope]"),
  ];

  const apply = (pressed: HTMLButtonElement): string => {
    const value = pressed.dataset["filterValue"] ?? ALL;
    const label = pressed.textContent.trim();
    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(button === pressed));
    }
    for (const item of items) {
      item.hidden = value !== ALL && item.dataset["filterItem"] !== value;
    }
    for (const container of containers) {
      container.hidden = !hasShown(container);
    }
    let releases = 0;
    for (const scope of scopes) {
      const shown = hasShown(scope);
      if (shown) releases += 1;
      const empty = scope.querySelector<HTMLElement>("[data-filter-empty]");
      if (empty === null) continue;
      empty.hidden = shown || value === ALL;
      empty.textContent = empty.hidden
        ? ""
        : `No ${label} changes in this release.`;
    }
    const count = items.filter((item) => !item.hidden).length;
    if (kind === "areas") {
      return value === ALL
        ? "Showing all changes"
        : `Showing ${label} changes: ${String(count)} in ${plural(releases, "release")}`;
    }
    return value === ALL
      ? `Showing all ${plural(count, "change")}`
      : `Showing ${String(count)} ${value} ${count === 1 ? "change" : "changes"}`;
  };

  const initial = buttons.find(
    (button) => button.getAttribute("aria-pressed") === "true",
  );
  if (initial !== undefined) apply(initial);
  group.hidden = false;

  group.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>(
      "button[data-filter-value]",
    );
    if (button === null || !buttons.includes(button)) return;
    const message = apply(button);
    if (status !== null) status.textContent = message;
  });
}

/** Whether any item inside `element` is shown. */
function hasShown(element: HTMLElement): boolean {
  return [...element.querySelectorAll<HTMLElement>("[data-filter-item]")].some(
    (item) => !item.hidden,
  );
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}
