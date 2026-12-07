// Where a problem goes on the page (spec §5.1): on its map row, or above
// the table. Pointers point into the rule; a save's point under /rule.
import type { CheckProblem, RulePreview } from "@koopla/spec/types";

/** The field a pointer names: /map/billTo or /input/billTo/…. */
export function fieldOf(at: string): string | undefined {
  const parts = at.split("/").slice(1);
  if ((parts[0] === "map" || parts[0] === "input") && parts[1] !== undefined)
    return parts[1].replaceAll("~1", "/").replaceAll("~0", "~");
  return undefined;
}

/** A save's problems point under /rule; the page's into the rule. */
export function intoRule(problems: readonly CheckProblem[]): CheckProblem[] {
  return problems.map((p) => ({
    ...p,
    at: p.at.startsWith("/rule/") ? p.at.slice("/rule".length) : p.at,
  }));
}

export interface Placed {
  byField: ReadonlyMap<string, CheckProblem[]>;
  /** /map, /on, /call, /retry and anything else not at a field. */
  general: CheckProblem[];
  count: number;
}

/**
 * Every problem of a preview and of the page's own, placed. A problem at
 * /input itself (the input check's required fields, ADR-0004) shows only
 * while no /map problem does: a failed row leaves its field out of the
 * input, so the input check would only repeat the row (spec §5.1).
 */
export function place(
  preview: RulePreview | undefined,
  extra: readonly CheckProblem[],
): Placed {
  const all = [
    ...(preview?.check.problems ?? []),
    ...(preview?.run?.problems ?? []),
    ...extra,
  ];
  const explained = all.some(
    (p) => p.at === "/map" || p.at.startsWith("/map/"),
  );
  const seen = new Set<string>();
  const byField = new Map<string, CheckProblem[]>();
  const general: CheckProblem[] = [];
  for (const p of all) {
    const key = `${p.code} ${p.at}`;
    if (seen.has(key) || (explained && p.at === "/input")) continue;
    seen.add(key);
    const field = fieldOf(p.at);
    if (field === undefined) general.push(p);
    else byField.set(field, [...(byField.get(field) ?? []), p]);
  }
  return { byField, general, count: seen.size };
}

/** "1 problem", "3 problems". */
export function problemCount(n: number): string {
  return `${String(n)} ${n === 1 ? "problem" : "problems"}`;
}
