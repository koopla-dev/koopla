// The view's own counts (ADR-0036 §5): one-second buckets over the last 300
// seconds, for the hub, per app (its events and the calls to it) and per
// rule (its calls, ok, failed and durations), at the hub's timestamps. The
// spec's /m, sparklines, ev/s and LAST 5 MIN with its p95 are reads of
// them. A series is a ring: a slot is copied only when it changes.
import type { CallOutcome } from "@koopla/spec/types";
import type { DeliveryTransition } from "./transitions.js";

export const WINDOW_SECONDS = 300;

export interface Bucket {
  /** The epoch second it counts. */
  readonly second: number;
  readonly events: number;
  /** Attempts that ended: delivered, failed, or failed with a retry due. */
  readonly calls: number;
  readonly ok: number;
  readonly failed: number;
  /** Durations of attempts that sent something, in ms. */
  readonly durations: readonly number[];
}

/** WINDOW_SECONDS slots, indexed by second modulo WINDOW_SECONDS. */
export type Series = readonly (Bucket | undefined)[];

export interface Windows {
  readonly hub: Series;
  readonly apps: ReadonlyMap<string, Series>;
  readonly rules: ReadonlyMap<string, Series>;
}

export const emptyWindows: Windows = {
  hub: [],
  apps: new Map(),
  rules: new Map(),
};

type Count = Omit<Bucket, "second" | "durations"> & {
  readonly duration: number | null;
};

const ZERO: Count = { events: 0, calls: 0, ok: 0, failed: 0, duration: null };

/** Outcomes where nothing was sent, so there's no duration to count. */
const UNSENT: ReadonlySet<CallOutcome> = new Set(["input_invalid", "refused"]);

const secondOf = (ms: number): number => Math.floor(ms / 1000);

function add(series: Series, second: number, count: Count): Series {
  const slot = second % WINDOW_SECONDS;
  const old = series[slot];
  const bucket: Bucket =
    old?.second === second
      ? old
      : { second, events: 0, calls: 0, ok: 0, failed: 0, durations: [] };
  const next = [...series];
  next[slot] = {
    second,
    events: bucket.events + count.events,
    calls: bucket.calls + count.calls,
    ok: bucket.ok + count.ok,
    failed: bucket.failed + count.failed,
    durations:
      count.duration === null
        ? bucket.durations
        : [...bucket.durations, count.duration],
  };
  return next;
}

/**
 * Counts transitions into their seconds. One older than the window is
 * dropped; one later than now, which a clock a little ahead of this one
 * can give, counts in now's second.
 */
export function record(
  windows: Windows,
  transitions: readonly DeliveryTransition[],
  now: number,
): Windows {
  const nowSecond = secondOf(now);
  let { hub } = windows;
  const apps = new Map(windows.apps);
  const rules = new Map(windows.rules);
  const bump = (
    map: Map<string, Series>,
    key: string,
    second: number,
    count: Count,
  ): void => {
    map.set(key, add(map.get(key) ?? [], second, count));
  };
  for (const tr of transitions) {
    const second = Math.min(secondOf(tr.at), nowSecond);
    if (second <= nowSecond - WINDOW_SECONDS) continue;
    switch (tr.kind) {
      case "received": {
        const count = { ...ZERO, events: 1 };
        hub = add(hub, second, count);
        bump(apps, tr.event.app, second, count);
        break;
      }
      case "not-routed":
        break;
      case "delivered":
      case "failed":
      case "retrying": {
        const last = tr.delivery.last;
        const count: Count = {
          ...ZERO,
          calls: 1,
          ok: tr.kind === "delivered" ? 1 : 0,
          failed: tr.kind === "failed" ? 1 : 0,
          duration:
            last === null || UNSENT.has(last.outcome) ? null : last.durationMs,
        };
        bump(apps, tr.delivery.app, second, count);
        bump(rules, tr.delivery.rule, second, count);
        break;
      }
    }
  }
  return { hub, apps, rules };
}

/** The buckets of the last `seconds` seconds, ending with now's. */
function* recent(
  series: Series | undefined,
  now: number,
  seconds: number,
): Generator<Bucket> {
  if (series === undefined) return;
  const nowSecond = secondOf(now);
  for (
    let s = nowSecond - Math.min(seconds, WINDOW_SECONDS) + 1;
    s <= nowSecond;
    s++
  ) {
    const bucket = series[s % WINDOW_SECONDS];
    if (bucket?.second === s) yield bucket;
  }
}

export type Field = "events" | "calls" | "ok" | "failed";

/** A sum over the last `seconds` seconds. fields add up, such as events and calls. */
export function total(
  series: Series | undefined,
  now: number,
  seconds: number,
  fields: readonly Field[],
): number {
  let sum = 0;
  for (const bucket of recent(series, now, seconds))
    for (const field of fields) sum += bucket[field];
  return sum;
}

/**
 * `count` sums of `size` seconds each, oldest first, the last ending with
 * now's second: the 7 × 10 s of an app's sparkline, the 12 × 5 s of ev/s.
 */
export function spark(
  series: Series | undefined,
  now: number,
  count: number,
  size: number,
  fields: readonly Field[],
): number[] {
  const sums = new Array<number>(count).fill(0);
  const first = secondOf(now) - count * size + 1;
  for (const bucket of recent(series, now, count * size)) {
    const i = Math.floor((bucket.second - first) / size);
    for (const field of fields) sums[i] = (sums[i] ?? 0) + bucket[field];
  }
  return sums;
}

/** Ok, failed and the p95 of the durations, over the last 5 minutes. */
export interface LastFive {
  readonly ok: number;
  readonly failed: number;
  /** Nearest rank; null when no attempt sent anything. */
  readonly p95: number | null;
}

export function lastFive(series: Series | undefined, now: number): LastFive {
  let ok = 0;
  let failed = 0;
  const durations: number[] = [];
  for (const bucket of recent(series, now, WINDOW_SECONDS)) {
    ok += bucket.ok;
    failed += bucket.failed;
    durations.push(...bucket.durations);
  }
  return { ok, failed, p95: percentile(durations, 95) };
}

/** The nearest-rank percentile: the smallest value with p% at or below it. */
export function percentile(
  values: readonly number[],
  p: number,
): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
}
