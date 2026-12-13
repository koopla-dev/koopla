import type { AuditActor } from "@koopla/spec/types";
import type { AuditFilters } from "../../api/queries.js";

/** The kinds of change the page knows: the artboard's tags (spec §4). */
export const KINDS = [
  "rule",
  "contract",
  "replay",
  "app",
  "token",
  "link",
  "member",
  "settings",
  "hub",
] as const;

/** The actors with a chip: links have none (ADR-0035 §12). */
const ACTORS: readonly AuditActor[] = ["operator", "app", "hub"];

/** An app id, as the manifest schema allows it. */
const APP_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * The Audit page's URL (spec §4): /audit?actor=app&kind=rule&app=shop&q=….
 * Values the page doesn't know are dropped when it is read, so a
 * hand-edited URL never reaches the hub as 400 query_invalid.
 */
export interface AuditSearch {
  actor?: AuditActor | undefined;
  kind?: string | undefined;
  app?: string | undefined;
  q?: string | undefined;
}

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

export function auditSearch(search: Record<string, unknown>): AuditSearch {
  const actor = text(search["actor"]);
  const kind = text(search["kind"]);
  const app = text(search["app"]);
  // A number-like search, such as ?q=42, arrives parsed.
  const raw = search["q"];
  const q = text(typeof raw === "number" ? String(raw) : raw)?.slice(0, 100);
  // Every member is set, undefined when dropped: the router merges a
  // route's search over the root's, which still holds what the URL said.
  return {
    actor:
      actor !== undefined && (ACTORS as readonly string[]).includes(actor)
        ? (actor as AuditActor)
        : undefined,
    kind:
      kind !== undefined && (KINDS as readonly string[]).includes(kind)
        ? kind
        : undefined,
    app: app !== undefined && APP_ID.test(app) ? app : undefined,
    q,
  };
}

/** The API's filters for the URL's. */
export function filtersOf(search: AuditSearch): AuditFilters {
  return {
    ...(search.actor !== undefined && { actor: search.actor }),
    ...(search.kind !== undefined && { kind: search.kind }),
    ...(search.app !== undefined && { app: search.app }),
    ...(search.q !== undefined && { q: search.q }),
  };
}

/** Whether any filter or search is set. */
export function filtered(search: AuditSearch): boolean {
  return (
    search.actor !== undefined ||
    search.kind !== undefined ||
    search.app !== undefined ||
    search.q !== undefined
  );
}
