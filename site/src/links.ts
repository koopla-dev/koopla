/**
 * Where every link on the site goes (spec §3.3). Docs, Spec and Changelog
 * point at their source on GitHub until BORG-416 builds their pages
 * (ADR-0027 §3); it swaps them here.
 */
const repo = "https://github.com/koopla-dev/koopla";

export const links = {
  home: "/",
  github: repo,
  docs: `${repo}/blob/main/examples/README.md`,
  quickstart: `${repo}/blob/main/examples/README.md#quickstart`,
  spec: `${repo}/blob/main/spec/README.md`,
  changelog: `${repo}/releases`,
} as const;

/** The header's and the footer's navigation, in order. */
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
