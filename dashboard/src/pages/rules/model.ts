// The Rules page's read model, joined in the browser (ADR-0026 §6): the
// active set, each rule's state and traffic, and the drafts. Pure.
import type {
  ActiveRule,
  RuleDraft,
  RuleState,
  Traffic,
} from "@koopla/spec/types";
import { ruleStatus, type RuleStatus } from "../../features/rules/status.js";
import type { RuleMark, RuleRuns } from "../../features/rules/wording.js";
import type { RuleFilter } from "./search.js";

/** A rule document: rule.schema.json's object, in its author's key order. */
export type Definition = Record<string, unknown>;

/** One row of the list: an active rule, or a draft of a rule git hasn't. */
export interface RuleItem {
  id: string;
  on: string;
  call: string;
  /** Undefined for a new rule, or a rule git removed that has a draft. */
  active: ActiveRule | undefined;
  draft: RuleDraft | undefined;
  /** Undefined while rules/state loads or when it failed. */
  state: RuleState | undefined;
  runs: RuleRuns;
  /** Undefined when rules/state isn't loaded: the row has no status. */
  status: RuleStatus | undefined;
  marks: RuleMark[];
}

export interface Reads {
  rules: readonly ActiveRule[];
  /** Undefined while loading or after an error. */
  states: ReadonlyMap<string, RuleState> | undefined;
  traffic: Traffic | undefined;
  drafts: readonly RuleDraft[] | undefined;
}

/**
 * Every row, in the list's order (spec §3.2): drafts of rules git hasn't,
 * newest saved first, then every active rule, busiest first, then by id.
 */
export function itemsOf({ rules, states, traffic, drafts }: Reads): RuleItem[] {
  const draftOf = new Map(drafts?.map((d) => [d.rule, d]));
  const runsOf = new Map(traffic?.rules.map((r) => [r.rule, r]));
  const active = rules.map((r): RuleItem => {
    const t = runsOf.get(r.rule);
    const runs: RuleRuns = {
      callsPerMinute:
        traffic === undefined ? undefined : (t?.callsPerMinute ?? 0),
      lastCall: traffic === undefined ? undefined : (t?.lastCall ?? null),
    };
    const state = states?.get(r.rule);
    const draft = draftOf.get(r.rule);
    const marks: RuleMark[] = [];
    if (state !== undefined && state.pins.length > 0) marks.push("pinned");
    if (draft !== undefined) marks.push(draft.stale ? "stale" : "draft");
    return {
      id: r.rule,
      on: r.on,
      call: r.call,
      active: r,
      draft,
      state,
      runs,
      status:
        states === undefined ? undefined : ruleStatus(state, runs.lastCall),
      marks,
    };
  });
  const ids = new Set(rules.map((r) => r.rule));
  const fresh = (drafts ?? [])
    .filter((d) => !ids.has(d.rule))
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
    .map((d): RuleItem => ({
      id: d.rule,
      on: text(d.definition["on"]),
      call: text(d.definition["call"]),
      active: undefined,
      draft: d,
      state: undefined,
      runs: { callsPerMinute: undefined, lastCall: undefined },
      status: undefined,
      marks: [d.stale ? "stale" : "new"],
    }));
  return [...fresh, ...active.sort(busiestFirst)];
}

function busiestFirst(a: RuleItem, b: RuleItem): number {
  return (
    (b.runs.callsPerMinute ?? 0) - (a.runs.callsPerMinute ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** Whether a row passes a chip (spec §3.1). Failing shows retrying too. */
export function passesFilter(item: RuleItem, filter: RuleFilter | undefined) {
  switch (filter) {
    case undefined:
      return true;
    case "active":
      return item.status === "active";
    case "paused":
      return item.status === "paused";
    case "failing":
      return item.status === "failing" || item.status === "retrying";
    case "drafts":
      return item.draft !== undefined;
  }
}

/** Whether a row matches the search: any part of its id, on or call. */
export function passesSearch(item: RuleItem, q: string | undefined): boolean {
  if (q === undefined || q === "") return true;
  const needle = q.toLowerCase();
  return [item.id, item.on, item.call].some((s) =>
    s.toLowerCase().includes(needle),
  );
}

/** The header's numbers (spec §2). */
export interface Counts {
  rules: number;
  paused: number;
  failing: number;
  retrying: number;
  drafts: number;
  stale: number;
}

export function countsOf(items: readonly RuleItem[]): Counts {
  const n = (f: (i: RuleItem) => boolean) => items.filter(f).length;
  return {
    rules: n((i) => i.active !== undefined),
    paused: n((i) => i.status === "paused"),
    failing: n((i) => i.status === "failing"),
    retrying: n((i) => i.status === "retrying"),
    drafts: n((i) => i.draft !== undefined),
    stale: n((i) => i.draft?.stale === true),
  };
}

/** A map entry: the action's input field and its JSONata expression. */
export interface MapRow {
  field: string;
  expr: string;
}

/** A definition's map, in the order its author wrote it (ADR-0026 §6). */
export function mapRows(def: Definition | undefined): MapRow[] {
  const map = def?.["map"];
  if (typeof map !== "object" || map === null) return [];
  return Object.entries(map).map(([field, expr]) => ({
    field,
    expr: typeof expr === "string" ? expr : JSON.stringify(expr),
  }));
}

/** The attempts and backoff a definition sets; undefined when it sets none. */
export function retryOf(def: Definition | undefined): {
  attempts: number | undefined;
  backoff: string | undefined;
} {
  const retry = def?.["retry"];
  if (typeof retry !== "object" || retry === null)
    return { attempts: undefined, backoff: undefined };
  const r = retry as Record<string, unknown>;
  return {
    attempts: typeof r["attempts"] === "number" ? r["attempts"] : undefined,
    backoff: typeof r["backoff"] === "string" ? r["backoff"] : undefined,
  };
}

/** "shop.order.paid" → ["shop", "order.paid"]: the app id has no dot. */
export function splitAddress(address: string): [string, string] {
  const dot = address.indexOf(".");
  if (dot < 0) return [address, ""];
  return [address.slice(0, dot), address.slice(dot + 1)];
}

/** What a draft changes against what's deployed (spec §4.2). */
export interface DraftDiff {
  /** Map rows by field: changed or added. */
  rows: ReadonlyMap<string, "changed" | "added">;
  removed: string[];
  on: boolean;
  call: boolean;
  retry: boolean;
}

export function diffOf(
  draft: Definition,
  deployed: Definition | undefined,
): DraftDiff {
  const before = new Map(mapRows(deployed).map((r) => [r.field, r.expr]));
  const after = mapRows(draft);
  const rows = new Map<string, "changed" | "added">();
  for (const r of after) {
    const was = before.get(r.field);
    if (was === undefined) rows.set(r.field, "added");
    else if (was !== r.expr) rows.set(r.field, "changed");
  }
  const kept = new Set(after.map((r) => r.field));
  const a = retryOf(draft);
  const b = retryOf(deployed);
  return {
    rows,
    removed: [...before.keys()].filter((f) => !kept.has(f)),
    on: deployed !== undefined && draft["on"] !== deployed["on"],
    call: deployed !== undefined && draft["call"] !== deployed["call"],
    retry:
      deployed !== undefined &&
      (a.attempts !== b.attempts || a.backoff !== b.backoff),
  };
}
