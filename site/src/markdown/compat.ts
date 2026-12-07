// README §6's "Change | Kind" table (spec §4.5): the board's badge rows, with
// filter chips that scripts/filter.ts enables (its markup contract: one
// [data-filter] around the chips, the live region and the rows). Without JS
// the chips stay hidden and every row shows. A Kind outside the two fails the
// build.
import type { Element } from "hast";
import { h } from "hastscript";
import { toString } from "hast-util-to-string";
import { rowCells, tableHeader, tableRows } from "./tables.ts";

const kinds = {
  "breaking · major": {
    value: "breaking",
    badge: "bg-status-danger/22 text-status-danger",
  },
  "safe · minor": {
    value: "safe",
    badge: "bg-accent-default/1F text-accent-fg",
  },
} as const;

/** A Kind cell holds a value outside the two kinds. */
export class CompatKindError extends Error {
  override readonly name = "CompatKindError";
  readonly line: number | undefined;
  constructor(kind: string, line: number | undefined) {
    super(
      `the compatibility table's Kind "${kind}" is not ${Object.keys(kinds).join(" or ")}: a new kind needs a decision in design/specs/site-docs.md §4.5 first`,
    );
    this.line = line;
  }
}

const isCompatTable = (table: Element): boolean => {
  const header = tableHeader(table);
  return header.length === 2 && header[0] === "Change" && header[1] === "Kind";
};

const chip = (value: string, label: string, pressed: string): Element =>
  h(
    "button",
    {
      type: "button",
      ariaPressed: value === "all" ? "true" : "false",
      dataFilterValue: value,
      class: `rounded-pill border border-border-tag px-12 py-5 text-12-5 text-text-muted aria-pressed:border-transparent aria-pressed:text-text-on-accent ${pressed}`,
    },
    label,
  );

/** The chips, their live region and the table; undefined for other tables. */
export function compatTable(table: Element): Element[] | undefined {
  if (!isCompatTable(table)) return undefined;
  const rows = tableRows(table, "tbody").map((row) => {
    const [change, kind] = rowCells(row);
    const text = kind === undefined ? "" : toString(kind).trim();
    if (!Object.hasOwn(kinds, text)) {
      throw new CompatKindError(text, row.position?.start.line);
    }
    const style = kinds[text as keyof typeof kinds];
    return h(
      "tr",
      {
        dataFilterItem: style.value,
        class: "border-t border-border-divider first:border-t-0",
      },
      [
        h(
          "td",
          { class: "px-16 py-12 text-14-5 text-text-secondary" },
          change?.children ?? [],
        ),
        h(
          "td",
          { class: "px-16 py-12 text-right" },
          h(
            "span",
            {
              class: `rounded-6 px-9 py-3 font-mono text-12 whitespace-nowrap ${style.badge}`,
            },
            text,
          ),
        ),
      ],
    );
  });
  return [
    h("div", { dataFilter: "" }, [
      h(
        "div",
        {
          role: "group",
          ariaLabel: "Show changes",
          dataFilterGroup: "",
          dataFilterKind: "changes",
          hidden: true,
          class: "mt-18 flex flex-wrap gap-6",
        },
        [
          chip("all", "All changes", "aria-pressed:bg-text-primary"),
          chip("breaking", "Breaking", "aria-pressed:bg-status-danger-fill"),
          chip("safe", "Safe", "aria-pressed:bg-accent-default"),
        ],
      ),
      h("p", { class: "sr-only", ariaLive: "polite", dataFilterStatus: "" }),
      h(
        "div",
        {
          class:
            "mt-12 overflow-hidden rounded-12 border border-border-default",
        },
        h("table", { class: "w-full border-collapse" }, [
          h(
            "thead",
            { class: "sr-only" },
            h("tr", [h("th", "Change"), h("th", "Kind")]),
          ),
          h("tbody", rows),
        ]),
      ),
    ]),
  ];
}
