import { groupKey, type GroupBy } from "../../features/apps/groups.js";
import { isFailing } from "../../features/apps/health.js";
import type { AppView } from "../../features/apps/view.js";
import type { AppsSearch, AppsStatus } from "./search.js";

/** Whether an app passes a status button (spec §3). */
export function hasStatus(v: AppView, status: AppsStatus): boolean {
  switch (status) {
    case "online":
      return v.app.presence.status === "online";
    case "offline":
      return v.app.presence.status === "offline";
    case "failing":
      return isFailing(v.health);
    case "problems":
      return v.health.needsAttention;
  }
}

/**
 * The apps that pass Apps' filter: q matches the id or the group, in any
 * case and trimmed; group and status must match exactly (spec §3).
 */
export function filterApps(
  views: readonly AppView[],
  search: Pick<AppsSearch, "q" | "group" | "status">,
  by: GroupBy,
): AppView[] {
  const q = search.q?.trim().toLowerCase() ?? "";
  return views.filter(
    (v) =>
      (q === "" ||
        v.id.includes(q) ||
        (v.app.group?.toLowerCase().includes(q) ?? false)) &&
      (search.group === undefined || groupKey(v, by) === search.group) &&
      (search.status === undefined || hasStatus(v, search.status)),
  );
}
