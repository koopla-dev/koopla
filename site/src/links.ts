/**
 * Where every link on the site goes (landing spec §3.3, docs spec §1.1), and
 * the links to the repository on GitHub, worked out at build time.
 */
export const REPO = "https://github.com/koopla-dev/koopla";

export const links = {
  home: "/",
  github: REPO,
  docs: "/docs/",
  /** The landing page's "Get started" and "Read the quickstart". */
  start: "/docs/",
  /** The docs header's "Get started". */
  quickstart: "/docs/quickstart/",
  spec: "/spec/",
  changelog: "/changelog/",
} as const;

/** The landing header's and the footer's navigation, in order. */
export const headerNav = [
  { label: "How it works", href: "/#how" },
  { label: "Docs", href: links.docs },
  { label: "Spec", href: links.spec },
  { label: "Changelog", href: links.changelog },
] as const;

export const footerNav = [
  { label: "Docs", href: links.docs },
  { label: "Spec", href: links.spec },
  { label: "GitHub", href: links.github },
  { label: "Changelog", href: links.changelog },
] as const;

/** A section of the docs header's navigation (docs spec §1.1). */
export type Section = "docs" | "spec" | "changelog";

/** The docs header's navigation, in order. */
export const docsNav: readonly {
  readonly label: string;
  readonly href: string;
  readonly section?: Section;
}[] = [
  { label: "Docs", href: links.docs, section: "docs" },
  { label: "Spec", href: links.spec, section: "spec" },
  { label: "Changelog", href: links.changelog, section: "changelog" },
  { label: "GitHub", href: links.github },
];

/** Opens a source file in GitHub's editor at main (docs spec §2.6). */
export const editUrl = (path: string): string => `${REPO}/edit/main/${path}`;

/** A repo file at a ref, for "View on GitHub" and rewritten links. */
export const blobUrl = (path: string, ref = "main"): string =>
  `${REPO}/blob/${ref}/${path}`;

/**
 * A new issue about a docs page: "Docs: <title>", and a body that names the
 * page (docs spec §2.6). Nothing is sent from the site.
 */
export function reportUrl(title: string, canonical: string): string {
  const query = new URLSearchParams({
    title: `Docs: ${title}`,
    body: `Page: ${canonical}\nWhat's wrong or unclear:\n`,
  });
  return `${REPO}/issues/new?${query.toString()}`;
}

export const pullUrl = (pr: number): string => `${REPO}/pull/${String(pr)}`;
