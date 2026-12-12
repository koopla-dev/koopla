// Edits a rule file's text from one rule document to another (ADR-0026 §3),
// keeping everything the change doesn't touch: comments, blank lines, key
// order, quoting, spacing, line endings and the final newline. YAML goes
// through `yaml`'s document API, a changed sequence item by item, JSON
// through its parsed object; then only the lines the edit changed replace
// the original's. Pure.
import type { Document, YAMLSeq } from "yaml";
import type { JsonObject, JsonValue } from "../kit/index.js";
import { diffRules, type Change } from "./diff.js";

type Yaml = typeof import("yaml");

/**
 * The file's text with the document changed from before to after: every
 * path diffRules finds is set or deleted. A path the edit empties is
 * removed up to where after has nothing.
 */
export function editRule(
  yaml: Yaml,
  text: string,
  format: "yaml" | "json",
  before: JsonObject,
  after: JsonObject,
): string {
  const crlf = text.includes("\r\n");
  const original = crlf ? text.replaceAll("\r\n", "\n") : text;
  const changes = diffRules(before, after);
  const [plain, edited] =
    format === "json"
      ? editJson(original, changes, after)
      : editYaml(yaml, original, changes, after);
  const merged = mergeLines(original, plain, edited);
  // The merge keeps the original's lines: if they read differently from
  // the serialiser's, its whole text is written instead.
  let out = sameDocument(read(yaml, merged, format), read(yaml, edited, format))
    ? merged
    : edited;
  if (!original.endsWith("\n") && out.endsWith("\n")) out = out.slice(0, -1);
  return crlf ? out.replaceAll("\n", "\r\n") : out;
}

/** A new rule's file: YAML 1.2 as the dashboard writes it, or JSON. */
export function newRuleText(
  yaml: Yaml,
  format: "yaml" | "json",
  document: JsonObject,
): string {
  return format === "json"
    ? `${JSON.stringify(document, null, 2)}\n`
    : yaml.stringify(document, { version: "1.2", lineWidth: 0 });
}

/** A file's text as a document, read as rules/read.ts reads it. */
function read(yaml: Yaml, text: string, format: "yaml" | "json"): JsonValue {
  try {
    return (
      format === "json"
        ? JSON.parse(text)
        : yaml.parse(text, { version: "1.2", schema: "core" })
    ) as JsonValue;
  } catch {
    return null;
  }
}

/** Whether two documents are equal, whatever their key order. */
export function sameDocument(a: JsonValue, b: JsonValue): boolean {
  return diffRules(a, b).length === 0;
}

/** The file serialised as it is, and as edited: [plain, edited]. */
function editYaml(
  yaml: Yaml,
  text: string,
  changes: readonly Change[],
  after: JsonObject,
): [string, string] {
  const parse = (): Document =>
    yaml.parseDocument(text, { version: "1.2", schema: "core" });
  const options = { lineWidth: 0 } as const;
  const doc = parse();
  editIn(yaml, doc, doc, changes, after);
  return [parse().toString(options), doc.toString(options)];
}

/** Where editIn edits: the document, or a map in it. */
type Target = Pick<Document, "getIn" | "setIn" | "deleteIn">;

/**
 * Makes each change in target, whose value becomes after. A sequence
 * changed into another is edited item by item.
 */
function editIn(
  yaml: Yaml,
  doc: Document,
  target: Target,
  changes: readonly Change[],
  after: JsonValue,
): void {
  for (const change of changes) {
    const path = segments(change.at);
    const node: unknown = target.getIn(path, true);
    if (
      yaml.isSeq(node) &&
      Array.isArray(change.before) &&
      Array.isArray(change.after)
    )
      editSeq(yaml, doc, node, change.before, change.after);
    else if (change.after === undefined) target.deleteIn(emptied(path, after));
    else target.setIn(path, change.after);
  }
}

/**
 * Edits a sequence from before to after item by item, so the items the
 * change keeps stay the file's nodes, with their comments. A changed item
 * keeps its node, as a map entry does, when it was and stays a scalar, or
 * was and stays a map, which is then edited the same way; any other
 * changed or added item is a new node.
 */
function editSeq(
  yaml: Yaml,
  doc: Document,
  seq: YAMLSeq,
  before: readonly JsonValue[],
  after: readonly JsonValue[],
): void {
  const items: unknown[] = [];
  let run: Step[] = [];
  // A changed item is a drop and an add in one run: they pair in order.
  const flush = (): void => {
    const dropped = run.flatMap((s) => (s.kind === "drop" ? [s.from] : []));
    for (const s of run) {
      if (s.kind !== "add") continue;
      const from = dropped.shift();
      items.push(
        from === undefined
          ? doc.createNode(after[s.to] ?? null)
          : changedItem(
              yaml,
              doc,
              seq.items[from],
              before[from] ?? null,
              after[s.to] ?? null,
            ),
      );
    }
    run = [];
  };
  for (const step of lcsDiff(before, after, sameDocument)) {
    if (step.kind !== "same") {
      run.push(step);
      continue;
    }
    flush();
    items.push(seq.items[step.from]);
  }
  flush();
  seq.items = items;
}

/** An item's node changed from was to value: the same node where it can be. */
function changedItem(
  yaml: Yaml,
  doc: Document,
  node: unknown,
  was: JsonValue,
  value: JsonValue,
): unknown {
  if (yaml.isScalar(node) && !isCollection(value)) {
    node.value = value;
    return node;
  }
  if (yaml.isMap(node) && isMap(was) && isMap(value)) {
    editIn(yaml, doc, node, diffRules(was, value), value);
    return node;
  }
  return doc.createNode(value);
}

function isCollection(value: JsonValue): boolean {
  return typeof value === "object" && value !== null;
}

function isMap(value: JsonValue): value is JsonObject {
  return isCollection(value) && !Array.isArray(value);
}

function editJson(
  text: string,
  changes: readonly Change[],
  after: JsonObject,
): [string, string] {
  const parsed = JSON.parse(text) as JsonObject;
  const doc = structuredClone(parsed) as Record<string, JsonValue>;
  for (const change of changes) {
    const path = segments(change.at);
    if (change.after === undefined) removeIn(doc, emptied(path, after));
    else setIn(doc, path, change.after);
  }
  const shown = (value: JsonValue) => `${JSON.stringify(value, null, 2)}\n`;
  return [shown(parsed), shown(doc)];
}

/**
 * Where a removal starts: the shortest part of path that after has
 * nothing at, so a map the draft dropped goes whole, not left empty.
 */
function emptied(path: readonly string[], after: JsonValue): string[] {
  for (let n = 1; n < path.length; n++)
    if (valueAt(after, path.slice(0, n)) === undefined) return path.slice(0, n);
  return [...path];
}

function valueAt(
  value: JsonValue | undefined,
  path: readonly string[],
): JsonValue | undefined {
  let at = value;
  for (const key of path) {
    if (typeof at !== "object" || at === null || Array.isArray(at))
      return undefined;
    at = (at as Readonly<Record<string, JsonValue>>)[key];
  }
  return at;
}

/** Sets a value in place, or appends its key: the file's order stays. */
function setIn(
  doc: Record<string, JsonValue>,
  path: readonly string[],
  value: JsonValue,
): void {
  let at = doc;
  for (const key of path.slice(0, -1)) {
    const next = at[key];
    if (typeof next !== "object" || next === null || Array.isArray(next))
      at[key] = {};
    at = at[key] as Record<string, JsonValue>;
  }
  const last = path.at(-1);
  if (last !== undefined) at[last] = value;
}

function removeIn(
  doc: Record<string, JsonValue>,
  path: readonly string[],
): void {
  const parent = valueAt(doc, path.slice(0, -1));
  const last = path.at(-1);
  if (typeof parent === "object" && parent !== null && last !== undefined)
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a key of a rule document, from the diff
    delete (parent as Record<string, JsonValue>)[last];
}

/** An RFC 6901 pointer's keys: /map/bill~1to → ["map", "bill/to"]. */
function segments(pointer: string): string[] {
  return pointer
    .slice(1)
    .split("/")
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/**
 * The original text with the edit's lines. plain is the original as the
 * serialiser writes it, and edited the same after the edit. The original's
 * lines are matched to plain's, whitespace aside, so every line the edit
 * kept is the original's, byte for byte: its spacing and comments stay.
 * Lines the edit changed or added come from edited. A line only the
 * original has stays where it was; one only plain has, such as a blank
 * line the serialiser adds, is left out.
 */
export function mergeLines(
  original: string,
  plain: string,
  edited: string,
): string {
  const was = original.split("\n");
  const from = plain.split("\n");
  const to = edited.split("\n");
  const matched = new Map<number, number>();
  let k = 0;
  for (const step of lcsDiff(from.map(squeezed), was.map(squeezed))) {
    if (step.kind === "same") matched.set(step.from, k++);
    else if (step.kind === "add") k++;
  }
  const out: string[] = [];
  let next = 0;
  const upTo = (line: number): void => {
    out.push(...was.slice(next, line));
    next = line + 1;
  };
  for (const step of lcsDiff(from, to)) {
    if (step.kind === "add") {
      out.push(to[step.to] ?? "");
      continue;
    }
    const line = matched.get(step.from);
    if (line === undefined) continue;
    upTo(line);
    if (step.kind === "same") out.push(was[line] ?? "");
  }
  out.push(...was.slice(next));
  return out.join("\n");
}

/** A line with its runs of whitespace as one space, for matching. */
function squeezed(line: string): string {
  return line.replace(/\s+/gu, " ").trimEnd();
}

type Step =
  | { readonly kind: "same"; readonly from: number }
  | { readonly kind: "add"; readonly to: number }
  | { readonly kind: "drop"; readonly from: number };

/**
 * A diff of lines, or of a sequence's items, by longest common
 * subsequence: rule files and their sequences are short.
 */
function lcsDiff<T>(
  a: readonly T[],
  b: readonly T[],
  same: (x: T, y: T) => boolean = Object.is,
): Step[] {
  const n = a.length;
  const m = b.length;
  // lcs[i * (m + 1) + j]: the longest common run of a[i..] and b[j..].
  const lcs = new Array<number>((n + 1) * (m + 1)).fill(0);
  const at = (i: number, j: number): number => lcs[i * (m + 1) + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i * (m + 1) + j] = same(a[i] as T, b[j] as T)
        ? at(i + 1, j + 1) + 1
        : Math.max(at(i + 1, j), at(i, j + 1));
  const steps: Step[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && same(a[i] as T, b[j] as T)) {
      steps.push({ kind: "same", from: i });
      i++;
      j++;
    } else if (j < m && (i >= n || at(i, j + 1) >= at(i + 1, j))) {
      steps.push({ kind: "add", to: j });
      j++;
    } else {
      steps.push({ kind: "drop", from: i });
      i++;
    }
  }
  return steps;
}
