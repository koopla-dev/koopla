import type { RegisteredRouter } from "@tanstack/react-router";
import type { IconName } from "../ui/Icon.js";

/** A page in the nav and the palette. routes.tsx's PAGES table lists them. */
export interface ShellPage {
  /** A route path from routes.tsx, so a renamed route breaks the build. */
  to: keyof RegisteredRouter["routesByPath"];
  label: string;
  icon: IconName;
  /** The list whose length the nav shows beside the page, if any. */
  count?: "apps";
}

/** The page a path belongs to: the one whose first segment it starts with. */
export function pageFor(
  pages: readonly ShellPage[],
  pathname: string,
): ShellPage | undefined {
  const first = pathname.split("/")[1] ?? "";
  return pages.find((p) => p.to.split("/")[1] === first);
}
