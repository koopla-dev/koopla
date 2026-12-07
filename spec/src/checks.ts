import { isObject, pointer, resolve } from "./jsonpointer.js";
import { notPortable } from "./pattern.js";
import { Code, type Problem } from "./problems.js";

// Keywords whose values are subschemas in JSON Schema 2020-12. Other members
// of a schema, such as the names under properties or the values of const and
// enum, are data, so a "$ref" there is not a reference.
const subschemaKeywords = [
  "additionalProperties",
  "contains",
  "contentSchema",
  "else",
  "if",
  "items",
  "not",
  "propertyNames",
  "then",
  "unevaluatedItems",
  "unevaluatedProperties",
];
const subschemaListKeywords = ["allOf", "anyOf", "oneOf", "prefixItems"];
const subschemaMapKeywords = [
  "$defs",
  "definitions",
  "dependencies",
  "dependentSchemas",
  "patternProperties",
  "properties",
];

/** A schema in a manifest and its JSON Pointer. */
export interface Located {
  readonly schema: unknown;
  readonly at: string;
}

/**
 * Runs the three checks of README §5 that JSON Schema can't express. The
 * manifest has already passed manifest.schema.json.
 */
export function manifestChecks(manifest: Record<string, unknown>): Problem[] {
  const problems: Problem[] = [];

  for (const { schema, at } of manifestSchemas(manifest)) {
    walkSchema(schema, at, (sub, subAt) => {
      const ref = sub["$ref"];
      if (typeof ref === "string" && resolveRef(manifest, ref) === undefined) {
        problems.push({
          code: Code.UnresolvedRef,
          at: subAt + "/$ref",
          message: `"${ref}" names no schema in the manifest`,
        });
      }
      problems.push(...patternProblems(sub, subAt));
    });
  }

  for (const [name, action] of sortedEntries(manifest["actions"])) {
    const input = isObject(action) ? action["input"] : undefined;
    if (!isObject(input) || "type" in input) {
      continue; // the schema allows only "object" as the type here
    }
    const ref = input["$ref"];
    const target =
      typeof ref === "string" ? resolveRef(manifest, ref) : undefined;
    if (target === undefined) {
      continue; // reported as unresolved_ref above
    }
    if (!isObject(target) || target["type"] !== "object") {
      problems.push({
        code: Code.InputNotObject,
        at: pointer("actions", name, "input"),
        message: `the input's $ref "${String(ref)}" names a schema without "type": "object"`,
      });
    }
  }

  return problems;
}

/**
 * Runs check 3 on one schema: its pattern and the names under its
 * patternProperties.
 */
function patternProblems(
  schema: Record<string, unknown>,
  at: string,
): Problem[] {
  const problems: Problem[] = [];
  const check = (pattern: string, patternAt: string): void => {
    const message = notPortable(pattern);
    if (message !== undefined) {
      problems.push({ code: Code.PatternNotPortable, at: patternAt, message });
    }
  };
  const pattern = schema["pattern"];
  if (typeof pattern === "string") {
    check(pattern, at + "/pattern");
  }
  for (const [name] of sortedEntries(schema["patternProperties"])) {
    check(name, at + pointer("patternProperties", name));
  }
  return problems;
}

/**
 * Lists the schemas of a manifest that passed its JSON Schema: every action's
 * input and output, every event's payload and every shared schema, in a
 * stable order.
 */
export function manifestSchemas(manifest: Record<string, unknown>): Located[] {
  const out: Located[] = [];
  for (const [name, action] of sortedEntries(manifest["actions"])) {
    const a = isObject(action) ? action : {};
    out.push(
      { schema: a["input"], at: pointer("actions", name, "input") },
      { schema: a["output"], at: pointer("actions", name, "output") },
    );
  }
  for (const [name, event] of sortedEntries(manifest["events"])) {
    const e = isObject(event) ? event : {};
    out.push({ schema: e["payload"], at: pointer("events", name, "payload") });
  }
  for (const [name, schema] of sortedEntries(manifest["schemas"])) {
    out.push({ schema, at: pointer("schemas", name) });
  }
  return out;
}

/**
 * Returns the schema a manifest $ref such as "#/schemas/Invoice" names, or
 * undefined if it names nothing or something that is not a schema.
 */
function resolveRef(manifest: unknown, ref: string): unknown {
  if (!ref.startsWith("#")) {
    return undefined;
  }
  let ptr: string;
  try {
    ptr = decodeURIComponent(ref.slice(1));
  } catch {
    return undefined; // a malformed percent-encoding names nothing
  }
  const target = resolve(manifest, ptr);
  if (
    !target.found ||
    !(isObject(target.value) || typeof target.value === "boolean")
  ) {
    return undefined;
  }
  return target.value;
}

/** Calls visit for schema and every subschema in it. */
function walkSchema(
  schema: unknown,
  at: string,
  visit: (schema: Record<string, unknown>, at: string) => void,
): void {
  if (!isObject(schema)) {
    return; // a boolean schema has no subschemas
  }
  visit(schema, at);
  for (const kw of subschemaKeywords) {
    if (kw in schema) {
      walkSchema(schema[kw], at + pointer(kw), visit);
    }
  }
  for (const kw of subschemaListKeywords) {
    const list = schema[kw];
    if (Array.isArray(list)) {
      list.forEach((sub: unknown, i) => {
        walkSchema(sub, at + pointer(kw, String(i)), visit);
      });
    }
  }
  for (const kw of subschemaMapKeywords) {
    // dependencies also holds lists of names; walkSchema skips them.
    for (const [name, sub] of sortedEntries(schema[kw])) {
      walkSchema(sub, at + pointer(kw, name), visit);
    }
  }
}

function sortedEntries(value: unknown): [string, unknown][] {
  if (!isObject(value)) {
    return [];
  }
  return Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
