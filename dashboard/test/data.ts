// Builders for the API's bodies, for tests of the pages and features.
import type {
  ActiveRule,
  App,
  AppTraffic,
  RuleCall,
  RuleSet,
  RuleTraffic,
  Traffic,
} from "@koopla/spec/types";

/** The tests' clock: 2026-12-06 15:20:00 UTC. */
export const NOW = Date.UTC(2026, 11, 6, 15, 20, 0);

export const iso = (ms: number) => new Date(ms).toISOString();
export const MIN = 60_000;

/** A registered app. firstSeenAt is two days before NOW. */
export function anApp(id: string, patch: Partial<App> = {}): App {
  return {
    app: id,
    firstSeenAt: iso(NOW - 2 * 24 * 60 * MIN),
    transport: { kind: "http", url: `https://${id}.example/koopla` },
    presence: { status: "online", lastSeenAt: iso(NOW - 10_000) },
    current: {
      app: id,
      version: "1.0.0",
      digest: `sha256:${"0".repeat(64)}`,
      publishedAt: iso(NOW - 2 * 24 * 60 * MIN),
      actions: 2,
      events: 1,
    },
    ...patch,
  };
}

/** An app's traffic: busy and healthy unless patched. */
export function someTraffic(
  app: string,
  patch: Partial<AppTraffic> = {},
): AppTraffic {
  return {
    app,
    callsPerMinute: 10,
    lastHour: { bucketSeconds: 300, counts: Array<number>(12).fill(50) },
    failingCalls: 0,
    lastFailure: null,
    lastCallAt: iso(NOW - 5_000),
    ...patch,
  };
}

/** A traffic body over these apps' traffic, and these rules'. */
export function trafficOf(
  apps: AppTraffic[],
  rules: RuleTraffic[] = [],
): Traffic {
  return {
    at: iso(NOW),
    hub: {
      callsPerMinute: apps.reduce((n, a) => n + a.callsPerMinute, 0),
      lastHour: { bucketSeconds: 60, counts: Array<number>(60).fill(10) },
    },
    apps,
    rules,
  };
}

/** A rule of the active set, from "app.event" to "app.action". */
export function aRule(id: string, on: string, call: string): ActiveRule {
  return {
    rule: id,
    on,
    call,
    source: `rules/${id}.yaml`,
    digest: `sha256:${"0".repeat(64)}`,
    definition: { rule: id, on, call, map: {} },
  };
}

/** The active rule set of these rules, at revision 1. */
export function ruleSetOf(rules: ActiveRule[]): RuleSet {
  return {
    revision: rules.length === 0 ? 0 : 1,
    appliedAt: rules.length === 0 ? null : iso(NOW - 60 * MIN),
    commit: "main@4f2a91c",
    rules,
  };
}

/** A rule's traffic: quiet unless patched. */
export function ruleTraffic(
  rule: string,
  patch: Partial<RuleTraffic> = {},
): RuleTraffic {
  return { rule, callsPerMinute: 0, lastCall: null, ...patch };
}

/** A rule's last call: ok in 59 ms a minute ago, unless patched. */
export function aCall(patch: Partial<RuleCall> = {}): RuleCall {
  return {
    outcome: "ok",
    at: iso(NOW - MIN),
    durationMs: 59,
    retrying: false,
    ...patch,
  };
}
