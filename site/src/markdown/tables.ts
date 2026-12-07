// Tables (spec §1.3, §4.3): the Spec board's field table, in a box that
// scrolls sideways and is a focusable region named after its section.
import type { Element, ElementContent, Root } from "hast";
import { h } from "hastscript";
import { toString } from "hast-util-to-string";
import { sectionNumber } from "./headings.ts";

const isElement = (
  node: ElementContent | Root["children"][number],
): node is Element => node.type === "element";

const children = (node: Element, tag: string): Element[] =>
  node.children.filter(isElement).filter((c) => c.tagName === tag);

/** The rows of a table section: thead or tbody. */
export const tableRows = (
  table: Element,
  section: "thead" | "tbody",
): Element[] => children(table, section).flatMap((s) => children(s, "tr"));

/** A row's cells, header or data. */
export const rowCells = (row: Element): Element[] =>
  row.children
    .filter(isElement)
    .filter((c) => c.tagName === "td" || c.tagName === "th");

/** The header cells' text: ["Field", "Type", …]. */
export const tableHeader = (table: Element): string[] =>
  tableRows(table, "thead")
    .flatMap(rowCells)
    .map((cell) => toString(cell).trim());

const onlyCode = (cell: Element): boolean => {
  const content = cell.children.filter(
    (c) => !(c.type === "text" && c.value.trim() === ""),
  );
  return (
    content.length === 1 &&
    content[0]?.type === "element" &&
    content[0].tagName === "code"
  );
};

function cellClass(cell: Element, column: string | undefined): string {
  const base = "border-t border-border-divider px-16 py-11 align-baseline";
  const text = toString(cell).trim();
  if (column === "Type") return `${base} font-mono text-12-5 text-status-info`;
  if (column === "Required" && (text === "yes" || text === "no")) {
    return `${base} text-12-5 ${text === "yes" ? "text-text-primary" : "text-text-subtle"}`;
  }
  if (onlyCode(cell)) return `${base} font-mono text-13 text-text-primary`;
  return `${base} text-14 leading-150 text-text-muted wrap-anywhere`;
}

/** The generic table, boxed and named. */
function fieldTable(table: Element, name: string): Element {
  const header = tableHeader(table);
  for (const cell of tableRows(table, "thead").flatMap(rowCells)) {
    cell.properties = {
      class:
        "bg-bg-surface px-16 py-10 text-left font-mono text-11 font-regular tracking-50 uppercase text-text-subtle",
    };
  }
  for (const row of tableRows(table, "tbody")) {
    rowCells(row).forEach((cell, i) => {
      cell.properties = { class: cellClass(cell, header[i]) };
    });
  }
  table.properties = { class: "w-full min-w-table border-collapse" };
  return h(
    "div",
    {
      class: "mt-18 overflow-x-auto rounded-12 border border-border-default",
      tabIndex: 0,
      role: "region",
      ariaLabel: name,
    },
    table,
  );
}

/** Draws a table its own way, or returns undefined for the generic one. */
export type SpecialTable = (table: Element) => Element[] | undefined;

/**
 * Boxes every table, naming each region after the heading above it:
 * "Document structure, table". A second table under one heading is
 * "…, table 2", so no two regions share a name.
 */
export function renderTables(tree: Root, special?: SpecialTable): void {
  let section = "";
  const seen = new Map<string, number>();
  const walk = (parent: Root | Element): void => {
    const nodes = parent.children as ElementContent[];
    parent.children = nodes.flatMap((child): ElementContent[] => {
      if (!isElement(child)) return [child];
      if (/^h[1-6]$/u.test(child.tagName)) {
        section = toString(child).replace(sectionNumber, "").trim();
        return [child];
      }
      if (child.tagName !== "table") {
        walk(child);
        return [child];
      }
      const drawn = special?.(child);
      if (drawn !== undefined) return drawn;
      const base = section === "" ? "Table" : `${section}, table`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return [
        fieldTable(child, count === 1 ? base : `${base} ${String(count)}`),
      ];
    });
  };
  walk(tree);
}
