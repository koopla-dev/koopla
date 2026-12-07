import type { App } from "@koopla/spec/types";
import { ago, count, plural } from "../../features/apps/format.js";
import { pausesRules } from "../../features/apps/health.js";

/**
 * An app's contract status, from App.contract alone (ADR-0023 §4):
 * - paused: its current version pauses rules
 * - breaking: it has breaking changes and pauses nothing
 * - passing: it was checked and nothing breaks
 * - first: it has had one current version, so nothing was compared
 */
export type ContractStatus = "paused" | "breaking" | "passing" | "first";

const RANK: Record<ContractStatus, number> = {
  paused: 0,
  breaking: 1,
  passing: 2,
  first: 2,
};

export function contractStatus(app: App): ContractStatus {
  if (pausesRules(app)) return "paused";
  if (app.contract === undefined) return "first";
  return app.contract.breaking > 0 ? "breaking" : "passing";
}

/**
 * "Problems first, then most recently changed" (ADR-0023 §4): by status,
 * then the current version's publishedAt, newest first, then the id.
 */
export function compareContracts(a: App, b: App): number {
  return (
    RANK[contractStatus(a)] - RANK[contractStatus(b)] ||
    Date.parse(b.current.publishedAt) - Date.parse(a.current.publishedAt) ||
    (a.app < b.app ? -1 : a.app > b.app ? 1 : 0)
  );
}

/** The header's numbers (spec §1): passing and breaking each count two statuses. */
export interface HeaderCounts {
  apps: number;
  passing: number;
  breaking: number;
  /** Apps that pause rules: the nav badge's number. */
  paused: number;
}

export function headerCounts(apps: readonly App[]): HeaderCounts {
  const out = { apps: apps.length, passing: 0, breaking: 0, paused: 0 };
  for (const a of apps) {
    const s = contractStatus(a);
    if (s === "paused") out.paused++;
    if (s === "paused" || s === "breaking") out.breaking++;
    else out.passing++;
  }
  return out;
}

/** The breaking changes the publish found: 0 unless it found some. */
function breakingCount(app: App): number {
  return app.contract?.breaking ?? 0;
}

/** A list row's second line (spec §1). */
export function rowLine(app: App, now: number): string {
  const when = ago(now - Date.parse(app.current.publishedAt));
  switch (contractStatus(app)) {
    case "paused":
      return `${plural(breakingCount(app), "breaking change")} · ${when}`;
    case "breaking":
      return `${count(breakingCount(app))} breaking · nothing paused`;
    case "passing":
      return `passing · changed ${when}`;
    case "first":
      return `first version · ${when}`;
  }
}

/** The card's pill (spec §1). */
export function pillText(app: App): string {
  switch (contractStatus(app)) {
    case "paused":
      return plural(breakingCount(app), "breaking change");
    case "breaking":
      return `${plural(breakingCount(app), "breaking change")}, nothing paused`;
    case "passing":
      return "Passing";
    case "first":
      return "First version";
  }
}

/**
 * A list option's accessible name (spec §10): "budget, v3.1.0, 4 breaking
 * changes, 2 rules paused, published 18 min ago".
 */
export function optionName(app: App, now: number): string {
  const when = `published ${ago(now - Date.parse(app.current.publishedAt))}`;
  const head = `${app.app}, v${app.current.version}`;
  const status = contractStatus(app);
  switch (status) {
    case "paused":
      return `${head}, ${plural(breakingCount(app), "breaking change")}, ${plural(app.contract?.paused.length ?? 0, "rule")} paused, ${when}`;
    case "breaking":
      return `${head}, ${plural(breakingCount(app), "breaking change")}, nothing paused, ${when}`;
    case "passing":
      return `${head}, passing, ${when}`;
    case "first":
      return `${head}, first version, ${when}`;
  }
}
