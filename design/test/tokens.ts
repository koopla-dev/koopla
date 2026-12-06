// Reads tokens.json (W3C Design Tokens format) into a flat list.
import { readFileSync } from "node:fs";

export interface Token {
  /** Dotted path, for example `color.bg.surface`. */
  path: string;
  /** The token's own $type, or the nearest group's. */
  type: string | undefined;
  /** The $value as written, which may be an alias such as `{color.bg.canvas}`. */
  value: unknown;
}

type Group = Record<string, unknown>;

function isGroup(node: unknown): node is Group {
  return typeof node === "object" && node !== null && !Array.isArray(node);
}

function flatten(
  node: Group,
  path: string[],
  inherited: string | undefined,
): Token[] {
  const type = typeof node["$type"] === "string" ? node["$type"] : inherited;
  if ("$value" in node) {
    return [{ path: path.join("."), type, value: node["$value"] }];
  }
  return Object.entries(node)
    .filter(([key]) => !key.startsWith("$"))
    .flatMap(([key, child]) =>
      isGroup(child) ? flatten(child, [...path, key], type) : [],
    );
}

const root: unknown = JSON.parse(
  readFileSync(new URL("../tokens.json", import.meta.url), "utf8"),
);
if (!isGroup(root)) throw new Error("tokens.json is not an object");

export const tokens: readonly Token[] = flatten(root, [], undefined);

const byPath = new Map(tokens.map((token) => [token.path, token]));

const ALIAS = /^\{([^}]+)\}$/;

/** The token an alias points to, or undefined if it names no token. */
export function aliasTarget(value: unknown): Token | undefined {
  if (typeof value !== "string") return undefined;
  const target = ALIAS.exec(value)?.[1];
  return target === undefined ? undefined : byPath.get(target);
}

export function isAlias(value: unknown): boolean {
  return typeof value === "string" && ALIAS.test(value);
}

/** The $value after following aliases. */
export function resolve(token: Token): unknown {
  const seen = new Set<string>();
  let current = token;
  while (isAlias(current.value)) {
    if (seen.has(current.path))
      throw new Error(`alias loop at ${current.path}`);
    seen.add(current.path);
    const next = aliasTarget(current.value);
    if (!next) throw new Error(`${current.path} points to a missing token`);
    current = next;
  }
  return current.value;
}

/** The resolved values of every token under a path prefix. */
export function valuesUnder(prefix: string): unknown[] {
  return tokens
    .filter((token) => token.path.startsWith(`${prefix}.`))
    .map(resolve);
}
