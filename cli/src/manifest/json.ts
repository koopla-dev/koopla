// Small helpers for plain JSON values.
import type { JsonObject, JsonValue } from "../kit/index.js";

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Equal as parsed JSON: key order doesn't count, array order does. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && deepEqual(a[key], b[key]))
    );
  }
  return false;
}

/** The value at an RFC 6901 pointer, or undefined. */
export function valueAt(
  doc: JsonValue,
  pointer: string,
): JsonValue | undefined {
  if (pointer === "") return doc;
  let current: JsonValue | undefined = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const token = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(current))
      current = (current as JsonValue[])[Number(token)];
    else if (isObject(current)) current = current[token];
    else return undefined;
  }
  return current;
}

/** The members of an object value, or none. */
export function membersOf(value: JsonValue | undefined): JsonObject {
  return isObject(value) ? value : {};
}
