/**
 * The Contracts page's URL (ADR-0023 §9, spec §5):
 * /contracts/budget?from=3.0.2&action=add_row&only=breaking. A value of the
 * wrong form is dropped here; one that names no stored version or group
 * falls back on the page, which rewrites the URL (spec §9).
 */
export interface ContractsSearch {
  /** The version compared with the current one. */
  from?: string | undefined;
  /** The group shown: an action, or an event. At most one is set. */
  action?: string | undefined;
  event?: string | undefined;
  only?: "breaking" | undefined;
}

/** A semantic version, as manifest.schema.json allows it (README §6). */
const VERSION =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(\+[0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*)?$/;

/** Action and event names, as manifest.schema.json allows them. */
const ACTION = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const EVENT = /^[a-z][a-z0-9]*(_[a-z0-9]+)*\.[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const MAX_NAME = 64;

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

export function contractsSearch(
  search: Record<string, unknown>,
): ContractsSearch {
  const from = text(search["from"]);
  const action = text(search["action"]);
  const event = text(search["event"]);
  const validAction =
    action !== undefined && action.length <= MAX_NAME && ACTION.test(action);
  const validEvent =
    !validAction &&
    event !== undefined &&
    event.length <= MAX_NAME &&
    EVENT.test(event);
  // Every member is set, undefined when dropped: the router merges a
  // route's search over the root's, which still holds what the URL said.
  return {
    from:
      from !== undefined && from.length <= 128 && VERSION.test(from)
        ? from
        : undefined,
    action: validAction ? action : undefined,
    event: validEvent ? event : undefined,
    only: search["only"] === "breaking" ? "breaking" : undefined,
  };
}
