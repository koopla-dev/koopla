import type { CompatFinding } from "@koopla/spec/types";
import type { GroupKind, ManifestDoc, SchemaPart } from "./changes.js";

/**
 * The schema diff (ADR-0023 §7), in three pure steps: resolve a part's
 * schema with its $refs inlined, diff two of them structurally into rows
 * for a side-by-side view, and annotate each changed line with the effect
 * of the findings that cover it.
 */

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [k: string]: Json };

type JsonObject = Readonly<Record<string, Json>>;

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Each side inlines at most this many schema objects (ADR-0023 §7.1). */
export const INLINE_BUDGET = 2_000;

export interface Resolved {
  schema: Json;
  /** Inlining stopped at the budget: deeper $refs show as written. */
  cut: boolean;
}

/**
 * One part of an action or event with every $ref into #/schemas/ replaced
 * by what it points to (ADR-0023 §7.1). A $ref already being replaced
 * further up the same path stays as written: that is a loop. Undefined when
 * the version has no such action, event or part.
 */
export function partSchema(
  doc: ManifestDoc,
  kind: GroupKind,
  name: string,
  part: SchemaPart,
): Resolved | undefined {
  const map = doc[kind === "action" ? "actions" : "events"] as Json | undefined;
  const group = isObject(map) ? map[name] : undefined;
  const schema = isObject(group) ? group[part] : undefined;
  if (schema === undefined) return undefined;
  const state = { used: 0, cut: false };
  return {
    schema: inline(doc as JsonObject, schema, "schema", [], state),
    cut: state.cut,
  };
}

/** What a value is, for walking it: a schema, a map of schemas, or data. */
type Mode = "schema" | "map" | "schemas" | "data";

/** Keywords whose value is a map of names to schemas. */
const MAP_KEYWORDS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
]);
/** Keywords whose value is one schema. */
const SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "items",
  "additionalProperties",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
  "unevaluatedItems",
  "unevaluatedProperties",
]);
/** Keywords whose value is an array of schemas. */
const SCHEMAS_KEYWORDS: ReadonlySet<string> = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
]);

function childMode(mode: Mode, key: string): Mode {
  switch (mode) {
    case "schema":
      if (MAP_KEYWORDS.has(key)) return "map";
      if (SCHEMA_KEYWORDS.has(key)) return "schema";
      if (SCHEMAS_KEYWORDS.has(key)) return "schemas";
      return "data";
    case "map":
    case "schemas":
      return "schema";
    case "data":
      return "data";
  }
}

function inline(
  doc: JsonObject,
  node: Json,
  mode: Mode,
  stack: readonly string[],
  state: { used: number; cut: boolean },
): Json {
  if (Array.isArray(node))
    return node.map((v: Json) =>
      inline(doc, v, childMode(mode, ""), stack, state),
    );
  if (!isObject(node)) return node;
  state.used++;
  const ref = node["$ref"];
  if (
    mode === "schema" &&
    typeof ref === "string" &&
    ref.startsWith("#/schemas/")
  ) {
    if (stack.includes(ref)) return node;
    if (state.used > INLINE_BUDGET) {
      state.cut = true;
      return node;
    }
    const target = pointer(doc, ref);
    if (target !== undefined) {
      const resolved = inline(doc, target, "schema", [...stack, ref], state);
      const siblings = Object.entries(node).filter(([k]) => k !== "$ref");
      if (siblings.length === 0) return resolved;
      // Siblings of a $ref, usually annotations, apply beside it.
      if (isObject(resolved))
        return {
          ...resolved,
          ...inlineMembers(
            doc,
            Object.fromEntries(siblings),
            mode,
            stack,
            state,
          ),
        };
    }
  }
  return inlineMembers(doc, node, mode, stack, state);
}

function inlineMembers(
  doc: JsonObject,
  node: JsonObject,
  mode: Mode,
  stack: readonly string[],
  state: { used: number; cut: boolean },
): JsonObject {
  return Object.fromEntries(
    Object.entries(node).map(([k, v]) => [
      k,
      inline(doc, v, childMode(mode, k), stack, state),
    ]),
  );
}

/** "#/schemas/Money/$defs/Code" → the value it names in doc (RFC 6901). */
function pointer(doc: JsonObject, ref: string): Json | undefined {
  let at: Json | undefined = doc;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(at)) at = (at as readonly Json[])[Number(key)];
    else if (isObject(at)) at = at[key];
    else return undefined;
  }
  return at;
}

/** One printed line of one side (ADR-0023 §7.2). */
export interface Line {
  /** One line of pretty-printed JSON, with its indent. */
  text: string;
  depth: number;
  /** The value path this line belongs to (ADR-0020 §2's Path). */
  path: readonly string[];
  /** The keyword of the node at path that holds this line, if any. */
  keyword?: string | undefined;
  /** For a line of a member only one side has: the path that member starts at. */
  subtree?: readonly string[] | undefined;
  change: "removed" | "added" | "changed" | null;
  effect?: "breaking" | "safe" | undefined;
}

export interface Row {
  /** The from version's line. */
  left: Line | null;
  /** The to version's line. */
  right: Line | null;
}

/** Where a value is printed, and what it means there. */
interface Ctx {
  /** "\"amount\": " for a member, "" for an array item or the root. */
  label: string;
  depth: number;
  path: readonly string[];
  keyword: string | undefined;
  mode: Mode;
  /** Inside a keyword compat compares whole: paths stop growing. */
  whole: boolean;
  /** Whether the value is the last of its parent on each side: no comma. */
  lastLeft: boolean;
  lastRight: boolean;
  subtree: readonly string[] | undefined;
}

/** Keywords compat compares whole, as canonical JSON (ADR-0020 §3.3). */
const WHOLE: ReadonlySet<string> = new Set([
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "dependentRequired",
  "dependentSchemas",
  "prefixItems",
  "contains",
  "minContains",
  "maxContains",
  "patternProperties",
  "propertyNames",
  "unevaluatedProperties",
  "unevaluatedItems",
  // Reached only through $ref, which is inlined: never compared here.
  "$defs",
  "definitions",
]);

/**
 * Keywords compat ignores (ADR-0020 §3.3): a change to them is drawn
 * neutral, never breaking or safe.
 */
const IGNORED: ReadonlySet<string> = new Set([
  "title",
  "description",
  "examples",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
  "$comment",
  "format",
  "contentEncoding",
  "contentMediaType",
  "contentSchema",
  "$defs",
  "definitions",
]);

/** A small object of scalars prints on one line, as the board's { "type": "string" }. */
const INLINE_MEMBERS = 3;
const INLINE_WIDTH = 60;

/** The value on one line, or undefined when it needs more. */
function oneLine(v: Json): string | undefined {
  if (!Array.isArray(v) && !isObject(v)) return JSON.stringify(v);
  if (Array.isArray(v)) {
    const items = v as readonly Json[];
    if (items.some((x) => Array.isArray(x) || isObject(x))) return undefined;
    return `[${items.map((x) => JSON.stringify(x)).join(", ")}]`;
  }
  const entries = Object.entries(v);
  if (entries.length === 0) return "{}";
  if (
    entries.length > INLINE_MEMBERS ||
    entries.some(([, x]) => Array.isArray(x) || isObject(x))
  )
    return undefined;
  const text = `{ ${sortKeys(
    entries.map(([k]) => k),
    "schema",
  )
    .map((k) => `${JSON.stringify(k)}: ${JSON.stringify(v[k])}`)
    .join(", ")} }`;
  return text.length <= INLINE_WIDTH ? text : undefined;
}

/** $ref, type, then the rest by name in a schema; by name elsewhere. */
function sortKeys(keys: readonly string[], mode: Mode): string[] {
  const rank = (k: string) =>
    mode === "schema" ? (k === "$ref" ? 0 : k === "type" ? 1 : 2) : 2;
  return [...keys].sort(
    (a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0),
  );
}

function equal(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return (
      a.length === b.length &&
      (a as readonly Json[]).every((x, i) =>
        equal(x, (b as readonly Json[])[i]),
      )
    );
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a);
    return (
      ka.length === Object.keys(b).length &&
      ka.every((k) => k in b && equal(a[k], b[k]))
    );
  }
  return false;
}

type Side = "left" | "right";

/**
 * Walks both resolved schemas together into aligned rows (ADR-0023 §7.2).
 * Objects line up by member name, arrays of schemas by index; a member on
 * one side only is removed or added with everything under it, and a scalar
 * that differs is one changed row. Undefined is a side that doesn't exist.
 */
export function diffSchemas(
  before: Json | undefined,
  after: Json | undefined,
): Row[] {
  const rows: Row[] = [];
  emit(before, after, rootCtx(), rows);
  return rows;
}

const rootCtx = (): Ctx => ({
  label: "",
  depth: 0,
  path: [],
  keyword: undefined,
  mode: "schema",
  whole: false,
  lastLeft: true,
  lastRight: true,
  subtree: undefined,
});

function emit(b: Json | undefined, a: Json | undefined, c: Ctx, out: Row[]) {
  if (b === undefined && a === undefined) return;
  if (b === undefined || a === undefined) {
    const side: Side = b === undefined ? "right" : "left";
    const v = (b ?? a) as Json;
    const own: Ctx = { ...c, subtree: c.subtree ?? c.path };
    for (const l of print(v, own, side, side === "left" ? "removed" : "added"))
      out.push(
        side === "left" ? { left: l, right: null } : { left: null, right: l },
      );
    return;
  }
  const lb = oneLine(b);
  const la = oneLine(a);
  if (lb !== undefined && la !== undefined) {
    const change = equal(b, a) ? null : "changed";
    out.push({
      left: line(`${c.label}${lb}`, c, "left", change),
      right: line(`${c.label}${la}`, c, "right", change),
    });
    return;
  }
  if (isObject(b) && isObject(a)) {
    out.push({
      left: line(`${c.label}{`, c, "left", null, false),
      right: line(`${c.label}{`, c, "right", null, false),
    });
    const keys = sortKeys(
      [...new Set([...Object.keys(b), ...Object.keys(a)])],
      c.mode,
    );
    const lastOf = (o: JsonObject) => keys.filter((k) => k in o).at(-1);
    const lastB = lastOf(b);
    const lastA = lastOf(a);
    for (const k of keys)
      emit(
        b[k],
        a[k],
        memberCtx(c, k, b[k], a[k], k === lastB, k === lastA),
        out,
      );
    out.push({
      left: line("}", c, "left", null),
      right: line("}", c, "right", null),
    });
    return;
  }
  if (Array.isArray(b) && Array.isArray(a)) {
    const xb = b as readonly Json[];
    const xa = a as readonly Json[];
    out.push({
      left: line(`${c.label}[`, c, "left", null, false),
      right: line(`${c.label}[`, c, "right", null, false),
    });
    for (let i = 0; i < Math.max(xb.length, xa.length); i++)
      emit(
        xb[i],
        xa[i],
        itemCtx(c, i === xb.length - 1, i === xa.length - 1),
        out,
      );
    out.push({
      left: line("]", c, "left", null),
      right: line("]", c, "right", null),
    });
    return;
  }
  // Different shapes: the old value removed and the new one added, side by side.
  const removed = print(
    b,
    { ...c, subtree: c.subtree ?? c.path },
    "left",
    "removed",
  );
  const added = print(
    a,
    { ...c, subtree: c.subtree ?? c.path },
    "right",
    "added",
  );
  for (let i = 0; i < Math.max(removed.length, added.length); i++)
    out.push({ left: removed[i] ?? null, right: added[i] ?? null });
}

/** One side's lines of a value that only that side has. */
function print(
  v: Json,
  c: Ctx,
  side: Side,
  change: "removed" | "added",
): Line[] {
  const rows: Row[] = [];
  emit(v, v, c, rows);
  return rows.flatMap((r) => {
    const l = r[side];
    return l === null ? [] : [{ ...l, change }];
  });
}

function line(
  body: string,
  c: Ctx,
  side: Side,
  change: Line["change"],
  close = true,
): Line {
  const last = side === "left" ? c.lastLeft : c.lastRight;
  return {
    text: `${"  ".repeat(c.depth)}${body}${close && !last ? "," : ""}`,
    depth: c.depth,
    path: c.path,
    keyword: c.keyword,
    subtree: c.subtree,
    change,
  };
}

/** The context of member k of an object printed in c (ADR-0023 §7.2). */
function memberCtx(
  c: Ctx,
  k: string,
  b: Json | undefined,
  a: Json | undefined,
  lastLeft: boolean,
  lastRight: boolean,
): Ctx {
  const base = {
    label: `${JSON.stringify(k)}: `,
    depth: c.depth + 1,
    lastLeft,
    lastRight,
    subtree: c.subtree,
  };
  switch (c.mode) {
    case "schema": {
      const whole =
        c.whole ||
        WHOLE.has(k) ||
        (k === "additionalProperties" && (isObject(b) || isObject(a)));
      return {
        ...base,
        path: c.path,
        keyword: c.whole ? c.keyword : k,
        mode: childMode("schema", k),
        whole,
      };
    }
    case "map": {
      // Each properties member adds its name; inside a whole keyword, nothing does.
      const grows = !c.whole && c.keyword === "properties";
      return {
        ...base,
        path: grows ? [...c.path, k] : c.path,
        keyword: grows ? undefined : c.keyword,
        mode: "schema",
        whole: c.whole,
      };
    }
    case "schemas":
    case "data":
      return {
        ...base,
        path: c.path,
        keyword: c.keyword,
        mode: "data",
        whole: c.whole,
      };
  }
}

/** The context of an array item: items and allOf branches add nothing to the path. */
function itemCtx(c: Ctx, lastLeft: boolean, lastRight: boolean): Ctx {
  return {
    label: "",
    depth: c.depth + 1,
    path: c.path,
    keyword: c.mode === "schemas" && !c.whole ? undefined : c.keyword,
    mode: childMode(c.mode, ""),
    whole: c.whole,
    lastLeft,
    lastRight,
    subtree: c.subtree,
  };
}

const startsWith = (path: readonly string[], prefix: readonly string[]) =>
  prefix.length <= path.length && prefix.every((m, i) => path[i] === m);

const WHOLE_GROUP: ReadonlySet<CompatFinding["code"]> = new Set([
  "action_added",
  "action_removed",
  "event_added",
  "event_removed",
]);
const REQUIRED_LINE: ReadonlySet<CompatFinding["code"]> = new Set([
  "required_added",
  "required_removed",
  "field_added",
  "field_removed",
]);

/** Whether a finding covers a changed line (ADR-0023 §7.3's table). */
function covers(f: CompatFinding, l: Line): boolean {
  if (WHOLE_GROUP.has(f.code)) return true;
  if (f.code === "schema_changed" && startsWith(l.path, f.path)) return true;
  if (l.keyword === "required")
    return (
      REQUIRED_LINE.has(f.code) &&
      f.path.length === l.path.length + 1 &&
      startsWith(f.path, l.path)
    );
  if (l.subtree !== undefined)
    return (
      (startsWith(l.path, f.path) && f.path.length >= l.subtree.length) ||
      startsWith(f.path, l.path)
    );
  return (
    f.code !== "required_added" &&
    f.code !== "required_removed" &&
    f.path.length === l.path.length &&
    startsWith(l.path, f.path)
  );
}

/**
 * Gives each changed line the effect of the findings that cover it,
 * breaking winning (ADR-0023 §7.3). findings are the part's and the whole
 * group's. A changed line no finding covers, such as a description, has no
 * effect and is drawn neutral.
 */
export function annotate(
  rows: readonly Row[],
  findings: readonly CompatFinding[],
): Row[] {
  const effectOf = (l: Line | null): Line | null => {
    if (l === null) return null;
    if (l.change === null) return l;
    if (l.keyword !== undefined && IGNORED.has(l.keyword))
      return { ...l, effect: undefined };
    const hits = findings.filter((f) => covers(f, l));
    const effect = hits.some((f) => f.effect === "breaking")
      ? "breaking"
      : hits.length > 0
        ? "safe"
        : undefined;
    return { ...l, effect };
  };
  return rows.map((r) => ({
    left: effectOf(r.left),
    right: effectOf(r.right),
  }));
}

/** The first row a finding annotates, for "show in the diff" (spec §5.5). */
export function rowOf(rows: readonly Row[], f: CompatFinding): number {
  return rows.findIndex((r) =>
    [r.left, r.right].some(
      (l) => l !== null && covers(f, l) && l.change !== null,
    ),
  );
}

/** Whether a row changed, and with what effect. */
export function rowChange(r: Row): { changed: boolean; breaking: boolean } {
  const lines = [r.left, r.right].filter((l): l is Line => l !== null);
  return {
    changed: lines.some((l) => l.change !== null),
    breaking: lines.some((l) => l.effect === "breaking"),
  };
}

/** Rows shown in a run, or a run folded into one row (spec §6.3). */
export type Segment =
  | { kind: "rows"; start: number; rows: readonly Row[] }
  | { kind: "fold"; start: number; end: number };

/** Rows of context above and below each change (spec §6.3). */
export const CONTEXT = 3;
/** The shortest run that folds. */
export const MIN_FOLD = 4;

/**
 * Splits rows into shown runs and folded ones: unchanged rows more than
 * CONTEXT away from a change fold when MIN_FOLD or more are together.
 * Breaking only treats safe and neutral rows as unchanged (spec §6.3).
 */
export function foldRows(
  rows: readonly Row[],
  breakingOnly: boolean,
): Segment[] {
  const marks = rows.map((r) => {
    const c = rowChange(r);
    return breakingOnly ? c.breaking : c.changed;
  });
  const near = rows.map((_, i) => {
    for (let d = -CONTEXT; d <= CONTEXT; d++) if (marks[i + d]) return true;
    return false;
  });
  const out: Segment[] = [];
  let i = 0;
  while (i < rows.length) {
    let j = i;
    const keep = near[i];
    while (j < rows.length && near[j] === keep) j++;
    if (!keep && j - i >= MIN_FOLD)
      out.push({ kind: "fold", start: i, end: j });
    else {
      const last = out.at(-1);
      if (last?.kind === "rows")
        out[out.length - 1] = { ...last, rows: rows.slice(last.start, j) };
      else out.push({ kind: "rows", start: i, rows: rows.slice(i, j) });
    }
    i = j;
  }
  return out;
}

/** One line of the unified column below wide (spec §6.7). */
export interface UnifiedLine {
  line: Line;
  /** from: the from version's line; to: the to version's; both: unchanged. */
  side: "from" | "to" | "both";
}

/** A row as the unified column shows it: its from line, then its to line. */
export function unified(r: Row): UnifiedLine[] {
  if (!rowChange(r).changed) {
    const l = r.right ?? r.left;
    return l ? [{ line: l, side: "both" }] : [];
  }
  const out: UnifiedLine[] = [];
  if (r.left) out.push({ line: r.left, side: "from" });
  if (r.right) out.push({ line: r.right, side: "to" });
  return out;
}
