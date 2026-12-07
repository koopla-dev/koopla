// ADR-0015 §9 and §13's smoothness check: the Events page, live, while the
// fake hub streams real activity messages at 50 events a second for 60
// seconds. It records long tasks, counts row elements and samples the heap.
// Then it pauses the list and streams on, so the heap shows that a paused
// list holds a bounded number of new rows (Events spec §3).
import type { BrowserContext } from "playwright-core";
import type { FakeHub } from "./fake-hub.ts";
import { streamedEvent } from "./fixtures.ts";

export interface SmoothnessOptions {
  seconds: number;
  /** Events a second. */
  rate: number;
  /** How long to stream on while paused, after the live part. */
  pausedSeconds: number;
}

export interface Smoothness {
  /** Each long task's duration, in ms, from the first event sent on. */
  longTasks: number[];
  /** Long tasks while the page loaded, before any event was sent. */
  loadLongTasks: number[];
  /** Row elements, sampled every 5 s. */
  rows: number[];
  /** The used JS heap after a GC, in MB, sampled every 5 s. */
  heapMB: number[];
  /** Events sent. */
  sent: number;
  /** While paused: the used JS heap, in MB, sampled every 5 s. */
  pausedHeapMB: number[];
  /** While paused: row elements, sampled every 5 s. */
  pausedRows: number[];
  /** The new-events button's text at the end of the paused part. */
  pausedButton: string;
}

/** The limits ADR-0015 §9 sets. */
export const LIMITS = {
  longTaskMs: 50,
  rows: 40,
  /** Growth allowed once the hold limit is reached, from 20 s on. */
  heapGrowth: 0.1,
} as const;

/** Activity messages go out 4 times a second, as the hub's ticks (§9). */
const TICK_MS = 250;
const SAMPLE_MS = 5_000;

declare global {
  interface Window {
    longTasks?: { start: number; duration: number }[];
  }
}

export async function smoothness(
  context: BrowserContext,
  hub: FakeHub,
  { seconds, rate, pausedSeconds }: SmoothnessOptions,
): Promise<Smoothness> {
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        window.longTasks?.push({
          start: entry.startTime,
          duration: entry.duration,
        });
    }).observe({ type: "longtask", buffered: true });
  });
  await page.goto(`${hub.base}/events`);
  await page.getByRole("listbox", { name: "Events" }).waitFor();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");

  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? 0;
    return Math.round((used / 1_048_576) * 10) / 10;
  };
  const rowCount = () => page.locator('[role="option"]').count();

  const result: Smoothness = {
    longTasks: [],
    loadLongTasks: [],
    rows: [],
    heapMB: [],
    sent: 0,
    pausedHeapMB: [],
    pausedRows: [],
    pausedButton: "",
  };
  const stream = async (
    forSeconds: number,
    sample: { rows: number[]; heapMB: number[] },
  ) => {
    const start = Date.now();
    let owed = 0;
    let nextSample = start + SAMPLE_MS;
    while (Date.now() - start < forSeconds * 1_000) {
      owed += (rate * TICK_MS) / 1_000;
      const n = Math.floor(owed);
      owed -= n;
      const at = Date.now();
      hub.activity(
        Array.from({ length: n }, (_, i) =>
          streamedEvent(at + i, result.sent + i),
        ),
      );
      result.sent += n;
      if (Date.now() >= nextSample) {
        nextSample += SAMPLE_MS;
        // The header and chart refetch at most every 5 s (§9).
        hub.send({ type: "invalidate", topics: ["event-stats"] });
        sample.rows.push(await rowCount());
        sample.heapMB.push(await heap());
      }
      await new Promise((resolve) => setTimeout(resolve, TICK_MS));
    }
  };
  // The check is about the stream: tasks before it are the page's load.
  const streamStart = await page.evaluate(() => performance.now());
  await stream(seconds, result);
  await page.getByRole("button", { name: "Live, pause" }).click();
  await stream(pausedSeconds, {
    rows: result.pausedRows,
    heapMB: result.pausedHeapMB,
  });
  result.pausedButton =
    (await page
      .getByRole("button", { name: /new events? · Resume$/ })
      .textContent()) ?? "";
  const tasks = await page.evaluate(() => window.longTasks ?? []);
  result.longTasks = tasks
    .filter((t) => t.start >= streamStart)
    .map((t) => t.duration);
  result.loadLongTasks = tasks
    .filter((t) => t.start < streamStart)
    .map((t) => t.duration);
  await page.close();
  return result;
}

/** What failed against LIMITS, for the report. */
export function verdict(r: Smoothness): string[] {
  const bad: string[] = [];
  const long = r.longTasks.filter((d) => d > LIMITS.longTaskMs);
  if (long.length > 0)
    bad.push(
      `${String(long.length)} long tasks over ${String(LIMITS.longTaskMs)} ms`,
    );
  const most = Math.max(0, ...r.rows);
  if (most > LIMITS.rows)
    bad.push(`${String(most)} row elements (at most ${String(LIMITS.rows)})`);
  // Samples from 20 s on: the 500-row hold fills in 10 s at 50 a second.
  bad.push(...growth("heap", r.heapMB.slice(3)));
  // Paused, the 1,000 new rows it holds fill in 20 s at 50 a second, and
  // are dropped on the next: samples from 25 s on.
  bad.push(...growth("paused heap", r.pausedHeapMB.slice(4)));
  const pausedMost = Math.max(0, ...r.pausedRows);
  if (pausedMost > LIMITS.rows)
    bad.push(`${String(pausedMost)} row elements while paused`);
  if (r.pausedButton !== "999+ new events · Resume")
    bad.push(`the paused button read "${r.pausedButton}"`);
  return bad;
}

/** A heap that grew more than LIMITS.heapGrowth across settled samples. */
function growth(what: string, settled: readonly number[]): string[] {
  const first = settled[0];
  const last = settled.at(-1);
  if (
    first !== undefined &&
    last !== undefined &&
    last > first * (1 + LIMITS.heapGrowth)
  )
    return [`${what} grew from ${String(first)} MB to ${String(last)} MB`];
  return [];
}
