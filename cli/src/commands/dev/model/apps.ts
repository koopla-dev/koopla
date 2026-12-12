// The apps on the hub, as the view keeps them (spec cli-dev §5): in a fixed
// order, the app this session paired waiting until it connects (ADR-0033
// §4), and the changes between two reads: connected, offline, back and a
// new version.
import type { App, AppCheck, ManifestDetail } from "@koopla/spec/types";

export interface AppsState {
  readonly byId: ReadonlyMap<string, App>;
  /** The paired app first, then the rest in the order they joined. Never reordered. */
  readonly order: readonly string[];
  /** The app this session paired, and when, or null. */
  readonly paired: { readonly app: string; readonly at: number } | null;
  /** The paired app has connected since it was paired. */
  readonly connected: boolean;
  /** The first read arrived: changes are counted from it. */
  readonly loaded: boolean;
  /** When GET /api/v1/apps was last asked for, in ms. */
  readonly readAt: number;
  /** The details of each app: its manifest and contract check, by id. */
  readonly details: ReadonlyMap<string, AppDetail>;
}

export interface AppDetail {
  readonly manifest: ManifestDetail | null;
  readonly check: AppCheck | null;
}

export function initialApps(
  paired: { readonly app: string; readonly at: number } | null,
  now: number,
): AppsState {
  return {
    byId: new Map(),
    order: paired === null ? [] : [paired.app],
    paired,
    connected: false,
    loaded: false,
    readAt: now,
    details: new Map(),
  };
}

/** Whether the paired app hasn't connected since it was paired (ADR-0033 §4). */
export function isWaiting(apps: AppsState, id: string): boolean {
  return apps.paired?.app === id && !apps.connected;
}

/**
 * A websocket app stops waiting when it is online; an http app when it was
 * seen after the pairing, because pairing alone makes it look online.
 */
function connects(apps: AppsState): boolean {
  if (apps.paired === null) return false;
  const app = apps.byId.get(apps.paired.app);
  if (app === undefined) return false;
  if (app.transport.kind === "websocket")
    return app.presence.status === "online";
  return Date.parse(app.presence.lastSeenAt) > apps.paired.at;
}

export type AppState = "online" | "contract" | "offline" | "waiting";

/** An app's row state (§5.1). */
export function appState(apps: AppsState, app: App): AppState {
  if (isWaiting(apps, app.app)) return "waiting";
  if (app.presence.status === "offline") return "offline";
  return (app.contract?.paused.length ?? 0) > 0 ? "contract" : "online";
}

export type AppChange =
  | { readonly kind: "connected"; readonly app: App }
  | { readonly kind: "offline"; readonly app: App }
  | { readonly kind: "back"; readonly app: App }
  | {
      readonly kind: "published";
      readonly app: App;
      readonly previous: string;
    };

const online = (apps: AppsState, app: App | undefined): boolean =>
  app?.presence.status === "online" && !isWaiting(apps, app.app);

/** A new read of GET /api/v1/apps, and what changed since the last one. */
export function receiveApps(
  apps: AppsState,
  list: readonly App[],
): { readonly apps: AppsState; readonly changes: AppChange[] } {
  const known = new Set(apps.order);
  const joined = list
    .filter((a) => !known.has(a.app))
    .sort(
      (a, b) =>
        a.firstSeenAt.localeCompare(b.firstSeenAt) ||
        a.app.localeCompare(b.app),
    )
    .map((a) => a.app);
  const byId = new Map(list.map((a) => [a.app, a]));
  const next: AppsState = {
    ...apps,
    byId,
    order: [...apps.order, ...joined],
    loaded: true,
  };
  const settled: AppsState = {
    ...next,
    connected: apps.connected || connects(next),
  };
  if (!apps.loaded) return { apps: settled, changes: [] };
  const changes: AppChange[] = [];
  for (const id of settled.order) {
    const before = apps.byId.get(id);
    const after = byId.get(id);
    if (after === undefined) continue;
    const was = online(apps, before);
    const is = online(settled, after);
    const seen = before !== undefined && !isWaiting(apps, id);
    if (!seen && is) changes.push({ kind: "connected", app: after });
    else if (seen && was && !is) changes.push({ kind: "offline", app: after });
    else if (seen && !was && is) changes.push({ kind: "back", app: after });
    // A new version, or the same one published again with a new document.
    if (before !== undefined && before.current.digest !== after.current.digest)
      changes.push({
        kind: "published",
        app: after,
        previous: before.current.version,
      });
  }
  return { apps: settled, changes };
}

/** The rules an app's current version pauses (ADR-0022 §3). */
export function pausedBy(app: App): readonly string[] {
  return app.contract?.version === app.current.version
    ? app.contract.paused
    : [];
}
