// Generated entries × koopla.json → the document and its plan (ADR-0014 §5).
// Pure: it imports no TypeScript and touches no file.
//
// The code owns each schema's shape; koopla.json keeps every other keyword,
// a schema at a gap, and the metadata. So the edits people make survive
// every run, a type changed in code still reaches the file, and running it
// again with the same code finds nothing to change.
import type { JsonObject, JsonValue } from "../kit/index.js";
import { deepEqual, isObject, membersOf } from "./json.js";
import { pointer, pointerOf } from "./pointer.js";

/** What the code says, for the chosen entries a finder found. */
export interface Generated {
  readonly actions: Readonly<Record<string, JsonObject>>;
  readonly events: Readonly<Record<string, JsonObject>>;
  readonly schemas: Readonly<Record<string, JsonObject>>;
  /** Pointers where the code has a gap: the file's schema there wins, whole. */
  readonly gaps: ReadonlySet<string>;
}

export interface MergeInput {
  /** koopla, app, version and transport, for a first run. */
  readonly head: JsonObject;
  readonly generated: Generated;
  /** Every chosen name, entries only in koopla.json included. */
  readonly chosen: {
    readonly actions: ReadonlySet<string>;
    readonly events: ReadonlySet<string>;
  };
  /** The koopla.json already there, checked. */
  readonly file: JsonObject | undefined;
}

export type EntryKind = "action" | "event" | "schema";

/** One thing that changed inside an entry. Paths are dotted, from the entry. */
export type Detail =
  | {
      readonly kind: "adds" | "drops";
      readonly path: string;
      readonly what: string;
    }
  | {
      readonly kind: "type";
      readonly path: string;
      readonly now: string;
      readonly was: string;
    }
  | {
      readonly kind: "required";
      readonly path: string;
      readonly required: boolean;
    }
  | { readonly kind: "any" | "other"; readonly path: string };

export interface Change {
  readonly kind: EntryKind;
  readonly name: string;
  readonly change: "added" | "changed" | "removed";
  /** What changed, for a changed entry. */
  readonly details: readonly Detail[];
  /** For an added schema: the first place that uses it, "get_order.output". */
  readonly usedBy?: string;
}

export interface Merged {
  readonly document: JsonObject;
  /** Added, changed, then removed; actions, events, then schemas. */
  readonly changes: readonly Change[];
  /** Entries that are the same as in koopla.json. */
  readonly unchanged: number;
}

const SECTIONS = [
  ["actions", "action"],
  ["events", "event"],
] as const;

/** Keywords that describe a schema's shape: the code's, always. */
const SHAPE = new Set([
  "type",
  "properties",
  "required",
  "items",
  "prefixItems",
  "additionalProperties",
  "enum",
  "const",
  "anyOf",
  "$ref",
]);
/** An entry's own keywords that hold schemas. */
const ENTRY_SCHEMAS = new Set(["input", "output", "payload"]);

export function merge(input: MergeInput): Merged {
  const { generated, chosen, file } = input;
  const sections: Record<string, JsonObject> = {};
  for (const [section, kind] of SECTIONS) {
    const names = kind === "action" ? chosen.actions : chosen.events;
    sections[section] = mergeEntries(
      section,
      generated[section],
      membersOf(file?.[section]),
      names,
      generated.gaps,
    );
  }
  const schemas = pruneSchemas(
    mergeNamed(generated.schemas, membersOf(file?.["schemas"]), generated.gaps),
    sections,
  );
  const document =
    file === undefined
      ? firstDocument(input.head, sections, schemas)
      : laterDocument(file, sections, schemas);
  const { changes, unchanged } = plan(file, document);
  return { document, changes, unchanged };
}

function firstDocument(
  head: JsonObject,
  sections: Readonly<Record<string, JsonObject>>,
  schemas: JsonObject,
): JsonObject {
  return {
    ...head,
    actions: sections["actions"] ?? {},
    events: sections["events"] ?? {},
    ...(Object.keys(schemas).length > 0 ? { schemas } : {}),
  };
}

/** The file's keys in the file's order; new members go at the end. */
function laterDocument(
  file: JsonObject,
  sections: Readonly<Record<string, JsonObject>>,
  schemas: JsonObject,
): JsonObject {
  const merged: Record<string, JsonValue> = {
    ...sections,
    ...(Object.keys(schemas).length > 0 ? { schemas } : {}),
  };
  const out: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(file)) {
    if (key in merged) out[key] = merged[key] ?? null;
    else if (key !== "schemas") out[key] = value;
  }
  for (const [key, value] of Object.entries(merged)) {
    if (!(key in out)) out[key] = value;
  }
  return out;
}

function mergeEntries(
  section: string,
  generated: Readonly<Record<string, JsonObject>>,
  file: JsonObject,
  chosen: ReadonlySet<string>,
  gaps: ReadonlySet<string>,
): JsonObject {
  const out: Record<string, JsonValue> = {};
  for (const [name, entry] of Object.entries(file)) {
    if (!chosen.has(name)) continue;
    const code = generated[name];
    out[name] =
      code === undefined || !isObject(entry)
        ? entry
        : mergeEntry(code, entry, pointer(section, name), gaps);
  }
  for (const [name, entry] of Object.entries(generated)) {
    if (!(name in out) && chosen.has(name)) out[name] = entry;
  }
  return out;
}

/** An action's or event's own keywords are the file's; its schemas merge. */
function mergeEntry(
  code: JsonObject,
  file: JsonObject,
  at: string,
  gaps: ReadonlySet<string>,
): JsonObject {
  const out: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(file)) {
    out[key] =
      ENTRY_SCHEMAS.has(key) && key in code
        ? mergeSchema(code[key] ?? {}, value, `${at}/${key}`, gaps)
        : value;
  }
  for (const [key, value] of Object.entries(code)) {
    if (!(key in out) && ENTRY_SCHEMAS.has(key)) out[key] = value;
  }
  return out;
}

function mergeNamed(
  generated: Readonly<Record<string, JsonObject>>,
  file: JsonObject,
  gaps: ReadonlySet<string>,
): JsonObject {
  const out: Record<string, JsonValue> = {};
  for (const [name, schema] of Object.entries(file)) {
    const code = generated[name];
    out[name] =
      code === undefined
        ? schema
        : mergeSchema(code, schema, pointer("schemas", name), gaps);
  }
  for (const [name, schema] of Object.entries(generated)) {
    if (!(name in out)) out[name] = schema;
  }
  return out;
}

/**
 * Goes down both schemas together: properties by name, prefixItems and
 * anyOf by position. Shape is the code's; every other keyword is the file's
 * where present. At a gap the file's schema is kept whole.
 */
export function mergeSchema(
  code: JsonValue,
  file: JsonValue | undefined,
  at: string,
  gaps: ReadonlySet<string>,
): JsonValue {
  if (file === undefined) return code;
  if (gaps.has(at)) return file;
  if (!isObject(code) || !isObject(file)) return code;
  const tuple = "prefixItems" in code;
  const shape = (key: string): boolean =>
    SHAPE.has(key) || (tuple && (key === "minItems" || key === "maxItems"));
  const out: Record<string, JsonValue> = {};
  const keys = [
    ...Object.keys(file),
    ...Object.keys(code).filter((key) => !(key in file)),
  ];
  for (const key of keys) {
    if (shape(key)) {
      if (key in code)
        out[key] = mergeShape(
          key,
          code[key] ?? null,
          file[key],
          `${at}/${key}`,
          gaps,
        );
    } else {
      out[key] = key in file ? (file[key] ?? null) : (code[key] ?? null);
    }
  }
  return out;
}

function mergeShape(
  key: string,
  code: JsonValue,
  file: JsonValue | undefined,
  at: string,
  gaps: ReadonlySet<string>,
): JsonValue {
  switch (key) {
    case "properties": {
      if (!isObject(code)) return code;
      const theirs = membersOf(file);
      const out: Record<string, JsonValue> = {};
      const names = [
        ...Object.keys(theirs).filter((name) => name in code),
        ...Object.keys(code).filter((name) => !(name in theirs)),
      ];
      for (const name of names) {
        out[name] = mergeSchema(
          code[name] ?? {},
          theirs[name],
          `${at}/${pointerOf(name)}`,
          gaps,
        );
      }
      return out;
    }
    case "items":
    case "additionalProperties":
      return mergeSchema(code, file, at, gaps);
    case "prefixItems":
    case "anyOf": {
      if (!Array.isArray(code)) return code;
      const theirs = Array.isArray(file) ? (file as JsonValue[]) : [];
      return (code as JsonValue[]).map((member, i) =>
        mergeSchema(member, theirs[i], `${at}/${String(i)}`, gaps),
      );
    }
    case "required":
    case "enum":
      return inFileOrder(code, file);
    default:
      return code;
  }
}

/**
 * A set-like list from the code, in the file's order: the members the file
 * has first, then the new ones. The checker's member order can shift when
 * unrelated code changes, and that must not count as a change.
 */
function inFileOrder(code: JsonValue, file: JsonValue | undefined): JsonValue {
  if (!Array.isArray(code) || !Array.isArray(file)) return code;
  const ours = code as JsonValue[];
  const theirs = file as JsonValue[];
  const has = (list: JsonValue[], value: JsonValue): boolean =>
    list.some((member) => deepEqual(member, value));
  return [
    ...theirs.filter((value) => has(ours, value)),
    ...ours.filter((value) => !has(theirs, value)),
  ];
}

/** Keeps only the named schemas something uses, directly or through others. */
function pruneSchemas(
  schemas: JsonObject,
  sections: Readonly<Record<string, JsonObject>>,
): JsonObject {
  const used = new Set<string>();
  const queue: JsonValue[] = Object.values(sections);
  while (queue.length > 0) {
    const value = queue.pop();
    for (const name of refsIn(value ?? null)) {
      if (used.has(name)) continue;
      used.add(name);
      const schema = schemas[name];
      if (schema !== undefined) queue.push(schema);
    }
  }
  return Object.fromEntries(
    Object.entries(schemas).filter(([name]) => used.has(name)),
  );
}

const REF = /^#\/schemas\/([A-Za-z][A-Za-z0-9_]*)/u;

function refsIn(value: JsonValue): string[] {
  if (Array.isArray(value)) return (value as JsonValue[]).flatMap(refsIn);
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([key, member]) => {
    if (key === "$ref" && typeof member === "string") {
      const name = REF.exec(member)?.[1];
      return name === undefined ? [] : [name];
    }
    return refsIn(member);
  });
}

function plan(
  file: JsonObject | undefined,
  document: JsonObject,
): { changes: Change[]; unchanged: number } {
  const added: Change[] = [];
  const changed: Change[] = [];
  const removed: Change[] = [];
  let unchanged = 0;
  const sections = [...SECTIONS, ["schemas", "schema"] as const];
  for (const [section, kind] of sections) {
    const before = membersOf(file?.[section]);
    const after = membersOf(document[section]);
    for (const [name, entry] of Object.entries(after)) {
      if (!(name in before)) {
        const usedBy =
          kind === "schema" ? firstUser(document, name) : undefined;
        added.push({
          kind,
          name,
          change: "added",
          details: [],
          ...(usedBy === undefined ? {} : { usedBy }),
        });
      } else if (deepEqual(before[name], entry)) {
        unchanged += 1;
      } else {
        changed.push({
          kind,
          name,
          change: "changed",
          details: entryDetails(kind, before[name] ?? null, entry),
        });
      }
    }
    for (const name of Object.keys(before)) {
      if (!(name in after))
        removed.push({ kind, name, change: "removed", details: [] });
    }
  }
  return { changes: [...added, ...changed, ...removed], unchanged };
}

/** "get_order.output": the first action or event that uses a schema. */
function firstUser(document: JsonObject, name: string): string | undefined {
  for (const [section] of SECTIONS) {
    for (const [entryName, entry] of Object.entries(
      membersOf(document[section]),
    )) {
      for (const [key, schema] of Object.entries(membersOf(entry))) {
        if (ENTRY_SCHEMAS.has(key) && refsIn(schema).includes(name))
          return `${entryName}.${key}`;
      }
    }
  }
  for (const [other, schema] of Object.entries(
    membersOf(document["schemas"]),
  )) {
    if (other !== name && refsIn(schema).includes(name)) return other;
  }
  return undefined;
}

function entryDetails(
  kind: EntryKind,
  before: JsonValue,
  after: JsonValue,
): Detail[] {
  if (kind === "schema") return diffSchema(before, after, "");
  if (!isObject(before) || !isObject(after))
    return [{ kind: "other", path: "" }];
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys.flatMap((key) =>
    deepEqual(before[key], after[key])
      ? []
      : ENTRY_SCHEMAS.has(key)
        ? diffSchema(before[key] ?? null, after[key] ?? null, key)
        : [{ kind: "other" as const, path: key }],
  );
}

/** What changed between two schemas, in words a plan can show. */
export function diffSchema(
  before: JsonValue,
  after: JsonValue,
  path: string,
): Detail[] {
  if (deepEqual(before, after)) return [];
  if (!isObject(before) || !isObject(after)) return [{ kind: "other", path }];
  const was = typeLabel(before);
  const now = typeLabel(after);
  if (now === "any") return [{ kind: "any", path }];
  if (was !== now) return [{ kind: "type", path, now, was }];
  const out: Detail[] = [];
  const oldProps = membersOf(before["properties"]);
  const newProps = membersOf(after["properties"]);
  const oldRequired = stringsOf(before["required"]);
  const newRequired = stringsOf(after["required"]);
  for (const name of Object.keys(newProps)) {
    if (!(name in oldProps)) out.push({ kind: "adds", path, what: name });
  }
  for (const name of Object.keys(oldProps)) {
    if (!(name in newProps)) out.push({ kind: "drops", path, what: name });
  }
  for (const name of Object.keys(newProps)) {
    if (!(name in oldProps)) continue;
    const child = join(path, name);
    out.push(
      ...diffSchema(oldProps[name] ?? null, newProps[name] ?? null, child),
    );
    const was = oldRequired.includes(name);
    const is = newRequired.includes(name);
    if (was !== is) out.push({ kind: "required", path: child, required: is });
  }
  const oldValues = valuesOf(before);
  const newValues = valuesOf(after);
  for (const value of newValues) {
    if (!oldValues.some((v) => deepEqual(v, value)))
      out.push({ kind: "adds", path, what: JSON.stringify(value) });
  }
  for (const value of oldValues) {
    if (!newValues.some((v) => deepEqual(v, value)))
      out.push({ kind: "drops", path, what: JSON.stringify(value) });
  }
  if ("items" in after || "items" in before)
    out.push(
      ...diffSchema(before["items"] ?? {}, after["items"] ?? {}, `${path}[]`),
    );
  if (out.length === 0) out.push({ kind: "other", path });
  return out;
}

/** "string", "number|null", "Order" for a $ref, "any" for {}. */
function typeLabel(schema: JsonObject): string {
  const ref = schema["$ref"];
  if (typeof ref === "string") return ref.replace(/^#\/schemas\//u, "");
  const type = schema["type"];
  if (typeof type === "string") return type;
  if (Array.isArray(type))
    return (type as JsonValue[]).filter((t) => typeof t === "string").join("|");
  if ("enum" in schema || "const" in schema) return "enum";
  if ("anyOf" in schema) return "anyOf";
  return Object.keys(schema).length === 0 ? "any" : "schema";
}

function valuesOf(schema: JsonObject): JsonValue[] {
  if (Array.isArray(schema["enum"]))
    return [...(schema["enum"] as JsonValue[])];
  return "const" in schema ? [schema["const"] ?? null] : [];
}

function stringsOf(value: JsonValue | undefined): string[] {
  return Array.isArray(value)
    ? (value as JsonValue[]).filter((v): v is string => typeof v === "string")
    : [];
}

function join(path: string, name: string): string {
  return path === "" ? name : `${path}.${name}`;
}
