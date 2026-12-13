// The rules the view shows (spec cli-dev §8): the hub's active set and each
// rule's state, this folder's files as the session last read them, and
// what the last apply did (ADR-0036 §7).
import type { ActiveRule, RuleSet, RuleState } from "@koopla/spec/types";

/** A problem in a rule file, located (cli-rules.md's words). */
export interface FileProblem {
  readonly line: number;
  readonly column: number;
  readonly code: string;
  /** A pointer into the rule, such as /map/amount. */
  readonly at: string;
  readonly message: string;
  /** The rule it is about, when the hub's check named one. */
  readonly rule?: string;
}

/** A rule file as the session read it. */
export interface RuleFileInfo {
  /** As the view prints it: relative to the folder, or with ~. */
  readonly path: string;
  /** Its absolute path: the rules' source, and what e opens. */
  readonly file: string;
  /** Its rules, in file order, each at its line. */
  readonly rules: readonly { readonly id: string; readonly line: number }[];
  /** Empty when it loads. */
  readonly problems: readonly FileProblem[];
}

/** What applying the folder did (ADR-0036 §7). */
export type ApplyOutcome =
  | {
      readonly kind: "applied";
      readonly files: readonly RuleFileInfo[];
      /** The files whose save this apply followed, as the view prints them. */
      readonly saved: readonly string[];
      readonly changed: readonly string[];
      readonly added: readonly string[];
      readonly removed: readonly string[];
    }
  | { readonly kind: "unchanged"; readonly files: readonly RuleFileInfo[] }
  | {
      readonly kind: "refused";
      /** The hub's check refused it, rather than the files' own. */
      readonly byHub: boolean;
      readonly files: readonly RuleFileInfo[];
    };

export interface RulesState {
  readonly set: RuleSet | null;
  readonly states: ReadonlyMap<string, RuleState>;
  readonly files: readonly RuleFileInfo[];
  /** When the hub last took this folder's rules, for "keeps the rules it had at". */
  readonly keptSince: number | null;
  /** The last apply was refused by the hub's check: an app joining may fix it. */
  readonly refusedByHub: boolean;
}

export const emptyRules: RulesState = {
  set: null,
  states: new Map(),
  files: [],
  keptSince: null,
  refusedByHub: false,
};

/** Where a rule is written: its file and line, when the view knows them. */
export interface RulePlace {
  readonly path: string;
  readonly file: string;
  readonly line: number;
}

export function placeOf(rules: RulesState, id: string): RulePlace | null {
  for (const f of rules.files) {
    const found = f.rules.find((r) => r.id === id);
    if (found !== undefined)
      return { path: f.path, file: f.file, line: found.line };
  }
  const active = rules.set?.rules.find((r) => r.rule === id);
  return active === undefined
    ? null
    : { path: active.source, file: active.source, line: 1 };
}

/** One line of the rules list: a file that didn't load, or a rule. */
export type RuleItem =
  | { readonly kind: "file"; readonly key: string; readonly file: RuleFileInfo }
  | { readonly kind: "rule"; readonly key: string; readonly rule: ActiveRule };

/**
 * The rules list (§8.1): a block per file that didn't load, then the
 * active rules as in the files, by path then by position; rules from
 * other folders after, by source then id.
 */
export function ruleItems(rules: RulesState): readonly RuleItem[] {
  const position = new Map<string, readonly [number, number]>();
  rules.files.forEach((f, i) => {
    f.rules.forEach((r, j) => position.set(r.id, [i, j]));
  });
  const active = [...(rules.set?.rules ?? [])].sort((a, b) => {
    const pa = position.get(a.rule);
    const pb = position.get(b.rule);
    if (pa !== undefined && pb !== undefined)
      return pa[0] - pb[0] || pa[1] - pb[1];
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return a.source.localeCompare(b.source) || a.rule.localeCompare(b.rule);
  });
  return [
    ...rules.files
      .filter((f) => f.problems.length > 0)
      .map(
        (file) => ({ kind: "file", key: `file:${file.path}`, file }) as const,
      ),
    ...active.map(
      (rule) => ({ kind: "rule", key: `rule:${rule.rule}`, rule }) as const,
    ),
  ];
}

/** Files that didn't load, for the status bar's "· 1 file not loaded". */
export const notLoaded = (rules: RulesState): number =>
  rules.files.filter((f) => f.problems.length > 0).length;

/** Rules paused now, for "· 2 paused". */
export const pausedCount = (rules: RulesState): number =>
  [...rules.states.values()].filter((s) => s.state === "paused").length;

/** The active rules that use an app, by their on or call. */
export function rulesUsing(rules: RulesState, app: string): number {
  const prefix = `${app}.`;
  return (rules.set?.rules ?? []).filter(
    (r) => r.on.startsWith(prefix) || r.call.startsWith(prefix),
  ).length;
}

/** The new rules state after an apply, and when the hub last took them. */
export function afterApply(
  rules: RulesState,
  outcome: ApplyOutcome,
  now: number,
): RulesState {
  const keptSince =
    outcome.kind === "applied"
      ? now
      : outcome.kind === "unchanged"
        ? (rules.keptSince ?? now)
        : rules.keptSince;
  return {
    ...rules,
    files: outcome.files,
    keptSince,
    refusedByHub: outcome.kind === "refused" && outcome.byHub,
  };
}
