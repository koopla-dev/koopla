// Every string dashboard-rules.md §1 gives a rule status or a mark. The Rules
// page, Overview's Rules panel and Rule lanes read them from here.
import type { RuleCall, RulePause, RuleState } from "@koopla/spec/types";
import { ago, perMinute } from "../../ui/format.js";
import type { RuleStatus } from "./status.js";

/** How each status draws (§1). Colour never says it alone. */
export const STATUS_LOOK: Record<
  RuleStatus,
  { dot: string; meta: string; pill: string }
> = {
  active: {
    dot: "bg-accent-fg",
    meta: "text-text-subtle",
    pill: "text-accent-fg border-accent-fg/55",
  },
  retrying: {
    dot: "bg-text-muted",
    meta: "text-text-muted",
    pill: "text-text-muted border-border-tag",
  },
  failing: {
    dot: "bg-status-danger",
    meta: "text-status-danger",
    pill: "text-status-danger border-status-danger/66",
  },
  paused: {
    dot: "bg-text-disabled",
    meta: "text-text-muted",
    pill: "text-text-muted border-border-tag",
  },
};

/** What a rule's traffic says, as the list and the pill need it. */
export interface RuleRuns {
  /** Undefined while traffic loads. */
  callsPerMinute: number | undefined;
  /** Null when it never ran, undefined while traffic loads. */
  lastCall: RuleCall | null | undefined;
}

/** The list's meta on the right of a row (§1): "148/m", "↻ retrying". */
export function listMeta(status: RuleStatus, runs: RuleRuns): string {
  switch (status) {
    case "paused":
      return "❚❚ paused";
    case "failing":
      return "failing";
    case "retrying":
      return "↻ retrying";
    case "active":
      if (runs.callsPerMinute === undefined) return "–";
      if (runs.lastCall === null) return "no runs";
      return `${perMinute(runs.callsPerMinute)}/m`;
  }
}

/** The detail's pill (§1): "Active · 148 runs/min", "Paused by a contract". */
export function pillText(
  status: RuleStatus,
  runs: RuleRuns,
  state: RuleState | undefined,
  now: number,
): string {
  switch (status) {
    case "paused":
      return state?.pauses.some((p) => p.cause === "contract")
        ? "Paused by a contract"
        : "Paused";
    case "failing":
      return "Failing";
    case "retrying":
      return "Retrying";
    case "active": {
      if (runs.callsPerMinute === undefined) return "Active";
      if (runs.lastCall === null) return "Active · no runs yet";
      if (runs.callsPerMinute === 0 && runs.lastCall !== undefined)
        return `Active · last ran ${ago(now - Date.parse(runs.lastCall.at))}`;
      return `Active · ${perMinute(runs.callsPerMinute)} runs/min`;
    }
  }
}

/** A status in words, for accessible names: "active", "paused". */
export const STATUS_WORDS: Record<RuleStatus, string> = {
  active: "active",
  retrying: "retrying",
  failing: "failing",
  paused: "paused",
};

/** The tag style every mark shares (§1): the Audit log's tag. */
export const TAG =
  "inline-flex shrink-0 items-center rounded-5 border px-7 py-2 font-mono text-11 whitespace-nowrap";

/** A mark beside the status (§1). */
export type RuleMark = "pinned" | "draft" | "stale" | "new";

export const MARK_TEXT: Record<RuleMark, string> = {
  pinned: "pinned",
  draft: "draft",
  stale: "draft · out of date",
  new: "new · draft",
};

export const MARK_LOOK: Record<RuleMark, string> = {
  pinned: "border-border-tag text-text-muted",
  draft: "border-border-tag text-text-muted",
  stale: "border-status-warning/55 text-status-warning",
  new: "border-border-tag text-text-muted",
};

/** The contract pause that names an app, if any. */
export function contractPause(
  state: RuleState | undefined,
): RulePause | undefined {
  return state?.pauses.find((p) => p.cause === "contract");
}
