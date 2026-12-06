import type { App, AppTraffic, CallFailure } from "@koopla/spec/types";
import {
  ago,
  count,
  duration,
  KIND_LABEL,
  perMinute,
  plural,
} from "./format.js";

/**
 * An app's one health state, the first that matches in this order
 * (the Designer's spec §1). "Contract failing" is rank 0 and arrives with
 * the contract checks (P2).
 */
export type HealthState = "offline" | "failing" | "new" | "quiet" | "healthy";

const RANK: Record<HealthState, number> = {
  offline: 1,
  failing: 2,
  new: 3,
  quiet: 4,
  healthy: 5,
};

/** An app with what the pages show about it. */
export interface Health {
  state: HealthState;
  /** 1 to 5: lower needs attention more. */
  rank: number;
  /** Offline, or failing calls: ranks 0 to 2. The rest are nudges. */
  needsAttention: boolean;
  /** How long it has been offline, in ms. Set when offline. */
  offlineFor?: number;
  /** Calls failing in the last 15 minutes. */
  failingCalls: number;
  lastFailure: CallFailure | null;
  /** How long ago it was first seen, in ms. */
  pairedAgo: number;
  /** Calls per minute, or undefined while traffic loads. */
  callsPerMinute: number | undefined;
}

/** Newly paired lasts a day; "no calls in 7 days" is the log's retention. */
const NEW_FOR_MS = 24 * 60 * 60_000;
const LOG_KEEPS_MS = 7 * 24 * 60 * 60_000;

/**
 * The health of one app at a time now. traffic is undefined while it loads:
 * then only offline can be told, and the rest reads as healthy.
 */
export function appHealth(
  app: App,
  traffic: AppTraffic | undefined,
  now: number,
): Health {
  const pairedAgo = now - Date.parse(app.firstSeenAt);
  const base = {
    failingCalls: traffic?.failingCalls ?? 0,
    lastFailure: traffic?.lastFailure ?? null,
    pairedAgo,
    callsPerMinute: traffic?.callsPerMinute,
  };
  const state = ((): HealthState => {
    if (app.presence.status === "offline") return "offline";
    if (traffic === undefined) return "healthy";
    if (traffic.failingCalls > 0) return "failing";
    const neverCalled = traffic.lastCallAt === null;
    if (neverCalled && pairedAgo < NEW_FOR_MS) return "new";
    if (neverCalled) return "quiet";
    return "healthy";
  })();
  return {
    ...base,
    state,
    rank: RANK[state],
    needsAttention: state === "offline" || state === "failing",
    ...(state === "offline" && {
      offlineFor: now - Date.parse(app.presence.lastSeenAt),
    }),
  };
}

/** What compareHealth sorts. */
export interface Ranked {
  id: string;
  health: Health;
}

/**
 * "Problems first, then busiest" (spec §1): by rank; then more failing calls,
 * offline the longest, busiest; then id A–Z.
 */
export function compareHealth(a: Ranked, b: Ranked): number {
  const x = a.health;
  const y = b.health;
  return (
    x.rank - y.rank ||
    y.failingCalls - x.failingCalls ||
    (y.offlineFor ?? 0) - (x.offlineFor ?? 0) ||
    (y.callsPerMinute ?? 0) - (x.callsPerMinute ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * The state as a few words (spec §1). Each chip, list row and table row
 * shows one:
 * - "list": the full form, and a healthy app's rate and kind.
 * - "label": the full form, and a healthy app's kind: a chip's accessible
 *   name.
 * - "chip": the short form, which never truncates (BORG-404 design review).
 *   Each is the start of the full form or inside it, so the visible text
 *   stays inside the accessible name (WCAG 2.5.3).
 */
export function shortText(
  health: Health,
  kind: App["transport"]["kind"],
  where: "chip" | "label" | "list",
): string {
  const chip = where === "chip";
  switch (health.state) {
    case "offline":
      return `offline ${duration(health.offlineFor ?? 0)}`;
    case "failing":
      return chip
        ? `${count(health.failingCalls)} failing`
        : plural(health.failingCalls, "failing call");
    case "new":
      return chip
        ? `paired ${duration(health.pairedAgo)}`
        : `paired ${ago(health.pairedAgo)}`;
    case "quiet":
      if (health.pairedAgo <= LOG_KEEPS_MS) return "no calls yet";
      return chip ? "no calls" : "no calls in 7 days";
    case "healthy":
      if (where !== "list" || health.callsPerMinute === undefined) {
        return KIND_LABEL[kind];
      }
      return `${perMinute(health.callsPerMinute)}/min · ${KIND_LABEL[kind]}`;
  }
}

/** How a status dot draws a state (spec §1). */
export type Mark = "live" | "danger" | "offline" | "quiet";

export const MARK: Record<HealthState, Mark> = {
  offline: "offline",
  failing: "danger",
  new: "live",
  quiet: "quiet",
  healthy: "live",
};

/** The failing outcome as the connections table writes it (spec §3). */
export const OUTCOME_TEXT: Record<CallFailure["outcome"], string> = {
  output_invalid: "schema",
  timeout: "timeout",
  unreachable: "unreachable",
  app_error: "app error",
  bad_response: "bad response",
  input_invalid: "input invalid",
  refused: "refused",
  interrupted: "interrupted",
};
