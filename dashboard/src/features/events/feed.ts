import type { EventPage, EventSummary } from "@koopla/spec/types";
import type { EventsQuery } from "../../api/queries.js";
import { matches } from "./matches.js";

/** What a feed shows, as one immutable value per change. */
export interface FeedSnapshot {
  /** Newest first, by id. */
  rows: readonly EventSummary[];
  /** The first page has arrived. */
  loaded: boolean;
  /** The before of the next older page, or null when nothing is older. */
  next: string | null;
  paused: boolean;
  /**
   * New rows the list doesn't show: counted while paused, or added above
   * the view while scrolled down. undefined when a reconnect or a gap made
   * the count unknown.
   */
  newCount: number | undefined;
  loadingOlder: boolean;
  olderError: Error | undefined;
  /** Consecutive pages that added no row: the hub's short pages (§3). */
  fruitless: number;
  /**
   * The rows the latest activity message added at the top, for the fade
   * in. It is empty past 5 rows, and while paused or scrolled down.
   */
  batch: { n: number; ids: ReadonlySet<string> };
}

export interface FeedOptions {
  /** The most rows held while live and scrolled to the top: 500 or 50. */
  hold: number;
  paused?: boolean;
  /** Fetches the page of events older than before. */
  fetchOlder: (before: string) => Promise<EventPage>;
}

/** A batch fades in only when it has this many rows or fewer (spec §3). */
export const MAX_ANIMATED = 5;

/**
 * Past this many rows while live and scrolled down, new rows are counted
 * instead of added, so a list left scrolled down doesn't grow without end.
 */
const SCROLLED_CAP = 4;

/**
 * The most new rows held while paused or scrolled down. Past it they are
 * all dropped, the button reads "999+ new events", and Resume refetches
 * the first page instead of adding them.
 */
export const MAX_WAITING = 1_000;

/**
 * The Events feed (ADR-0015 §11): the rows of one filter, from its first
 * page, older pages and the stream's activity rows. It has no React, so it
 * is tested on its own.
 *
 * - Every copy of a row merges by changes: the one with more is newer.
 * - A refetched first page resets it; while paused, the reset waits for
 *   Resume, and the new-row count becomes unknown.
 * - A stream row joins when it matches the filter and is no older than the
 *   oldest row held. Older ones wait to be paged in.
 * - While live and scrolled to the top, rows past the hold limit leave from
 *   the bottom.
 * - Paused, order and membership are frozen, but held rows still take
 *   newer copies, so their status stays true.
 */
export class EventFeed {
  private readonly filter: EventsQuery;
  private readonly hold: number;
  private readonly fetchOlder: FeedOptions["fetchOlder"];
  private readonly listeners = new Set<() => void>();

  private rows: EventSummary[] = [];
  private readonly held = new Map<string, EventSummary>();
  /** Rows that arrived before the first page. */
  private readonly early = new Map<string, EventSummary>();
  /** Matching rows not shown yet: paused, or scrolled down past the cap. */
  private readonly waiting = new Map<string, EventSummary>();
  /** Stream rows added since the last reset, kept when newer than a page. */
  private readonly streamed = new Set<string>();
  /** Rows that never leave: the selected and the focused row. */
  private keep: ReadonlySet<string> = new Set();

  private loaded = false;
  private next: string | null = null;
  private paused: boolean;
  private atTop = true;
  private above = 0;
  private unknown = false;
  /** More than MAX_WAITING new rows arrived: they were dropped. */
  private overflowed = false;
  private pendingPage: EventPage | undefined;
  private lastStamp: number | undefined;
  private loadingOlder = false;
  private olderError: Error | undefined;
  private fruitless = 0;
  private batch: FeedSnapshot["batch"] = { n: 0, ids: new Set() };
  /** Bumped by every reset, so an older page that lands after one is dropped. */
  private generation = 0;
  private snapshot: FeedSnapshot;

  constructor(filter: EventsQuery, options: FeedOptions) {
    this.filter = filter;
    this.hold = options.hold;
    this.paused = options.paused ?? false;
    this.fetchOlder = options.fetchOlder;
    this.snapshot = this.build();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): FeedSnapshot => this.snapshot;

  /**
   * The first page, each time its query has fetched it. stamp is when it
   * was fetched: a page seen before is ignored.
   */
  receivePage(page: EventPage, stamp: number): void {
    if (stamp === this.lastStamp) return;
    this.lastStamp = stamp;
    if (!this.loaded) {
      this.loaded = true;
      this.reset(page);
      for (const row of this.early.values())
        this.upsert(row, page.next !== null);
      this.early.clear();
    } else if (this.paused) {
      this.pendingPage = page;
      this.unknown = true;
    } else {
      this.reset(page);
    }
    this.trimIfLive();
    this.emit();
  }

  /** The hub dropped rows for this connection; a refetch follows. */
  receiveGap(): void {
    if (!this.paused) return;
    this.unknown = true;
    this.emit();
  }

  /** An activity message's rows. */
  receiveRows(rows: readonly EventSummary[]): void {
    const top = this.rows[0]?.id;
    const added = new Set<string>();
    for (const row of rows) {
      const held = this.held.get(row.id);
      if (held) {
        if (row.changes > held.changes) this.replace(row);
        continue;
      }
      const waiting = this.waiting.get(row.id);
      if (waiting) {
        if (row.changes <= waiting.changes) continue;
        if (matches(row, this.filter)) this.waiting.set(row.id, row);
        else this.waiting.delete(row.id);
        continue;
      }
      if (!matches(row, this.filter)) continue;
      if (!this.loaded) {
        const early = this.early.get(row.id);
        if (!early || row.changes > early.changes) this.early.set(row.id, row);
        continue;
      }
      if (this.paused || this.full()) {
        if (this.olderThanHeld(row) || this.overflowed) continue;
        if (this.waiting.size >= MAX_WAITING) {
          this.waiting.clear();
          this.overflowed = true;
          continue;
        }
        this.waiting.set(row.id, row);
        continue;
      }
      if (this.add(row, this.next !== null)) {
        this.streamed.add(row.id);
        if (top === undefined || row.id > top) {
          if (this.atTop) added.add(row.id);
          else this.above += 1;
        }
      }
    }
    if (!this.paused) this.prune();
    this.trimIfLive();
    if (added.size > 0) {
      this.batch = {
        n: this.batch.n + 1,
        ids: added.size <= MAX_ANIMATED ? added : new Set(),
      };
    }
    this.emit();
  }

  /**
   * Pauses or resumes. Resume applies a waiting reset and new rows. Returns
   * true when new rows were dropped while paused, so the caller refetches
   * the first page.
   */
  setPaused(paused: boolean): boolean {
    if (paused === this.paused) return false;
    this.paused = paused;
    this.endBatch();
    let stale = false;
    if (!paused) {
      const page = this.pendingPage;
      const waiting = [...this.waiting.values()];
      if (page) this.reset(page);
      const top = page?.events[0]?.id;
      for (const row of waiting) {
        if (top === undefined || row.id > top)
          this.add(row, this.next !== null);
      }
      stale = this.takeOverflow(page !== undefined);
      this.unknown = false;
      this.prune();
      this.trimIfLive();
    }
    this.emit();
    return stale;
  }

  /**
   * Whether the list is scrolled to the top. Returns true when new rows
   * were dropped while scrolled down, so the caller refetches the first
   * page.
   */
  setAtTop(atTop: boolean): boolean {
    if (atTop === this.atTop) return false;
    this.atTop = atTop;
    this.endBatch();
    let stale = false;
    if (atTop) {
      this.above = 0;
      if (!this.paused) {
        for (const row of this.waiting.values())
          this.add(row, this.next !== null);
        stale = this.takeOverflow(false);
        this.trimIfLive();
      }
    }
    this.emit();
    return stale;
  }

  /**
   * Clears the new rows once they are shown, and reports whether some were
   * dropped and no fresh page has replaced the list since.
   */
  private takeOverflow(refreshed: boolean): boolean {
    const stale = this.overflowed && !refreshed;
    this.waiting.clear();
    this.overflowed = false;
    return stale;
  }

  /**
   * The rows that never leave: the selected and the focused one. A row
   * that stopped matching leaves once it is no longer kept, while live.
   */
  setKeep(ids: Iterable<string>): void {
    this.keep = new Set(ids);
    if (!this.paused && this.prune()) this.emit();
  }

  /** Fetches the next older page and adds its rows at the bottom. */
  loadOlder = async (): Promise<void> => {
    const before = this.next;
    if (!this.loaded || this.loadingOlder || before === null) return;
    const generation = this.generation;
    this.loadingOlder = true;
    this.olderError = undefined;
    this.emit();
    try {
      const page = await this.fetchOlder(before);
      if (generation !== this.generation) return;
      let added = 0;
      for (const row of page.events) {
        const held = this.held.get(row.id);
        if (held) {
          if (row.changes > held.changes) this.replace(row);
        } else if (this.add(row, false)) {
          added += 1;
        }
      }
      this.next = page.next;
      this.fruitless = added === 0 ? this.fruitless + 1 : 0;
    } catch (error) {
      if (generation !== this.generation) return;
      this.olderError =
        error instanceof Error ? error : new Error(String(error));
    } finally {
      if (generation === this.generation) {
        this.loadingOlder = false;
        this.emit();
      }
    }
  };

  /** Starts counting short pages again: "Search further". */
  searchFurther(): void {
    this.fruitless = 0;
    this.emit();
  }

  private reset(page: EventPage): void {
    this.generation += 1;
    this.loadingOlder = false;
    this.olderError = undefined;
    const top = page.events[0]?.id ?? "";
    const kept = this.rows.filter((r) => this.streamed.has(r.id) && r.id > top);
    const fromPage = page.events.map((row) => {
      const held = this.held.get(row.id);
      return held && held.changes > row.changes ? held : row;
    });
    this.rows = [...kept, ...fromPage];
    this.held.clear();
    for (const row of this.rows) this.held.set(row.id, row);
    this.next = page.next;
    this.streamed.clear();
    this.waiting.clear();
    this.overflowed = false;
    this.pendingPage = undefined;
    this.unknown = false;
    this.above = 0;
    this.fruitless = page.events.length === 0 ? 1 : 0;
    this.endBatch();
  }

  /** No row fades in again once anything but a batch changed the list. */
  private endBatch(): void {
    if (this.batch.ids.size > 0)
      this.batch = { n: this.batch.n + 1, ids: new Set() };
  }

  /**
   * Adds a row in id order. With older rows still to page in, a row older
   * than every held row waits for its page. Returns whether it was added.
   */
  private add(row: EventSummary, olderWaits: boolean): boolean {
    if (this.held.has(row.id)) return false;
    if (olderWaits && this.olderThanHeld(row)) return false;
    let lo = 0;
    let hi = this.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const at = this.rows[mid];
      if (at !== undefined && at.id > row.id) lo = mid + 1;
      else hi = mid;
    }
    this.rows.splice(lo, 0, row);
    this.held.set(row.id, row);
    return true;
  }

  /** Adds a row, or takes it in place of an older copy. */
  private upsert(row: EventSummary, olderWaits: boolean): void {
    const held = this.held.get(row.id);
    if (held === undefined) this.add(row, olderWaits);
    else if (row.changes > held.changes) this.replace(row);
  }

  private olderThanHeld(row: EventSummary): boolean {
    const oldest = this.rows.at(-1);
    return this.next !== null && oldest !== undefined && row.id < oldest.id;
  }

  private replace(row: EventSummary): void {
    const i = this.rows.findIndex((r) => r.id === row.id);
    if (i >= 0) this.rows[i] = row;
    this.held.set(row.id, row);
  }

  /** Removes rows that stopped matching and aren't kept. */
  private prune(): boolean {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => {
      const stays = this.keep.has(r.id) || matches(r, this.filter);
      if (!stays) this.held.delete(r.id);
      return stays;
    });
    return this.rows.length !== before;
  }

  private full(): boolean {
    return !this.atTop && this.rows.length >= this.hold * SCROLLED_CAP;
  }

  /** While live at the top, rows past the hold limit leave from the bottom. */
  private trimIfLive(): void {
    if (this.paused || !this.atTop || this.rows.length <= this.hold) return;
    const last = this.rows[this.hold - 1];
    this.rows = this.rows.filter((r, i) => {
      const stays = i < this.hold || this.keep.has(r.id);
      if (!stays) this.held.delete(r.id);
      return stays;
    });
    if (last !== undefined) this.next = last.id;
  }

  private build(): FeedSnapshot {
    let newCount: number | undefined = 0;
    const waiting = this.overflowed ? MAX_WAITING : this.waiting.size;
    if (this.paused) newCount = this.unknown ? undefined : waiting;
    else if (!this.atTop) newCount = this.above + waiting;
    return {
      rows: [...this.rows],
      loaded: this.loaded,
      next: this.next,
      paused: this.paused,
      newCount,
      loadingOlder: this.loadingOlder,
      olderError: this.olderError,
      fruitless: this.fruitless,
      batch: this.batch,
    };
  }

  private emit(): void {
    this.snapshot = this.build();
    for (const l of this.listeners) l();
  }
}
