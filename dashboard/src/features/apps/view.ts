import type { App, AppTraffic, Token, Traffic } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { appsQuery, tokensQuery, trafficQuery } from "../../api/queries.js";
import { useClock } from "../../ui/clock.js";
import { appHealth, compareHealth, type Health } from "./health.js";

/** One app joined with its traffic, its tokens' scopes and its health. */
export interface AppView {
  id: string;
  app: App;
  /** Undefined while traffic loads, or if it can't be read. */
  traffic: AppTraffic | undefined;
  /** The sorted union of its active tokens' scopes; undefined while they load. */
  scopes: readonly string[] | undefined;
  health: Health;
}

/**
 * Joins the three lists the pages read (ADR-0012 §8), sorted problems first,
 * then busiest (spec §1).
 */
export function joinApps(
  apps: readonly App[],
  traffic: Traffic | undefined,
  tokens: readonly Token[] | undefined,
  now: number,
): AppView[] {
  const byApp = new Map(traffic?.apps.map((t) => [t.app, t]));
  const scopes = tokens && scopeUnion(tokens);
  return apps
    .map((app): AppView => {
      const t = byApp.get(app.app);
      return {
        id: app.app,
        app,
        traffic: t,
        scopes: scopes && (scopes.get(app.app) ?? []),
        health: appHealth(app, t, now),
      };
    })
    .sort(compareHealth);
}

/** Each app's scopes: the sorted union of its active tokens' scopes. */
export function scopeUnion(
  tokens: readonly Token[],
): Map<string, readonly string[]> {
  const sets = new Map<string, Set<string>>();
  for (const t of tokens) {
    const set = sets.get(t.app) ?? new Set();
    for (const s of t.scopes) set.add(s);
    sets.set(t.app, set);
  }
  return new Map([...sets].map(([app, set]) => [app, [...set].sort()]));
}

export interface AppsView {
  /** The registry query: its status decides loading and error states. */
  apps: ReturnType<typeof useQuery<App[]>>;
  /** Every app, problems first; undefined until the app list arrives. */
  views: AppView[] | undefined;
  /** The traffic body, for the hub's totals. */
  traffic: Traffic | undefined;
  now: number;
}

/** The apps, traffic and tokens queries, joined. Overview and Apps read it. */
export function useAppsView(): AppsView {
  const apps = useQuery(appsQuery);
  const traffic = useQuery(trafficQuery);
  const tokens = useQuery(tokensQuery);
  // Relative times stay true: re-read every 15 s.
  const now = useClock(15_000);
  const views = useMemo(
    () => apps.data && joinApps(apps.data, traffic.data, tokens.data, now),
    [apps.data, traffic.data, tokens.data, now],
  );
  return { apps, views, traffic: traffic.data, now };
}
