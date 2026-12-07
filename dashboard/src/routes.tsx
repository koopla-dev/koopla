import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  type RouterHistory,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AppsPage } from "./pages/apps/AppsPage.js";
import { appsSearch } from "./pages/apps/search.js";
import { AuditPage } from "./pages/audit/AuditPage.js";
import { auditSearch } from "./pages/audit/search.js";
import { ContractsPage } from "./pages/contracts/ContractsPage.js";
import { contractsSearch } from "./pages/contracts/search.js";
import { EventsPage } from "./pages/events/EventsPage.js";
import { eventsSearch } from "./pages/events/search.js";
import { NotFoundPage } from "./pages/not-found/NotFoundPage.js";
import { OverviewPage } from "./pages/overview/OverviewPage.js";
import { overviewSearch } from "./pages/overview/search.js";
import { RulesPage } from "./pages/rules/RulesPage.js";
import { rulesSearch } from "./pages/rules/search.js";
import { PairingSection } from "./pages/settings/PairingSection.js";
import { SettingsPage } from "./pages/settings/SettingsPage.js";
import type { ShellPage } from "./shell/pages.js";
import { Shell } from "./shell/Shell.js";

/**
 * Every page, in nav order. It feeds the nav, the palette's Pages group and
 * the document title (ADR-0008 §6). The icons are Dashboard.dc.html's NAV.
 */
export const PAGES = [
  { to: "/", label: "Overview", icon: "overview" },
  { to: "/apps", label: "Apps", icon: "apps", count: "apps" },
  { to: "/rules", label: "Rules", icon: "rules" },
  { to: "/events", label: "Events", icon: "events" },
  {
    to: "/contracts",
    label: "Contracts",
    icon: "contracts",
    count: "contracts",
  },
  { to: "/audit", label: "Audit log", icon: "audit" },
  { to: "/settings", label: "Settings", icon: "settings" },
] as const satisfies readonly ShellPage[];

// The return type is written out: ShellPage's paths come from this router,
// so inferring it from PAGES would make the types circular.
function Root(): ReactNode {
  return (
    <Shell pages={PAGES}>
      <Outlet />
    </Shell>
  );
}

const rootRoute = createRootRoute({
  component: Root,
  notFoundComponent: NotFoundPage,
});

const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: OverviewPage,
  validateSearch: overviewSearch,
});

const appsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/apps",
  component: AppsPage,
  validateSearch: appsSearch,
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/apps/$id",
  component: AppsPage,
  validateSearch: appsSearch,
});

/**
 * Settings and its sections. /settings opens the first section, which is
 * the only one until General, Members and Notifications have an API
 * (BORG-438 spec §1).
 */
const rulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rules",
  component: RulesPage,
  validateSearch: rulesSearch,
});

const eventsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/events",
  component: EventsPage,
  validateSearch: eventsSearch,
});

/** Contracts: the first app in the list's order, or the one named (ADR-0023 §9). */
const contractsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/contracts",
  component: ContractsPage,
  validateSearch: contractsSearch,
});

const contractRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/contracts/$app",
  component: ContractsPage,
  validateSearch: contractsSearch,
});

/**
 * One rule: the Contracts page links each rule here (ADR-0023 §9). The
 * Rules page names its rule in the search (ADR-0026 §10), so this redirects.
 */
const ruleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rules/$id",
  beforeLoad: ({ params }): never => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirects by throwing its redirect object
    throw redirect({
      to: "/rules",
      search: { rule: params.id },
      replace: true,
    });
  },
});

const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/audit",
  component: AuditPage,
  validateSearch: auditSearch,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsPage,
});

const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/",
  beforeLoad: (): never => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirects by throwing its redirect object
    throw redirect({ to: "/settings/pairing", replace: true });
  },
});

const pairingRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/pairing",
  component: PairingSection,
});

const routeTree = rootRoute.addChildren([
  overviewRoute,
  appsRoute,
  appRoute,
  rulesRoute,
  ruleRoute,
  eventsRoute,
  contractsRoute,
  contractRoute,
  auditRoute,
  settingsRoute.addChildren([settingsIndexRoute, pairingRoute]),
]);

/** The router. Tests pass a memory history. */
export function newRouter(history?: RouterHistory) {
  return createRouter({ routeTree, ...(history && { history }) });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof newRouter>;
  }
}
