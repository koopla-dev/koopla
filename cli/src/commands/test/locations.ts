// Each finding → where someone would edit it in koopla.json (ADR-0021 §7).
// The finding's at and path are walked through properties, schema-valued
// items and local $refs into schemas, so a change in a shared schema points
// at the property in schemas. Anything not in the document lands on its
// closest parent. Pure.
import { isAbsolute, relative, sep } from "node:path";
import type { JsonObject, JsonValue } from "../../kit/index.js";
import { pointer, valueAt } from "../../manifest/index.js";

/** At most this many $refs are followed in a row, so a cycle ends. */
const MAX_REFS = 32;

/** The pointer into koopla.json that a finding's at and path name. */
export function pointerOf(
  document: JsonValue,
  at: string,
  path: readonly string[],
): string {
  let here = at;
  for (const name of path) {
    const next = member(document, here, name);
    if (next === undefined) break;
    here = next;
  }
  return here;
}

/** The pointer to a field of the schema at here, or undefined. */
function member(
  document: JsonValue,
  here: string,
  name: string,
): string | undefined {
  const schema = resolved(document, here);
  if (schema === undefined) return undefined;
  const direct = property(document, schema, name);
  if (direct !== undefined) return direct;
  // Steps into arrays are implicit (ADR-0020 §2): lines.qty is qty in each
  // item of lines.
  const items = resolved(document, `${schema}/items`);
  return items === undefined ? undefined : property(document, items, name);
}

function property(
  document: JsonValue,
  schema: string,
  name: string,
): string | undefined {
  const at = `${schema}${pointer("properties", name)}`;
  return valueAt(document, at) === undefined ? undefined : at;
}

/**
 * The pointer of the schema at here, after its local $refs: an object
 * schema, or undefined when there is none.
 */
function resolved(document: JsonValue, here: string): string | undefined {
  let at = here;
  for (let n = 0; n < MAX_REFS; n++) {
    const schema = valueAt(document, at);
    if (!isObject(schema)) return undefined;
    const ref = schema["$ref"];
    if (typeof ref !== "string" || !ref.startsWith("#")) return at;
    const target = decodeURIComponent(ref.slice(1));
    if (valueAt(document, target) === undefined) return at;
    at = target;
  }
  return at;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * koopla.json's path as annotations and --json name it: relative to
 * GITHUB_WORKSPACE when that is set and holds it, so an app in apps/budget/
 * annotates apps/budget/koopla.json, otherwise relative to the current
 * folder. Always with /.
 */
export function fileOf(
  file: string,
  cwd: string,
  workspace: string | undefined,
): string {
  const absolute = `${cwd}${sep}${file}`;
  if (workspace !== undefined && workspace !== "") {
    const inside = relative(workspace, absolute);
    if (inside !== "" && !inside.startsWith("..") && !isAbsolute(inside))
      return inside.split(sep).join("/");
  }
  return file;
}
