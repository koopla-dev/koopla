import type { RegisteredRouter } from "@tanstack/react-router";
import type { IconName } from "../ui/Icon.js";

/**
 * A route path without the trailing slash of an index route's full path:
 * "/settings", not "/settings/".
 */
type LinkPath<P> = P extends "/" ? P : P extends `${string}/` ? never : P;

/** A page in the nav and the palette. routes.tsx's PAGES table lists them. */
export interface ShellPage {
  /** A route path from routes.tsx, so a renamed route breaks the build. */
  to: LinkPath<keyof RegisteredRouter["routesByPath"]>;
  label: string;
  icon: IconName;
  /**
   * The number the nav shows beside the page, if any: every app, or the
   * apps whose contract pauses rules (ADR-0023 §4).
   */
  count?: "apps" | "contracts";
}

/** The page a path belongs to: the one whose first segment it starts with. */
export function pageFor(
  pages: readonly ShellPage[],
  pathname: string,
): ShellPage | undefined {
  const first = pathname.split("/")[1] ?? "";
  return pages.find((p) => p.to.split("/")[1] === first);
}
