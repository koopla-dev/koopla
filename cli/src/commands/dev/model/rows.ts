// The Live events rows (ADR-0036 §5, spec cli-dev §6.1): events upserted by
// id, keeping the copy with more changes (ADR-0015 §8); one list row per
// delivery, and one for an event with none, in arrival order, never
// reordered, at most MAX_ROWS. A replayed call gets a new row with the
// replay's time; its old row keeps the copy from before the replay.
import type { DeliverySummary, EventSummary } from "@koopla/spec/types";
import {
  transitionsOf,
  type DeliveryTransition,
  type Emitted,
} from "./transitions.js";

/** The most rows the pane keeps (spec §6.3). */
export const MAX_ROWS = 5000;
/**
 * The most events the model remembers, rows or not, so a delivery that
 * finishes after its row left the pane still emits its transition once.
 */
export const MAX_TRACKED = 10_000;

export interface Row {
  /** Unique: the event, the call and the run. */
  readonly key: string;
  /** Arrival order: a newer row has a higher seq. */
  readonly seq: number;
  readonly event: string;
  /** The delivery's call id, or null for an event with no delivery. */
  readonly call: string | null;
  /** The replay this row is the run of, or null for the first run. */
  readonly run: string | null;
  /** When the event arrived, or the replay started, in ms. */
  readonly at: number;
  /** The delivery as it last stood, once a replay gave it a new row. */
  readonly frozen: DeliverySummary | null;
}

interface Tracked {
  readonly summary: EventSummary;
  readonly emitted: Emitted;
  /** How many rows it has in the pane. */
  readonly rows: number;
}

export interface RowStore {
  /** Oldest first. */
  readonly rows: readonly Row[];
  readonly events: ReadonlyMap<string, Tracked>;
  /** The seq of the newest row, 0 before any. */
  readonly seq: number;
}

export const emptyRows: RowStore = { rows: [], events: new Map(), seq: 0 };

const keyOf = (event: string, call: string | null, run: string | null) =>
  `${event}|${call ?? ""}|${run ?? ""}`;

/** The newest copy of an event the model holds. */
export const eventOf = (
  store: RowStore,
  id: string,
): EventSummary | undefined => store.events.get(id)?.summary;

/** The delivery a row shows: its frozen copy, or the event's newest. */
export function deliveryOf(store: RowStore, row: Row): DeliverySummary | null {
  if (row.call === null) return null;
  return (
    row.frozen ??
    store.events
      .get(row.event)
      ?.summary.deliveries.find((d) => d.call === row.call) ??
    null
  );
}

/**
 * Upserts events in the order given (for a page, oldest first) and returns
 * the store and what their new copies show.
 */
export function upsert(
  store: RowStore,
  incoming: readonly EventSummary[],
): { readonly store: RowStore; readonly transitions: DeliveryTransition[] } {
  const rows = [...store.rows];
  const events = new Map(store.events);
  let seq = store.seq;
  let index: Map<string, number> | undefined;
  const transitions: DeliveryTransition[] = [];
  const add = (row: Omit<Row, "seq" | "key" | "frozen">): void => {
    seq += 1;
    const key = keyOf(row.event, row.call, row.run);
    index?.set(key, rows.length);
    rows.push({ ...row, key, seq, frozen: null });
  };
  const freeze = (event: string, before: DeliverySummary): void => {
    index ??= new Map(rows.map((r, i) => [r.key, i]));
    const i = index.get(keyOf(event, before.call, before.replay?.id ?? null));
    const row = i === undefined ? undefined : rows[i];
    if (i !== undefined && row !== undefined)
      rows[i] = { ...row, frozen: before };
  };

  for (const summary of incoming) {
    const known = events.get(summary.id);
    if (known !== undefined && known.summary.changes >= summary.changes)
      continue;
    let added = 0;
    if (known === undefined) {
      const at = Date.parse(summary.receivedAt);
      if (summary.deliveries.length === 0)
        add({ event: summary.id, call: null, run: null, at });
      // Shown newest first, so the last added is on top: rule order.
      for (const d of [...summary.deliveries].reverse())
        add({
          event: summary.id,
          call: d.call,
          run: d.replay?.id ?? null,
          at: d.replay === null ? at : Date.parse(d.replay.at),
        });
      added = Math.max(1, summary.deliveries.length);
    } else {
      for (const d of [...summary.deliveries].reverse()) {
        const before = known.summary.deliveries.find((x) => x.call === d.call);
        const run = d.replay?.id ?? null;
        if (before !== undefined && (before.replay?.id ?? null) === run)
          continue;
        if (before !== undefined) freeze(summary.id, before);
        add({
          event: summary.id,
          call: d.call,
          run,
          at:
            d.replay === null
              ? Date.parse(summary.receivedAt)
              : Date.parse(d.replay.at),
        });
        added += 1;
      }
    }
    const shown = transitionsOf(summary, known?.emitted ?? new Set());
    transitions.push(...shown.transitions);
    events.set(summary.id, {
      summary,
      emitted: shown.emitted,
      rows: (known?.rows ?? 0) + added,
    });
  }

  const over = rows.length - MAX_ROWS;
  if (over > 0) {
    for (const row of rows.slice(0, over)) {
      const tracked = events.get(row.event);
      if (tracked !== undefined)
        events.set(row.event, { ...tracked, rows: tracked.rows - 1 });
    }
    rows.splice(0, over);
  }
  if (events.size > MAX_TRACKED) {
    let extra = events.size - MAX_TRACKED;
    for (const [id, tracked] of events) {
      if (extra === 0) break;
      if (tracked.rows > 0) continue;
      events.delete(id);
      extra -= 1;
    }
  }
  return { store: { rows, events, seq }, transitions };
}
