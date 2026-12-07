import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { appsQuery } from "../api/queries.js";
import { useHubStatus } from "../live/live.js";
import { Icon } from "../ui/Icon.js";
import type { ShellPage } from "./pages.js";

/** A count as the nav shows it: up to 999, then 999+ (spec §2). */
export function countText(n: number): string {
  return n > 999 ? "999+" : String(n);
}

/** A count as screen readers hear it: "5 apps", in full past 999. */
export function countWords(n: number): string {
  return `${String(n)} ${n === 1 ? "app" : "apps"}`;
}

/** The Contracts badge's words: "1 app pausing rules" (contracts spec §1). */
export function pausingWords(n: number): string {
  return `${countWords(n)} pausing rules`;
}

/**
 * The main nav (spec §2). The current item is the page whose first path
 * segment matches; Overview only on /. Counts show once their list loaded,
 * and nothing while loading, after an error or while signed out. The
 * Contracts badge counts the apps whose contract pauses rules, as Overview's
 * Needs attention does, in status.danger, and hides at 0 (ADR-0023 §4).
 */
export function Nav({ pages }: { pages: readonly ShellPage[] }) {
  const signedIn = useHubStatus().phase !== "signedOut";
  const apps = useQuery({ ...appsQuery, enabled: signedIn });
  const list = signedIn ? apps.data : undefined;
  // The apps whose contract pauses rules: features/apps/health.ts's test
  // for the health state contract (ADR-0023 §4); a test keeps them equal.
  const pausing = list?.filter(
    (a) => (a.contract?.paused.length ?? 0) > 0,
  ).length;
  const counts = {
    apps: list?.length,
    contracts: pausing === 0 ? undefined : pausing,
  };

  return (
    <nav
      aria-label="Main"
      className="-mx-4 flex min-h-0 flex-col gap-2 overflow-y-auto px-4"
    >
      {pages.map((page) => {
        const count = page.count && counts[page.count];
        return (
          <Link
            key={page.to}
            to={page.to}
            activeOptions={{ exact: page.to === "/", includeSearch: false }}
            className="focus-ring flex items-center gap-12 rounded-9 px-10 py-9 text-14 no-underline transition-colors duration-200"
            activeProps={{
              "aria-current": "page",
              className: "forced-current bg-bg-selected text-text-primary",
            }}
            inactiveProps={{
              className:
                "text-text-muted hover:bg-bg-hover hover:text-text-primary",
            }}
          >
            <Icon name={page.icon} size={18} />
            <span className="flex-1">{page.label}</span>
            {/* Screen readers hear "Apps, 5 apps", never "Apps5" (spec §2).
                Hidden text, not aria-label, so the name still contains the
                visible label (WCAG 2.5.3). */}
            {count !== undefined && (
              <>
                <span
                  aria-hidden
                  className={`font-mono text-12 ${page.count === "contracts" ? "text-status-danger" : "text-text-subtle"}`}
                >
                  {countText(count)}
                </span>
                <span className="sr-only">{`, ${page.count === "contracts" ? pausingWords(count) : countWords(count)}`}</span>
              </>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
