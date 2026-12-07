import type { EventSummary } from "@koopla/spec/types";
import type { EventsQuery } from "../../api/queries.js";

/**
 * Whether a row matches the filters, as the hub's list does (ADR-0015 §4).
 * Filters combine with AND:
 *
 * - app: the event came from the app, or one of its deliveries calls it
 * - rule: one of its deliveries is for the rule
 * - on: its `<app>.<event>` is this one exactly (ADR-0026 §5)
 * - status: its status is one of those listed
 * - q: q in lower case is part of `<app>.<event>`, or q is exactly the
 *   event's id or one of its call ids
 */
export function matches(row: EventSummary, filter: EventsQuery): boolean {
  const { app, rule, on, status, q } = filter;
  if (
    app !== undefined &&
    row.app !== app &&
    !row.deliveries.some((d) => d.app === app)
  )
    return false;
  if (rule !== undefined && !row.deliveries.some((d) => d.rule === rule))
    return false;
  if (on !== undefined && `${row.app}.${row.event}` !== on) return false;
  if (status !== undefined && status.length > 0 && !status.includes(row.status))
    return false;
  if (q !== undefined && q !== "") {
    const found =
      `${row.app}.${row.event}`.includes(q.toLowerCase()) ||
      row.id === q ||
      row.deliveries.some((d) => d.call === q);
    if (!found) return false;
  }
  return true;
}
