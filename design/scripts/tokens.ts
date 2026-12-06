// Reads DTCG token files and resolves a theme: tokens.json with an override
// file laid over it, aliases resolved after that (ADR-0008 §7).
import { readFileSync } from "node:fs";

export interface Token {
  /** Dotted path, for example `color.bg.surface`. */
  path: string;
  /** The token's own $type, or the nearest group's. */
  type: string;
  /** The $value as written, which may be an alias such as `{color.bg.canvas}`. */
  value: unknown;
}

export type Theme = "dark" | "light";

type Group = Record<string, unknown>;

const isGroup = (node: unknown): node is Group =>
  typeof node === "object" && node !== null && !Array.isArray(node);

function flatten(node: Group, path: string[], inherited?: string): Token[] {
  const type = typeof node["$type"] === "string" ? node["$type"] : inherited;
  if ("$value" in node) {
    if (type === undefined) throw new Error(`${path.join(".")} has no $type`);
    return [{ path: path.join("."), type, value: node["$value"] }];
  }
  return Object.entries(node)
    .filter(([key]) => !key.startsWith("$"))
    .flatMap(([key, child]) =>
      isGroup(child) ? flatten(child, [...path, key], type) : [],
    );
}

/** Reads a token file into a flat list, in file order. */
export function readTokens(file: URL): Token[] {
  const root: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isGroup(root)) throw new Error(`${file.pathname} is not an object`);
  return flatten(root, []);
}

export const baseFile = new URL("../tokens.json", import.meta.url);
export const lightFile = new URL("../tokens.light.json", import.meta.url);

/**
 * Lays overrides over base by path. An override must name a token in base
 * with the same $type.
 */
export function overlay(base: readonly Token[], overrides: readonly Token[]) {
  const byPath = new Map(overrides.map((t) => [t.path, t]));
  for (const o of overrides) {
    const b = base.find((t) => t.path === o.path);
    if (!b) throw new Error(`${o.path} is not in tokens.json`);
    if (b.type !== o.type) {
      throw new Error(`${o.path} is a ${b.type} in tokens.json, not ${o.type}`);
    }
  }
  return base.map((t) => byPath.get(t.path) ?? t);
}

const ALIAS = /^\{([^}]+)\}$/;

/** The path an alias names, or undefined for a literal value. */
export function aliasOf(value: unknown): string | undefined {
  return typeof value === "string" ? ALIAS.exec(value)?.[1] : undefined;
}

/** Resolves every alias. Returns each token's final value by path. */
export function resolveAll(tokens: readonly Token[]): Map<string, unknown> {
  const byPath = new Map(tokens.map((t) => [t.path, t]));
  const out = new Map<string, unknown>();
  for (const token of tokens) {
    const seen = new Set<string>();
    let current = token;
    for (let target = aliasOf(current.value); target !== undefined;) {
      if (seen.has(current.path))
        throw new Error(`alias loop at ${token.path}`);
      seen.add(current.path);
      const next = byPath.get(target);
      if (!next) throw new Error(`${current.path} points to a missing token`);
      current = next;
      target = aliasOf(current.value);
    }
    out.set(token.path, current.value);
  }
  return out;
}

/** Every token of a theme with its resolved value, in tokens.json order. */
export function theme(name: Theme): {
  tokens: Token[];
  values: Map<string, unknown>;
} {
  const base = readTokens(baseFile);
  const tokens = name === "dark" ? base : overlay(base, readTokens(lightFile));
  return { tokens, values: resolveAll(tokens) };
}
