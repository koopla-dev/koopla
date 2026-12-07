/**
 * The code tabs, as the WAI-ARIA tabs pattern with automatic activation
 * (spec §7.5; ADR-0027 §5). Without this script the tab list stays hidden
 * and every panel shows under its own heading. The markup:
 *
 *   [data-tabs]
 *     [role=tablist][hidden]
 *       [role=tab][aria-controls=<panel id>]  the first is selected
 *     [data-tabpanel]#<panel id>
 *       [data-tab-heading]                    visually hidden once enhanced
 *
 * Groups with the same non-empty data-tabs value, such as the docs' code
 * tabs labelled "TypeScript" and "YAML", switch together (docs spec §1.2).
 * The choice lasts for the page view.
 */

type Select = (index: number, focus: boolean) => void;

export function enhanceTabs(root: ParentNode = document): void {
  const groups = new Map<string, Select[]>();
  /** Selects index here and, without focus, in every group with this key. */
  const selectAll = (key: string, own: Select, index: number): void => {
    for (const other of key === "" ? [] : (groups.get(key) ?? [])) {
      if (other !== own) other(index, false);
    }
    own(index, true);
  };

  for (const container of root.querySelectorAll<HTMLElement>("[data-tabs]")) {
    const list = container.querySelector<HTMLElement>("[role=tablist]");
    const tabs = [...container.querySelectorAll<HTMLElement>("[role=tab]")];
    const panels = tabs.map((tab) =>
      container.querySelector<HTMLElement>(
        `#${tab.getAttribute("aria-controls") ?? ""}`,
      ),
    );
    if (!list || tabs.length === 0 || panels.some((p) => p === null)) continue;

    const key = container.dataset["tabs"] ?? "";
    const select: Select = (index, focus) => {
      tabs.forEach((tab, i) => {
        const selected = i === index;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
        const panel = panels[i];
        if (panel) panel.hidden = !selected;
      });
      if (focus) tabs[index]?.focus();
    };

    tabs.forEach((tab, i) => {
      const panel = panels[i];
      if (!panel) return;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", tab.id);
      panel
        .querySelector<HTMLElement>("[data-tab-heading]")
        ?.classList.add("sr-only");

      tab.addEventListener("click", () => {
        markRise(panels);
        selectAll(key, select, i);
      });
      tab.addEventListener("keydown", (event) => {
        const next = target(event.key, i, tabs.length);
        if (next === undefined) return;
        event.preventDefault();
        markRise(panels);
        selectAll(key, select, next);
      });
    });

    const initial = Math.max(
      0,
      tabs.findIndex((t) => t.getAttribute("aria-selected") === "true"),
    );
    select(initial, false);
    list.hidden = false;
    if (key !== "") groups.set(key, [...(groups.get(key) ?? []), select]);
  }
}

/** The tab a key moves to: Left and Right wrap, Home and End go to the ends. */
function target(key: string, index: number, count: number): number | undefined {
  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return undefined;
  }
}

/** Lines rise in when a tab is selected, never on load (spec §7.5). */
function markRise(panels: readonly (HTMLElement | null)[]): void {
  for (const panel of panels) panel?.setAttribute("data-rise", "");
}
