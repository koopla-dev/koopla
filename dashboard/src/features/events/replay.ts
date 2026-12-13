// The replay decisions the Events page and the Overview stream share
// (ADR-0024, BORG-405 spec §12): what a click replays, whether a rule
// changed since a call ran, which rules a replay runs with, and the words of
// skips, plans and progress.
import type {
  AuditActor,
  DeliverySummary,
  Replay,
  ReplayAgainst,
  ReplayItem,
  ReplaySelection,
  ReplaySkip,
  RuleSet,
} from "@koopla/spec/types";
import type { EventsQuery } from "../../api/queries.js";
import { runAttempts } from "./wording.js";

/** A run of words; strong ones are an action or a rule id, in bold. */
export interface Words {
  text: string;
  strong?: true;
}

const w = (text: string): Words => ({ text });
const b = (text: string): Words => ({ text, strong: true });

/** "1 call", "12 calls". */
export const calls = (n: number) =>
  `${String(n)} ${n === 1 ? "call" : "calls"}`;

/**
 * How a rule stands now against the revision a call ran with (spec §12.3).
 * "Changed" means its document differs; a newer revision that only touched
 * other rules is not a change. "unknown" is while the rules load.
 */
export type RuleChange = "same" | "changed" | "inactive" | "unknown";

/**
 * Compares rule in the revision a call ran with and in the active set, by
 * the digest of its canonical document. A revision that couldn't be read
 * counts as changed, so the page offers the choice (§12.3).
 */
export function ruleChange(
  rule: string,
  then: RuleSet | undefined,
  now: RuleSet | undefined,
  failed: boolean,
): RuleChange {
  if (failed) return "changed";
  if (now === undefined || then === undefined) return "unknown";
  const active = now.rules.find((r) => r.rule === rule);
  if (active === undefined) return "inactive";
  const old = then.rules.find((r) => r.rule === rule);
  return old?.digest === active.digest ? "same" : "changed";
}

/** What the detail panel offers for an event's failed calls (§12.3). */
export type DetailOffer =
  | {
      kind: "button";
      /** The failed calls one click replays. */
      count: number;
      /** What the button sends when no choice shows, and the choice's default. */
      against: ReplayAgainst;
      /** Whether "Run with" shows. */
      choice: boolean;
      /** The failed calls' rules that changed since the event arrived. */
      changed: string[];
      label: string;
    }
  /** Every failed call's map failed, and the rules still load. */
  | { kind: "waiting" }
  /** Every failed call's map failed, and replaying can't help. */
  | { kind: "note"; rule: string; why: "unchanged" | "inactive" };

/**
 * The replay offer for an event's deliveries, or undefined when none
 * failed. change says how each rule stands (ruleChange).
 */
export function detailOffer(
  deliveries: readonly DeliverySummary[],
  change: (rule: string) => RuleChange,
): DetailOffer | undefined {
  const failed = deliveries.filter((d) => d.state === "failed");
  if (failed.length === 0) return undefined;
  const changed = [
    ...new Set(
      failed.map((d) => d.rule).filter((r) => change(r) === "changed"),
    ),
  ];
  const n = failed.length;
  if (failed.some((d) => d.reason !== "mapping_error"))
    return {
      kind: "button",
      count: n,
      against: "original",
      choice: changed.length > 0,
      changed,
      label: n === 1 ? "Replay now" : `Replay ${String(n)} failed calls`,
    };
  // Every map failed: original has no input to send.
  if (changed.length > 0)
    return {
      kind: "button",
      count: n,
      against: "current",
      choice: false,
      changed,
      label:
        n === 1
          ? "Replay with the current rule"
          : `Replay ${String(n)} failed calls with the current rules`,
    };
  if (failed.some((d) => change(d.rule) === "unknown"))
    return { kind: "waiting" };
  const inactive = failed.find((d) => change(d.rule) === "inactive");
  return inactive
    ? { kind: "note", rule: inactive.rule, why: "inactive" }
    : { kind: "note", rule: failed[0]?.rule ?? "", why: "unchanged" };
}

/** The line above "Run with": which rules changed (§12.3). */
export function changedLine(rules: readonly string[]): Words[] {
  if (rules.length === 1)
    return [b(rules[0] ?? ""), w(" changed since this event arrived.")];
  return [
    b(`${String(rules.length)} rules`),
    w(` changed since this event arrived: ${rules.join(", ")}.`),
  ];
}

/** The description under "Run with", for the option chosen (§12.3). */
export function againstWords(
  against: ReplayAgainst,
  then: number | null,
  now: number | undefined,
): string {
  if (against === "original")
    return then === null
      ? "Sends the same input again."
      : `Sends the same input again, with revision ${String(then)}.`;
  const revision = now === undefined ? "" : ` with revision ${String(now)}`;
  return `Maps the payload again${revision}. The call keeps its id, so an app that already ran it returns its first result.`;
}

/** The note where the button would be, for a map that can't be fixed (§12.3). */
export function mapNote(rule: string, why: "unchanged" | "inactive"): Words[] {
  return why === "inactive"
    ? [
        w("Its map failed, and "),
        b(rule),
        w(" isn't active any more, so there's nothing to replay it with."),
      ]
    : [
        w("Its map failed, and "),
        b(rule),
        w(
          " hasn't changed since, so a replay would fail the same way. Fix the map, apply the rules, then replay.",
        ),
      ];
}

/** Who started a replay, as the Events page says it: "by you" (§12.2). */
export function byWhom(actor: AuditActor): string {
  switch (actor) {
    case "operator":
    case "member":
      return "you";
    case "hub":
      return "the hub";
    case "app":
      return "an app";
    case "link":
      return "a link";
  }
}

/** A one-click fix for a skipped call: the call alone, with the other rules. */
export interface SkipFix {
  label: string;
  against: ReplayAgainst;
}

/** A skipped call's note in the detail panel (§12.5). */
export interface SkipNote {
  call: string;
  words: Words[];
  problems: ReplaySkip["problems"];
  fix: SkipFix | undefined;
}

const AS_IT_RAN: SkipFix = { label: "Replay as it ran", against: "original" };

/**
 * The note for a call the hub skipped. event is its event's
 * "<app>.<event>", reason why the call failed, and active whether its rule
 * is still in the active set.
 */
export function skipNote(
  item: ReplayItem & { skip: ReplaySkip },
  event: string,
  reason: DeliverySummary["reason"],
  active: boolean,
): SkipNote {
  const action = b(`${item.app}.${item.action}`);
  const rule = b(item.rule);
  const out = (words: Words[], fix?: SkipFix): SkipNote => ({
    call: item.call,
    words: [action, w(" wasn't replayed: "), ...words],
    problems: item.skip.problems,
    fix,
  });
  switch (item.skip.code) {
    case "no_input":
      return out(
        [w("its map failed when it ran, so there's no input to send.")],
        active
          ? { label: "Replay with the current rule", against: "current" }
          : undefined,
      );
    case "rule_not_active":
      return out([rule, w(" isn't active any more.")], AS_IT_RAN);
    case "rule_not_matching":
      return out([rule, w(` no longer listens for ${event}.`)], AS_IT_RAN);
    case "map_failed":
      return out(
        [w("the current map of "), rule, w(" fails on this payload.")],
        reason === "mapping_error" ? undefined : AS_IT_RAN,
      );
    case "changed":
      return out([
        w("it changed just before, perhaps replayed from somewhere else."),
      ]);
  }
}

/** One action in a plan: the calls a replay would make to it. */
export interface PlannedAction {
  /** "<app>.<action>" */
  action: string;
  count: number;
  /** Their rules, sorted. */
  rules: string[];
}

/** The calls a plan replays, grouped by action, most first (§12.6). */
export function byAction(items: readonly ReplayItem[]): PlannedAction[] {
  const groups = new Map<string, { count: number; rules: Set<string> }>();
  for (const i of items) {
    if (i.skip !== null) continue;
    const key = `${i.app}.${i.action}`;
    const g = groups.get(key) ?? { count: 0, rules: new Set<string>() };
    g.count += 1;
    g.rules.add(i.rule);
    groups.set(key, g);
  }
  return [...groups]
    .map(([action, g]) => ({
      action,
      count: g.count,
      rules: [...g.rules].sort(),
    }))
    .sort((x, y) => y.count - x.count || (x.action < y.action ? -1 : 1));
}

/** The calls a plan would replay, and those it skips. */
export function planCounts(items: readonly ReplayItem[]): {
  replayed: number;
  skipped: number;
} {
  const skipped = items.filter((i) => i.skip !== null).length;
  return { replayed: items.length - skipped, skipped };
}

/** A dialog's line for the skips of one code and rule (§12.6, item 5). */
export interface SkipGroup {
  key: string;
  words: Words[];
  /** For map_failed: the first problem, "$.total: must be a number". */
  problem: string | undefined;
}

/** The skips of a plan, one line per code and rule, in the plural. */
export function skipGroups(items: readonly ReplayItem[]): SkipGroup[] {
  const groups = new Map<string, (ReplayItem & { skip: ReplaySkip })[]>();
  for (const i of items) {
    if (i.skip === null) continue;
    const key = `${i.skip.code}\n${i.skip.code === "changed" ? "" : i.rule}`;
    groups.set(key, [...(groups.get(key) ?? []), { ...i, skip: i.skip }]);
  }
  return [...groups].map(([key, list]) => {
    const first = list[0];
    const n = list.length;
    const one = n === 1;
    const head = w(`${calls(n)}: `);
    const rule = b(first?.rule ?? "");
    const its = one ? "its" : "their";
    let words: Words[];
    switch (first?.skip.code) {
      case "no_input":
        words = [
          head,
          w(
            `${its} map${one ? "" : "s"} failed when ${one ? "it" : "they"} ran, so there's no input. The current rules can replay ${one ? "it" : "them"}.`,
          ),
        ];
        break;
      case "rule_not_active":
        words = [head, rule, w(" isn't active any more.")];
        break;
      case "rule_not_matching":
        words = [head, rule, w(` no longer listens for ${its} event.`)];
        break;
      case "map_failed":
        words = [
          head,
          w("the current map of "),
          rule,
          w(` fails on ${its} payload.`),
        ];
        break;
      default:
        words = [
          w(
            `${calls(n)} changed just before, perhaps replayed from somewhere else.`,
          ),
        ];
    }
    const p = first?.skip.problems?.[0];
    return {
      key,
      words,
      problem: p === undefined ? undefined : `${p.at}: ${p.message}`,
    };
  });
}

/** The selection of the Events list's own filter, without its statuses (§12.6). */
export function listSelection(query: EventsQuery): ReplaySelection {
  return {
    ...(query.app !== undefined && { app: query.app }),
    ...(query.rule !== undefined && { rule: query.rule }),
    ...(query.q !== undefined && query.q !== "" && { q: query.q }),
  };
}

/** The dialog's "what it takes" sentence, naming the list's filters. */
export function takesWords(select: ReplaySelection): Words[] {
  const { app, rule, q } = select;
  if (app === undefined && rule === undefined && q === undefined)
    return [w("Every failed call on this hub, from the last 7 days.")];
  const out: Words[] = [w("Every failed call from the last 7 days")];
  if (app !== undefined) out.push(w(" that involves "), b(app));
  if (rule !== undefined)
    out.push(w(app === undefined ? " for rule " : ", for rule "), b(rule));
  if (q !== undefined)
    out.push(
      w(`${app === undefined && rule === undefined ? "" : ","} matching "`),
      w(q),
      w('"'),
    );
  out.push(w("."));
  return out;
}

/** A replay's calls still to settle: pending or sending. */
export const running = (r: Replay) => r.progress.pending + r.progress.sending;

/** One part of a progress line; failed again is in status.danger. */
export interface ProgressPart {
  text: string;
  danger?: true;
}

/**
 * The batch's progress line (§12.6): "Replaying 12 calls · 4 delivered ·
 * 1 failed again · 7 running", then "Replayed 12 calls · …" once settled.
 * planned is the plan's count, when the hub took a different number.
 */
export function progressParts(
  replay: Replay,
  planned: number,
  refreshFailed: boolean,
): ProgressPart[] {
  const p = replay.progress;
  const settled = running(replay) === 0;
  let head = `${settled ? "Replayed" : "Replaying"} ${calls(replay.count)}`;
  if (replay.count > planned)
    head += ` (${String(replay.count - planned)} failed after the check)`;
  else if (replay.count < planned)
    head += ` (${String(planned - replay.count)} changed after the check)`;
  const parts: ProgressPart[] = [{ text: head }];
  if (p.delivered > 0) parts.push({ text: `${String(p.delivered)} delivered` });
  if (p.failed > 0)
    parts.push({ text: `${String(p.failed)} failed again`, danger: true });
  if (!settled) parts.push({ text: `${String(running(replay))} running` });
  if (p.untracked > 0)
    parts.push({ text: `${String(p.untracked)} replayed again elsewhere` });
  if (refreshFailed) parts.push({ text: "couldn't refresh" });
  return parts;
}

/** The deliveries a replay started from this page moved, by call id. */
export function startedCalls(items: readonly ReplayItem[]): Set<string> {
  return new Set(items.filter((i) => i.skip === null).map((i) => i.call));
}

/** Whether a delivery shows the replay it was moved by. */
export const showsReplay = (d: DeliverySummary, replay: string) =>
  d.replay?.id === replay;

/** How a replayed delivery's run stands, for its timeline step (§12.4). */
export type ReplayRun =
  "waiting" | "queued" | "sending" | "retrying" | "delivered" | "failed";

/** A replayed delivery's run, from its state and the attempts since. */
export function replayRun(
  d: DeliverySummary,
  offline: ReadonlySet<string>,
): ReplayRun {
  const run = runAttempts(d);
  switch (d.state) {
    case "delivered":
      return "delivered";
    case "failed":
      return "failed";
    case "sending":
      return run >= 2 ? "retrying" : "sending";
    case "pending":
      if (run >= 1) return "retrying";
      return offline.has(d.app) ? "queued" : "waiting";
    case "paused":
      // Held until its rule resumes (ADR-0022 §6).
      return "waiting";
  }
}
