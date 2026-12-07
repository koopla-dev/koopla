// What changed between two rule documents (ADR-0017 §5): a structural
// diff, ordered on, call, map, retry, then the rest. Pure.
import type { JsonValue } from "../kit/index.js";

/** One change: a value added (no before), removed (no after) or changed. */
export interface Change {
  /** An RFC 6901 pointer into the rule: /retry/attempts. */
  readonly at: string;
  readonly before?: JsonValue;
  readonly after?: JsonValue;
}

const ORDER = ["on", "call", "map", "retry"];

export function diffRules(before: JsonValue, after: JsonValue): Change[] {
  const out: Change[] = [];
  walk("", before, after, out, true);
  return out;
}

function walk(
  at: string,
  before: JsonValue | undefined,
  after: JsonValue | undefined,
  out: Change[],
  top = false,
): void {
  const nested =
    (before !== undefined || after !== undefined) &&
    (before === undefined || isObject(before)) &&
    (after === undefined || isObject(after));
  if (nested) {
    const a = (before ?? {}) as Readonly<Record<string, JsonValue>>;
    const b = (after ?? {}) as Readonly<Record<string, JsonValue>>;
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(
      top ? byRuleOrder : undefined,
    );
    for (const key of keys) walk(`${at}/${escape(key)}`, a[key], b[key], out);
    return;
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  out.push({
    at,
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
  });
}

function byRuleOrder(a: string, b: string): number {
  const rank = (key: string): number => {
    const i = ORDER.indexOf(key);
    return i === -1 ? ORDER.length : i;
  };
  return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
}

function isObject(value: JsonValue): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escape(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}
