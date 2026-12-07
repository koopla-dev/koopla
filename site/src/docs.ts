// What every docs page needs from the content: titles for the sidebar, and
// the page that renders a nav entry (ADR-0028 §3).
import { docsPages } from "./sources/load.ts";
import type { DocsPage } from "./sources/schema.ts";

/** Every docs page by id. */
export function docsById(): ReadonlyMap<string, DocsPage> {
  return new Map(docsPages().map((page) => [page.id, page]));
}

/** The sidebar's labels: each page's title. */
export function navLabels(): Record<string, string> {
  return Object.fromEntries(
    docsPages().map((page) => [page.id, page.front.title]),
  );
}

/** "Quickstart · Koopla docs" (spec §1.4). */
export const docsTitle = (...parts: string[]): string =>
  [...parts, "Koopla docs"].join(" · ");
