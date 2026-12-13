// The docs sidebar: groups and pages, in order (ADR-0028 §3, spec §2.2). A
// page entry is a file in content/docs/ by its id; CLI and Errors are the
// generated indexes, whose pages aren't listed one by one.

export type NavEntry =
  | { readonly page: string; readonly label?: string }
  | { readonly index: "cli" | "errors"; readonly label: string };

export interface NavGroup {
  /** Uppercase in the source, as the board writes it. */
  readonly title: string;
  readonly entries: readonly NavEntry[];
}

export const nav: readonly NavGroup[] = [
  {
    title: "GETTING STARTED",
    entries: [{ page: "index" }, { page: "quickstart" }, { page: "concepts" }],
  },
  {
    title: "GUIDES",
    entries: [
      { page: "web-apps" },
      { page: "desktop-apps" },
      { page: "mcp-servers" },
      { page: "koopla-dev" },
    ],
  },
  {
    title: "REFERENCE",
    entries: [
      { page: "manifest" },
      { page: "rules" },
      { page: "contracts" },
      { index: "cli", label: "CLI" },
      { index: "errors", label: "Errors" },
      { page: "hub-api" },
    ],
  },
  {
    title: "RUNNING KOOPLA",
    entries: [
      { page: "local-daemon" },
      { page: "team-hub-link" },
      { page: "self-hosting" },
      { page: "security" },
      { page: "upgrading" },
    ],
  },
];

/** A docs page's URL: "index" is /docs/. */
export const docsHref = (id: string): string =>
  id === "index" ? "/docs/" : `/docs/${id}/`;

export const indexHref = (index: "cli" | "errors"): string => `/docs/${index}/`;

/** The page ids the nav names, in order. */
export const navPages = (): string[] =>
  nav.flatMap((group) =>
    group.entries.flatMap((entry) => ("page" in entry ? [entry.page] : [])),
  );

/** The group a page or index sits in, for the breadcrumb. */
export function groupOf(entry: string): NavGroup | undefined {
  return nav.find((group) =>
    group.entries.some((e) =>
      "page" in e ? e.page === entry : e.index === entry,
    ),
  );
}

/** "GETTING STARTED" → "Getting started", the breadcrumb's words. */
export const groupLabel = (group: NavGroup): string =>
  group.title.charAt(0) + group.title.slice(1).toLowerCase();
