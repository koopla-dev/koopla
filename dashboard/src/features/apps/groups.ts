import { KIND_GROUP } from "./format.js";
import { compareHealth, isFailing } from "./health.js";
import type { AppView } from "./view.js";

/** What the clusters and the group filter group by (spec §2b, ADR-0012 §4). */
export type GroupBy = "group" | "kind";

export interface AppGroup {
  /** What ?group= holds: the group as written, or the kind's group name. */
  key: string;
  name: string;
  /** Its apps, problems first. */
  apps: AppView[];
  callsPerMinute: number;
  online: number;
  /** Contract or calls failing. */
  failing: number;
  offline: number;
}

export interface Grouping {
  by: GroupBy;
  /** A–Z, with "No group" last. */
  groups: AppGroup[];
}

export const NO_GROUP = "No group";

/**
 * Groups apps by their manifest's group, or by kind when no app has one.
 * Apps without a group go in "No group".
 */
export function groupApps(views: readonly AppView[]): Grouping {
  const by: GroupBy = views.some((v) => v.app.group !== undefined)
    ? "group"
    : "kind";
  const map = new Map<string, AppView[]>();
  for (const v of views) {
    const key = groupKey(v, by);
    map.set(key, [...(map.get(key) ?? []), v]);
  }
  const groups = [...map].map(([key, apps]) => summarise(key, key, apps));
  groups.sort(
    (a, b) =>
      Number(a.key === NO_GROUP) - Number(b.key === NO_GROUP) ||
      a.name.localeCompare(b.name, "en"),
  );
  return { by, groups };
}

/** The key of the group an app is in. */
export function groupKey(v: AppView, by: GroupBy): string {
  return by === "group"
    ? (v.app.group ?? NO_GROUP)
    : KIND_GROUP[v.app.transport.kind];
}

function summarise(key: string, name: string, apps: AppView[]): AppGroup {
  return {
    key,
    name,
    apps,
    callsPerMinute: apps.reduce(
      (n, v) => n + (v.health.callsPerMinute ?? 0),
      0,
    ),
    online: apps.filter((v) => v.app.presence.status === "online").length,
    failing: apps.filter((v) => isFailing(v.health)).length,
    offline: apps.filter((v) => v.health.state === "offline").length,
  };
}

/** A cluster on the large Overview: a group, or the merged rest. */
export interface Cluster extends AppGroup {
  /** For "Other": the groups it holds, by app id. */
  groupOf?: ReadonlyMap<string, string>;
}

/** The canvas has 6 cluster positions (OverviewScale.dc.html's POS). */
export const MAX_CLUSTERS = 6;

/**
 * The key of the "Other" cluster. A group never starts with a space
 * (README §2), so it can't clash with one.
 */
export const OTHER = " other";

/**
 * At most 6 clusters: with more groups, the 5 largest keep their own and the
 * rest share "Other ({k} groups)" (spec §2b). Order stays A–Z, Other last.
 */
export function clusters(groups: readonly AppGroup[]): Cluster[] {
  if (groups.length <= MAX_CLUSTERS) return [...groups];
  const largest = new Set(
    [...groups]
      .sort(
        (a, b) =>
          b.apps.length - a.apps.length || a.name.localeCompare(b.name, "en"),
      )
      .slice(0, MAX_CLUSTERS - 1),
  );
  const rest = groups.filter((g) => !largest.has(g));
  const other: Cluster = {
    ...summarise(
      OTHER,
      `Other (${String(rest.length)} groups)`,
      rest.flatMap((g) => g.apps).sort(compareHealth),
    ),
    groupOf: new Map(rest.flatMap((g) => g.apps.map((v) => [v.id, g.name]))),
  };
  return [...groups.filter((g) => largest.has(g)), other];
}
