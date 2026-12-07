import type {
  App,
  AppTraffic,
  RuleSet,
  RuleState,
  Token,
  Traffic,
} from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  appsQuery,
  rulesQuery,
  ruleStatesQuery,
  tokensQuery,
  trafficQuery,
} from "../../api/queries.js";
import { useClock } from "../../ui/clock.js";
import { appHealth, compareHealth, type Health } from "./health.js";
import { joinRules, type RuleView } from "./rules.js";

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
  /** The rule set query: its status decides the rules' loading and error states. */
  ruleSet: ReturnType<typeof useQuery<RuleSet>>;
  /** The active rules with their traffic, by id; undefined until both lists arrive. */
  rules: RuleView[] | undefined;
  /**
   * Each active rule's pauses and pins, by id, for its status
   * (dashboard-rules.md §13); undefined while loading or after an error.
   */
  ruleStates: ReadonlyMap<string, RuleState> | undefined;
  now: number;
}

/**
 * The apps, traffic, tokens and rules queries, joined. Overview and Apps
 * read it.
 */
export function useAppsView(): AppsView {
  const apps = useQuery(appsQuery);
  const traffic = useQuery(trafficQuery);
  const tokens = useQuery(tokensQuery);
  const ruleSet = useQuery(rulesQuery);
  const states = useQuery(ruleStatesQuery);
  // Relative times stay true: re-read every 15 s.
  const now = useClock(15_000);
  const views = useMemo(
    () => apps.data && joinApps(apps.data, traffic.data, tokens.data, now),
    [apps.data, traffic.data, tokens.data, now],
  );
  const rules = useMemo(
    () =>
      views &&
      ruleSet.data &&
      joinRules(ruleSet.data.rules, traffic.data, views),
    [views, ruleSet.data, traffic.data],
  );
  const ruleStates = useMemo(
    () => states.data && new Map(states.data.rules.map((s) => [s.rule, s])),
    [states.data],
  );
  return {
    apps,
    views,
    traffic: traffic.data,
    ruleSet,
    rules,
    ruleStates,
    now,
  };
}
