import type { Token } from "@koopla/spec/types";

/** A row of the token table: a listed token, or one revoked on this visit. */
export interface TokenRow {
  token: Token;
  revoked: boolean;
}

/** The API's order: by app id, newest first within an app, then by id. */
function compare(a: Token, b: Token): number {
  if (a.app !== b.app) return a.app < b.app ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The rows to show: the listed tokens, with the ones revoked on this visit
 * kept in their place after a refetch drops them (spec §3, step 3).
 */
export function tokenRows(
  listed: readonly Token[],
  revoked: ReadonlyMap<string, Token>,
): TokenRow[] {
  const rows = listed.map((token) => ({
    token,
    revoked: revoked.has(token.id),
  }));
  for (const token of revoked.values()) {
    if (!listed.some((t) => t.id === token.id))
      rows.push({ token, revoked: true });
  }
  return rows.sort((a, b) => compare(a.token, b.token));
}

/** Whether a is newer than b by the hub's ServingToken rule. */
function newer(a: Token, b: Token): boolean {
  return a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.id > b.id;
}

/**
 * The token the hub calls each MCP server under: for every app serves
 * names, its newest active app token with actions:serve. It is the hub's
 * ServingToken rule (ADR-0030 §4), so the table and the hub agree on which
 * row can take a bearer token (credential spec §1). Of two created at the
 * same time, the one with the greater id serves, as on the hub. active holds
 * only tokens that weren't revoked on this visit.
 */
export function servingTokens(
  active: readonly Token[],
  serves: (app: string) => boolean,
): ReadonlySet<string> {
  const serving = new Map<string, Token>();
  for (const token of active) {
    if (token.kind !== "app" || !token.scopes.includes("actions:serve"))
      continue;
    if (!serves(token.app)) continue;
    const best = serving.get(token.app);
    if (best === undefined || newer(token, best)) serving.set(token.app, token);
  }
  return new Set([...serving.values()].map((t) => t.id));
}

/** How many scopes a row shows before "+N more" (spec §3). */
const SHOWN_COLLAPSED = 2;
const COLLAPSE_ABOVE = 3;

/** The scopes a row shows, and how many its toggle hides. */
export function shownScopes(
  scopes: readonly string[],
  expanded: boolean,
): { shown: readonly string[]; hidden: number } {
  if (scopes.length <= COLLAPSE_ABOVE) return { shown: scopes, hidden: 0 };
  const hidden = scopes.length - SHOWN_COLLAPSED;
  return expanded
    ? { shown: scopes, hidden }
    : { shown: scopes.slice(0, SHOWN_COLLAPSED), hidden };
}
