import type {
  ActiveRule,
  CompatReport,
  RulePause,
  RuleState,
} from "@koopla/spec/types";
import { splitAddress } from "../../features/apps/rules.js";

/**
 * A rule's state on the page, read relative to the app X on it, the first
 * that applies (ADR-0023 §8, spec §7):
 * - pausedHere: a contract pause at X
 * - pinnedHere: a pin at X, running or paused for another reason
 * - manual: a manual pause
 * - pausedElsewhere: a contract pause at another app
 * - affected: running, though it uses a breaking change of the comparison
 * - compatible: running otherwise
 */
export type RuleLine =
  | { kind: "pausedHere"; good: string; held: number }
  | { kind: "pinnedHere"; version: string; running: boolean }
  | { kind: "manual" }
  | { kind: "pausedElsewhere"; app: string }
  | { kind: "affected" }
  | { kind: "compatible" };

/** One active rule that uses X. */
export interface RuleUse {
  rule: string;
  line: RuleLine;
  /** The map entries that use the comparison's changes, sorted (spec §7). */
  fields: string[];
}

/** Whether a rule uses the app: its call is app.action or its on app.event. */
export function usesApp(rule: ActiveRule, app: string): boolean {
  return splitAddress(rule.on)[0] === app || splitAddress(rule.call)[0] === app;
}

/** The rule's contract pause at app, if any. */
export function pauseAt(
  state: RuleState | undefined,
  app: string,
): RulePause | undefined {
  return state?.pauses.find((p) => p.cause === "contract" && p.app === app);
}

function lineOf(
  state: RuleState | undefined,
  app: string,
  affected: ReadonlySet<string>,
  rule: string,
): RuleLine {
  const here = pauseAt(state, app);
  if (here)
    return {
      kind: "pausedHere",
      good: here.good ?? "",
      held: state?.held ?? 0,
    };
  const pin = state?.pins.find((p) => p.app === app);
  if (pin)
    return {
      kind: "pinnedHere",
      version: pin.version,
      running: state?.state === "running",
    };
  if (state?.pauses.some((p) => p.cause === "manual"))
    return { kind: "manual" };
  const elsewhere = state?.pauses.find((p) => p.cause === "contract");
  if (elsewhere?.app !== undefined)
    return { kind: "pausedElsewhere", app: elsewhere.app };
  return affected.has(rule) ? { kind: "affected" } : { kind: "compatible" };
}

const BAND: Record<RuleLine["kind"], number> = {
  pausedHere: 0,
  pinnedHere: 1,
  affected: 2,
  manual: 3,
  pausedElsewhere: 3,
  compatible: 3,
};

/**
 * Every active rule that uses app, with its line (ADR-0023 §8): paused at
 * the app first, then pinned at it, then the rest of the comparison's
 * affected, then the others; by id within each. A rule in the comparison's
 * affected that is paused for another reason ranks there too.
 */
export function rulesUsing(
  app: string,
  rules: readonly ActiveRule[],
  states: readonly RuleState[],
  report: CompatReport | undefined,
): RuleUse[] {
  const byId = new Map(states.map((s) => [s.rule, s]));
  const affected = new Set(report?.affected ?? []);
  const fields = new Map<string, Set<string>>();
  for (const f of report?.findings ?? [])
    for (const u of f.rules) {
      const set = fields.get(u.rule) ?? new Set<string>();
      for (const field of u.fields) set.add(field);
      fields.set(u.rule, set);
    }
  const band = (u: RuleUse) =>
    u.line.kind !== "pausedHere" &&
    u.line.kind !== "pinnedHere" &&
    affected.has(u.rule)
      ? BAND.affected
      : BAND[u.line.kind];
  return rules
    .filter((r) => usesApp(r, app))
    .map((r): RuleUse => ({
      rule: r.rule,
      line: lineOf(byId.get(r.rule), app, affected, r.rule),
      fields: [...(fields.get(r.rule) ?? [])].sort(),
    }))
    .sort(
      (a, b) =>
        band(a) - band(b) || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0),
    );
}

/**
 * "Rules affected (2)" when a rule is paused or pinned at the app, or in
 * the comparison's affected; otherwise "Rules using this contract (5)".
 */
export function rulesTitle(
  uses: readonly RuleUse[],
  report: CompatReport | undefined,
): string {
  const affected = new Set(report?.affected ?? []);
  const any = uses.some(
    (u) =>
      u.line.kind === "pausedHere" ||
      u.line.kind === "pinnedHere" ||
      affected.has(u.rule),
  );
  return `${any ? "Rules affected" : "Rules using this contract"} (${String(uses.length)})`;
}

/**
 * The rules paused at the app, by the version each last worked with: one
 * pin button per version, in version order of first appearance by rule id
 * (ADR-0023 §8, spec §7.1).
 */
export function pinGroups(
  uses: readonly RuleUse[],
): { version: string; rules: string[] }[] {
  const out = new Map<string, string[]>();
  for (const u of uses)
    if (u.line.kind === "pausedHere" && u.line.good !== "")
      out.set(u.line.good, [...(out.get(u.line.good) ?? []), u.rule]);
  return [...out].map(([version, rules]) => ({ version, rules }));
}
