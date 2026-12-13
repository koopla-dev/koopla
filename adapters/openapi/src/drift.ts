/**
 * Whether koopla.json still says what the upstream's document says
 * (ADR-0037 §7). Pure.
 *
 * @module
 */
import { isObject } from "./document.js";
import { sortKeys, type Manifest } from "./translate.js";

/** The canonical text of a value: members in alphabetical order. */
export function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

/**
 * What differs between the manifest a translation gives and the one in
 * koopla.json, ignoring `version`: each action by name, each schema as `schema <name>`, then the
 * other members. Empty when they are the same.
 */
export function differences(expected: Manifest, actual: Manifest): string[] {
  const found: string[] = [];
  for (const member of ["actions", "schemas"] as const) {
    const want = members(expected[member]);
    const have = members(actual[member]);
    const label = member === "actions" ? "" : "schema ";
    for (const name of [...new Set([...want.keys(), ...have.keys()])].sort()) {
      if (canonical(want.get(name)) !== canonical(have.get(name))) {
        found.push(`${label}${name}`);
      }
    }
  }
  const others = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of [...others].sort()) {
    if (["actions", "schemas", "version"].includes(key)) continue;
    if (canonical(expected[key]) !== canonical(actual[key])) {
      found.push(key);
    }
  }
  return found;
}

function members(value: unknown): Map<string, unknown> {
  return new Map(isObject(value) ? Object.entries(value) : []);
}
