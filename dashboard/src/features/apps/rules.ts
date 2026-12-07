import type { ActiveRule, RuleCall, Traffic } from "@koopla/spec/types";
import { OUTCOME_TEXT } from "./health.js";
import type { AppView } from "./view.js";

/**
 * How a rule draws (spec §3 Rule lanes): failing when its last call failed
 * and won't be retried, offline when the app it calls is offline.
 */
export type RuleState = "failing" | "offline" | "ok";

/** A rule of the active set, joined with its traffic (ADR-0012 §9). */
export interface RuleView {
  id: string;
  on: { app: string; event: string };
  call: { app: string; action: string };
  /** Undefined while traffic loads. */
  callsPerMinute: number | undefined;
  /** Its newest attempt; null when the log has none, undefined while traffic loads. */
  lastCall: RuleCall | null | undefined;
  state: RuleState;
}

/** "shop.order.paid" → ["shop", "order.paid"]: the app id has no dot. */
export function splitAddress(address: string): [string, string] {
  const dot = address.indexOf(".");
  return [address.slice(0, dot), address.slice(dot + 1)];
}

/**
 * Joins the active rules with their traffic and the apps they call. The
 * rules keep the API's order, by id. A rule traffic doesn't list yet, such
 * as one applied since traffic was read, has no calls.
 */
export function joinRules(
  rules: readonly ActiveRule[],
  traffic: Traffic | undefined,
  views: readonly AppView[],
): RuleView[] {
  const numbers = new Map(traffic?.rules.map((r) => [r.rule, r]));
  const offline = new Set(
    views.filter((v) => v.health.state === "offline").map((v) => v.id),
  );
  return rules.map((r): RuleView => {
    const [onApp, event] = splitAddress(r.on);
    const [callApp, action] = splitAddress(r.call);
    const t = numbers.get(r.rule);
    const lastCall = traffic === undefined ? undefined : (t?.lastCall ?? null);
    const failing =
      lastCall != null && lastCall.outcome !== "ok" && !lastCall.retrying;
    return {
      id: r.rule,
      on: { app: onApp, event },
      call: { app: callApp, action },
      callsPerMinute:
        traffic === undefined ? undefined : (t?.callsPerMinute ?? 0),
      lastCall,
      state: failing ? "failing" : offline.has(callApp) ? "offline" : "ok",
    };
  });
}

/** The rules that send from an app or call it, in the set's order. */
export function rulesOf(app: string, rules: readonly RuleView[]): RuleView[] {
  return rules.filter((r) => r.on.app === app || r.call.app === app);
}

/** Busiest first, then by id (spec §3 Rule lanes). */
export function busiestFirst(a: RuleView, b: RuleView): number {
  return (
    (b.callsPerMinute ?? 0) - (a.callsPerMinute ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

const PROBLEM_RANK: Record<RuleState, number> = {
  failing: 0,
  offline: 1,
  ok: 2,
};

/**
 * Failing rules first, then rules whose target is offline, then busiest, so
 * the panel shows what Needs attention names.
 */
export function problemsFirst(a: RuleView, b: RuleView): number {
  return PROBLEM_RANK[a.state] - PROBLEM_RANK[b.state] || busiestFirst(a, b);
}

/**
 * One rule seen from one app (spec §3 Focus): "in" when the other app sends
 * the event that makes the rule call this one, "out" when this app sends it.
 */
export interface Connection {
  dir: "in" | "out";
  /** The other app, or the app itself for a rule from an app to itself. */
  app: string;
  /** The other app's view; undefined for an app the hub doesn't know. */
  view: AppView | undefined;
  rule: RuleView;
}

/**
 * Every connection of an app: the apps that send to it, then the apps it
 * calls, each in the apps' ranking (problems first, then busiest), then by
 * rule id. Apps the hub doesn't know come last.
 */
export function connectionsOf(
  app: string,
  rules: readonly RuleView[],
  views: readonly AppView[],
): Connection[] {
  const rank = new Map(views.map((v, i) => [v.id, i]));
  const at = (id: string) => rank.get(id) ?? views.length;
  const view = (id: string) => views.find((v) => v.id === id);
  const list: Connection[] = [];
  for (const rule of rules) {
    if (rule.on.app === app) {
      list.push({
        dir: "out",
        app: rule.call.app,
        view: view(rule.call.app),
        rule,
      });
    } else if (rule.call.app === app) {
      list.push({ dir: "in", app: rule.on.app, view: view(rule.on.app), rule });
    }
  }
  const dir = (c: Connection) => (c.dir === "in" ? 0 : 1);
  return list.sort(
    (a, b) =>
      dir(a) - dir(b) ||
      at(a.app) - at(b.app) ||
      (a.app < b.app ? -1 : a.app > b.app ? 1 : 0) ||
      (a.rule.id < b.rule.id ? -1 : 1),
  );
}

/** Another app on one side of the Focus graph, with every rule between them. */
export interface Neighbour {
  app: string;
  /** Undefined for an app the hub doesn't know. */
  view: AppView | undefined;
  rules: RuleView[];
}

/**
 * The distinct other apps on one side, in the connections' order. A rule
 * from an app to itself draws no node.
 */
export function neighbours(
  connections: readonly Connection[],
  dir: Connection["dir"],
): Neighbour[] {
  const out = new Map<string, Neighbour>();
  for (const c of connections) {
    if (c.dir !== dir || c.app === selfOf(c)) continue;
    const n = out.get(c.app) ?? { app: c.app, view: c.view, rules: [] };
    n.rules.push(c.rule);
    out.set(c.app, n);
  }
  return [...out.values()];
}

/** The app a connection is seen from. */
function selfOf(c: Connection): string {
  return c.dir === "out" ? c.rule.on.app : c.rule.call.app;
}

/** How the connections table writes a last call (spec §3). */
export interface LastCallText {
  text: string;
  tone: "ok" | "failing" | "retrying" | "none";
}

export function lastCallText(call: RuleCall | null | undefined): LastCallText {
  if (call === undefined) return { text: "–", tone: "none" };
  if (call === null) return { text: "– no calls yet", tone: "none" };
  if (call.retrying) return { text: "↻ retrying", tone: "retrying" };
  if (call.outcome === "ok")
    return { text: `✓ ${String(call.durationMs ?? 0)} ms`, tone: "ok" };
  return { text: `✕ ${OUTCOME_TEXT[call.outcome]}`, tone: "failing" };
}
