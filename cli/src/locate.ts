// A pointer → its line and column in a file (ADR-0017 §3, ADR-0021 §7),
// through the source ranges of the parsed YAML or JSON. Pure.
import type { Document, LineCounter, Node } from "yaml";

export interface Position {
  /** 1-based. */
  readonly line: number;
  readonly column: number;
}

/**
 * Where a pointer into a document is: a value's own position, or for a
 * mapping or sequence under a key, the key's line, such as "map:". A pointer
 * to something missing, such as a required key, lands on its closest parent.
 */
export function locate(
  document: Document.Parsed,
  lines: LineCounter,
  pointer: string,
): Position {
  const at = (offset: number): Position => {
    const { line, col } = lines.linePos(offset);
    return { line, column: col };
  };
  let node: unknown = document.contents;
  let key: unknown;
  for (const step of steps(pointer)) {
    const next = child(node, step);
    if (next === undefined) break;
    [node, key] = next;
  }
  if (isCollection(node) && isNode(key)) return at(rangeOf(key)[0]);
  if (isNode(node)) return at(rangeOf(node)[0]);
  return at(0);
}

/** An RFC 6901 pointer's unescaped steps: "/map/a~1b" → ["map", "a/b"]. */
export function steps(pointer: string): string[] {
  if (pointer === "" || pointer === "/") return [];
  return pointer
    .slice(1)
    .split("/")
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
}

interface Pair {
  readonly key: unknown;
  readonly value: unknown;
}

/** A mapping's value for step with its key node, or a sequence's item. */
function child(node: unknown, step: string): [unknown, unknown] | undefined {
  if (!isNode(node) || !("items" in node) || !Array.isArray(node.items))
    return undefined;
  const items = node.items as unknown[];
  if (isPairs(items)) {
    const pair = items.find((p) => scalarText(p.key) === step);
    return pair === undefined ? undefined : [pair.value, pair.key];
  }
  const index = /^(?:0|[1-9]\d*)$/u.test(step) ? Number(step) : -1;
  const item = items[index];
  return item === undefined ? undefined : [item, undefined];
}

function isPairs(items: readonly unknown[]): items is Pair[] {
  return items.every(
    (item) => typeof item === "object" && item !== null && "key" in item,
  );
}

function scalarText(node: unknown): string | undefined {
  if (!isNode(node) || !("value" in node)) return undefined;
  const value = node.value;
  return typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? String(value)
    : undefined;
}

function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    "range" in value &&
    Array.isArray(value.range)
  );
}

function isCollection(value: unknown): boolean {
  return isNode(value) && "items" in value;
}

function rangeOf(node: Node): readonly [number, number, number] {
  return node.range ?? [0, 0, 0];
}
