// The schema reference pages' data: definitions in file order, where each
// $ref points, and who uses each definition (ADR-0028 §4, spec §5).
import { slug } from "github-slugger";
import type { SpecSchema } from "./sources/spec.ts";

export interface Definition {
  readonly name: string;
  /** The section id: the JSON Pointer, "/$defs/action". */
  readonly pointer: string;
  readonly description: string | undefined;
  readonly value: unknown;
}

/** A definition, or the root, that $refs another. */
export interface User {
  readonly schema: string;
  /** "Root", or the definition's name. */
  readonly label: string;
  readonly href: string;
}

const defsOf = (schema: SpecSchema): Record<string, unknown> =>
  (schema.json["$defs"] as Record<string, unknown> | undefined) ?? {};

/** Every $defs entry, in the order the file has them. */
export function definitions(schema: SpecSchema): Definition[] {
  return Object.entries(defsOf(schema)).map(([name, value]) => ({
    name,
    pointer: `/$defs/${name}`,
    description:
      typeof value === "object" &&
      value !== null &&
      typeof (value as { description?: unknown }).description === "string"
        ? (value as { description: string }).description
        : undefined,
    value,
  }));
}

/** Every $ref string anywhere under value. */
export function refsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(refsIn);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, v]) =>
    key === "$ref" && typeof v === "string" ? [v] : refsIn(v),
  );
}

/** The schema reference page a schema's definitions live on. */
export const schemaPage = (version: string, name: string): string =>
  `/spec/${version}/schemas/${name}/`;

/**
 * Where a $ref in schema `from` leads on the site: an anchor on this page,
 * or another schema's page and anchor. Undefined for a ref outside the spec.
 */
export function refHref(
  ref: string,
  from: string,
  version: string,
): string | undefined {
  const [target = "", fragment = ""] = ref.split("#");
  // The section that holds the pointer: its definition, or the root.
  const section = /^\/\$defs\/[^/]+/u.exec(fragment)?.[0] ?? "/";
  const anchor = `#${section}`;
  if (target === "") return anchor;
  const match = /(?:^|\/)([\w-]+)\.schema\.json$/u.exec(target);
  if (match?.[1] === undefined) return undefined;
  if (
    /^https?:/u.test(target) &&
    !target.startsWith(`https://koopla.dev/spec/${version}/`)
  )
    return undefined;
  return match[1] === from
    ? anchor
    : `${schemaPage(version, match[1])}${anchor}`;
}

/**
 * Who $refs each definition, across the version's schemas: keyed by
 * "<schema>#/$defs/<name>", in file order.
 */
export function usersOf(
  schemas: readonly SpecSchema[],
  version: string,
): Map<string, User[]> {
  const users = new Map<string, User[]>();
  for (const schema of schemas) {
    const page = schemaPage(version, schema.name);
    const root = Object.fromEntries(
      Object.entries(schema.json).filter(([key]) => key !== "$defs"),
    );
    const sources: [string, string, unknown][] = [
      ["Root", "#/", root],
      ...definitions(schema).map((d): [string, string, unknown] => [
        d.name,
        `#${d.pointer}`,
        d.value,
      ]),
    ];
    for (const [label, anchor, value] of sources) {
      for (const ref of new Set(refsIn(value))) {
        const href = refHref(ref, schema.name, version);
        if (href === undefined) continue;
        const [path = "", fragment = ""] = href.split("#");
        const target = path === "" ? schema.name : schemaNameOf(path);
        const key = `${target}#${fragment}`;
        const list = users.get(key) ?? [];
        if (!list.some((u) => u.schema === schema.name && u.label === label))
          list.push({ schema: schema.name, label, href: `${page}${anchor}` });
        users.set(key, list);
      }
    }
  }
  return users;
}

const schemaNameOf = (path: string): string =>
  /\/schemas\/([\w-]+)\/$/u.exec(path)?.[1] ?? "";

/**
 * The README section that first links this schema: its id and number,
 * for "Described in §2 of the spec" (spec §5.1).
 */
export function describedIn(
  readme: string,
  file: string,
): { id: string; number: string } | undefined {
  let heading: string | undefined;
  for (const line of readme.split("\n")) {
    if (line.startsWith("## ")) heading = line.slice(3).trim();
    else if (heading !== undefined && line.includes(`${file})`)) {
      const number = /^([0-9]+|[A-Z])\./u.exec(heading)?.[1];
      if (number === undefined) continue;
      return { id: slug(heading), number };
    }
  }
  return undefined;
}
