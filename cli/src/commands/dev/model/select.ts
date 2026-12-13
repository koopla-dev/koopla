// What the screen and the keys read from the state (spec cli-dev §3–§10).
// Pure; the costly reads remember their last answer for the same inputs,
// so a frame at 10 a second doesn't redo them.
import type {
  ActiveRule,
  App,
  DeliverySummary,
  EventSummary,
} from "@koopla/spec/types";
import { statusTerms, type ReplayScope } from "../copy.js";
import { appState, isWaiting, type AppDetail, type AppState } from "./apps.js";
import { deliveryOf, type Row, type RowStore } from "./rows.js";
import {
  notLoaded,
  pausedCount,
  placeOf,
  ruleItems,
  type RuleItem,
  type RulePlace,
  type RulesState,
} from "./rules.js";
import type { Opened, RightView, State, TestView } from "./state.js";
import { deliveryStatus, eventStatus, type RowStatus } from "./status.js";
import { spark, total, type LastFive } from "./windows.js";

/** Apps that are offline now, by id. */
function offlineOf(byId: ReadonlyMap<string, App>): ReadonlySet<string> {
  return new Set(
    [...byId.values()]
      .filter((a) => a.presence.status === "offline")
      .map((a) => a.app),
  );
}

/** A Live events row with what it shows. */
export interface ShownRow {
  readonly row: Row;
  readonly event: EventSummary;
  readonly delivery: DeliverySummary | null;
  readonly status: RowStatus;
}

function shown(
  store: RowStore,
  offline: ReadonlySet<string>,
  row: Row,
): ShownRow | null {
  const event = store.events.get(row.event)?.summary;
  if (event === undefined) return null;
  const delivery = deliveryOf(store, row);
  return {
    row,
    event,
    delivery,
    status:
      delivery === null
        ? eventStatus(event)
        : deliveryStatus(delivery, offline.has(delivery.app)),
  };
}

/** Whether a row matches the filter (spec §6.5), case-insensitive. */
export function matches(row: ShownRow, filter: string): boolean {
  const { event, delivery } = row;
  const text = [
    `${event.app}.${event.event}`,
    delivery === null ? "" : `${delivery.app}.${delivery.action}`,
    event.id,
    statusTerms(row.status),
  ]
    .join(" ")
    .toLowerCase();
  return text.includes(filter.toLowerCase());
}

/** Live events as the pane shows them. */
export interface LiveRows {
  /** Newest first: the rows shown, filtered, without those after a hold or pause. */
  readonly rows: readonly ShownRow[];
  /** Rows that arrived since the hold or pause, matching the filter (spec §6.3). */
  readonly fresh: number;
}

let liveMemo:
  | {
      readonly store: RowStore;
      readonly byId: ReadonlyMap<string, App>;
      readonly frozenAt: number | null;
      readonly filter: string;
      readonly result: LiveRows;
    }
  | undefined;

export function liveRows(state: State): LiveRows {
  const store = state.rows;
  const byId = state.apps.byId;
  const { frozenAt } = state.ui;
  const filter = state.ui.filter?.text ?? "";
  if (
    liveMemo?.store === store &&
    liveMemo.byId === byId &&
    liveMemo.frozenAt === frozenAt &&
    liveMemo.filter === filter
  )
    return liveMemo.result;
  const offline = offlineOf(byId);
  const rows: ShownRow[] = [];
  let fresh = 0;
  for (let i = store.rows.length - 1; i >= 0; i--) {
    const row = store.rows[i];
    if (row === undefined) continue;
    const s = shown(store, offline, row);
    if (s === null || (filter !== "" && !matches(s, filter))) continue;
    if (frozenAt !== null && row.seq > frozenAt) fresh += 1;
    else rows.push(s);
  }
  const result = { rows, fresh };
  liveMemo = { store, byId, frozenAt, filter, result };
  return result;
}

/** The selected Live events row: the newest while live, else the one held. */
export function selectedRow(state: State): ShownRow | undefined {
  const { rows } = liveRows(state);
  if (!state.ui.holding || state.ui.row === null) return rows[0];
  return rows.find((r) => r.row.key === state.ui.row) ?? rows[0];
}

/** "live", or why the pane stopped (spec §6.3, §6.4). */
export function eventsMode(state: State): "live" | "holding" | "paused" {
  return state.ui.paused ? "paused" : state.ui.holding ? "holding" : "live";
}

// ------------------------------------------------------------------- apps

export interface AppRow {
  readonly app: App;
  readonly state: AppState;
  /** Calls and events involving it in the last 60 s. */
  readonly perMinute: number;
  /** 7 buckets of 10 s, oldest first. */
  readonly spark: readonly number[];
}

/** The Apps pane, in its order (spec §5.1). */
export function appRows(state: State): readonly AppRow[] {
  return state.apps.order.flatMap((id) => {
    const app = state.apps.byId.get(id);
    if (app === undefined) return [];
    const series = state.windows.apps.get(id);
    return [
      {
        app,
        state: appState(state.apps, app),
        perMinute: total(series, state.now, 60, ["events", "calls"]),
        spark: spark(series, state.now, 7, 10, ["events", "calls"]),
      },
    ];
  });
}

/** The selected app: the one chosen, or the first. */
export function selectedApp(state: State): App | undefined {
  const { byId, order } = state.apps;
  const chosen = state.ui.app === null ? undefined : byId.get(state.ui.app);
  return chosen ?? order.map((id) => byId.get(id)).find((a) => a !== undefined);
}

/** Pending deliveries to an app, among the rows held (ADR-0036 §5). */
export function heldCalls(store: RowStore, app: string): number {
  let held = 0;
  for (const tracked of store.events.values())
    if (tracked.rows > 0)
      for (const d of tracked.summary.deliveries)
        if (d.app === app && d.state === "pending") held += 1;
  return held;
}

/** Failed deliveries among the rows held that a replay of scope takes. */
export function failedCalls(store: RowStore, scope: ReplayScope): number {
  let failed = 0;
  for (const tracked of store.events.values()) {
    const e = tracked.summary;
    if (scope.kind === "event" && e.id !== scope.id) continue;
    for (const d of e.deliveries)
      if (
        d.state === "failed" &&
        (scope.kind !== "app" || e.app === scope.app || d.app === scope.app) &&
        (scope.kind !== "rule" || d.rule === scope.rule)
      )
        failed += 1;
  }
  return failed;
}

export interface AppDetails {
  readonly app: App;
  readonly waiting: boolean;
  /** How long it has been offline, or null while online. */
  readonly offlineMs: number | null;
  readonly held: number;
  readonly detail: AppDetail | undefined;
  readonly lastFive: LastFive | undefined;
}

/** The right pane's app details (spec §5.2). */
export function appDetails(state: State): AppDetails | undefined {
  const app = selectedApp(state);
  if (app === undefined) return undefined;
  return {
    app,
    waiting: isWaiting(state.apps, app.app),
    offlineMs:
      app.presence.status === "offline"
        ? Math.max(0, state.now - Date.parse(app.presence.lastSeenAt))
        : null,
    held: heldCalls(state.rows, app.app),
    detail: state.apps.details.get(app.app),
    lastFive: state.lastFive.get(`app:${app.app}`),
  };
}

// ------------------------------------------------------------------ rules

export type RuleRowState = "active" | "retrying" | "manual" | "contract";

let retryingMemo:
  { readonly store: RowStore; readonly rules: ReadonlySet<string> } | undefined;

/** Rules with a call retrying now, among the rows held. */
function retryingRules(store: RowStore): ReadonlySet<string> {
  if (retryingMemo?.store === store) return retryingMemo.rules;
  const rules = new Set<string>();
  for (const tracked of store.events.values())
    for (const d of tracked.summary.deliveries)
      if (deliveryStatus(d, false).kind === "retrying") rules.add(d.rule);
  retryingMemo = { store, rules };
  return rules;
}

/** A rule's state in the list (spec §8.1). */
export function ruleState(state: State, rule: string): RuleRowState {
  const s = state.rules.states.get(rule);
  if (s?.state === "paused")
    return s.pauses.some((p) => p.cause === "contract") ? "contract" : "manual";
  return retryingRules(state.rows).has(rule) ? "retrying" : "active";
}

export type RuleLine =
  | (RuleItem & { readonly kind: "file" })
  | (RuleItem & {
      readonly kind: "rule";
      readonly state: RuleRowState;
      readonly perMinute: number;
    });

/** The rules list (spec §8.1). */
export function ruleLines(state: State): readonly RuleLine[] {
  return ruleItems(state.rules).map((item) =>
    item.kind === "file"
      ? item
      : {
          ...item,
          state: ruleState(state, item.rule.rule),
          perMinute: total(
            state.windows.rules.get(item.rule.rule),
            state.now,
            60,
            ["calls"],
          ),
        },
  );
}

/** The selected item of the rules list: the one chosen, or the first. */
export function selectedRuleItem(state: State): RuleItem | undefined {
  const items = ruleItems(state.rules);
  return items.find((i) => i.key === state.ui.rule) ?? items[0];
}

export interface RuleDetails {
  readonly rule: ActiveRule;
  readonly place: RulePlace | null;
  readonly state: RuleRowState;
  /** The app version whose breaking change paused it, for "budget v3.1.0 breaks it". */
  readonly breaker: { readonly app: string; readonly version: string } | null;
  readonly pinned: string | null;
  /** The active rule set's revision. */
  readonly revision: number;
  readonly lastFive: LastFive | undefined;
  /** Its test, when one was run on it. */
  readonly test: TestView | null;
}

/** One rule, as the right pane shows it (spec §8.2, §8.3). */
export function ruleDetails(state: State, id: string): RuleDetails | undefined {
  const set = state.rules.set;
  const rule = set?.rules.find((r) => r.rule === id);
  if (set === null || rule === undefined) return undefined;
  const s = state.rules.states.get(id);
  const pause = s?.pauses.find((p) => p.cause === "contract");
  const [app] = rule.call.split(".");
  return {
    rule,
    place: placeOf(state.rules, id),
    state: ruleState(state, id),
    breaker:
      pause === undefined
        ? null
        : {
            app: pause.app ?? app ?? "",
            version: pause.broken ?? "",
          },
    pinned: s?.pins[0]?.version ?? null,
    revision: set.revision,
    lastFive: state.lastFive.get(`rule:${id}`),
    test: state.test?.rule === id ? state.test : null,
  };
}

// ------------------------------------------------------------- right pane

/** The view the right pane shows, and the pane Esc goes back to. */
export function rightView(state: State): RightView | { readonly kind: "app" } {
  return state.ui.stack.at(-1)?.view ?? { kind: "app" };
}

export const topOpened = (state: State): Opened | undefined =>
  state.ui.stack.at(-1);

// ------------------------------------------------------------- status bar

export interface StatusBar {
  readonly hub: string;
  readonly online: boolean;
  readonly apps: number;
  readonly offline: number;
  readonly rules: number;
  readonly notLoaded: number;
  readonly paused: number;
  /** Events per second over the last 5 s. */
  readonly rate: number;
  /** 12 buckets of 5 s, oldest first. */
  readonly spark: readonly number[];
  readonly now: number;
}

export function statusBar(state: State): StatusBar {
  const apps = [...state.apps.byId.values()];
  const rules: RulesState = state.rules;
  return {
    hub: state.config.hub,
    online: state.hub === "online",
    apps: apps.length,
    offline: apps.filter(
      (a) => a.presence.status === "offline" && !isWaiting(state.apps, a.app),
    ).length,
    rules: rules.set?.rules.length ?? 0,
    notLoaded: notLoaded(rules),
    paused: pausedCount(rules),
    rate: total(state.windows.hub, state.now, 5, ["events"]) / 5,
    spark: spark(state.windows.hub, state.now, 12, 5, ["events"]),
    now: state.now,
  };
}
