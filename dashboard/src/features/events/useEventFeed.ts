import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  appsQuery,
  eventsPageQuery,
  fetchEventsPage,
  type EventsQuery,
} from "../../api/queries.js";
import { useActivity } from "../../live/live.js";
import { EventFeed, type FeedSnapshot } from "./feed.js";
import type { OfflineApps } from "./wording.js";

/** The rows the Events page holds while live (ADR-0015 §9). */
export const PAGE_HOLD = 500;
/** The rows the Overview panels hold. */
export const PANEL_HOLD = 50;

export interface FeedOptions {
  hold: number;
  paused: boolean;
  /** Rows that never leave: the selected and the focused one. */
  keep?: readonly string[];
}

export interface EventFeedView extends FeedSnapshot {
  /** The first page's query failed, and nothing has loaded. */
  error: Error | null;
  /** Refetches the first page: Retry. */
  retry: () => void;
  loadOlder: () => void;
  searchFurther: () => void;
  setAtTop: (atTop: boolean) => void;
}

/**
 * The feed of one filter, kept current by the stream's activity messages
 * (ADR-0015 §11). A new filter starts a new feed from its first page; a
 * refetch of the same filter, after a reconnect or a gap, resets it, or
 * waits for Resume while paused.
 */
export function useEventFeed(
  query: EventsQuery,
  { hold, paused, keep = [] }: FeedOptions,
): EventFeedView {
  const key = JSON.stringify([query, hold]);
  const [current, setCurrent] = useState(() => ({
    key,
    feed: newFeed(query, hold, paused),
  }));
  let feed = current.feed;
  if (current.key !== key) {
    feed = newFeed(query, hold, paused);
    setCurrent({ key, feed });
  }

  const page = useQuery(eventsPageQuery(query));
  const { data, dataUpdatedAt, refetch } = page;
  useEffect(() => {
    if (data) feed.receivePage(data, dataUpdatedAt);
  }, [feed, data, dataUpdatedAt]);

  useEffect(() => {
    if (feed.setPaused(paused)) void refetch();
  }, [feed, paused, refetch]);

  const kept = keep.join("\n");
  useEffect(() => {
    feed.setKeep(kept === "" ? [] : kept.split("\n"));
  }, [feed, kept]);

  useActivity((rows, gap) => {
    if (gap) {
      feed.receiveGap();
      void refetch();
    }
    if (rows.length > 0) feed.receiveRows(rows);
  });

  const snapshot = useSyncExternalStore(feed.subscribe, feed.getSnapshot);
  return {
    ...snapshot,
    error: snapshot.loaded ? null : page.error,
    retry: () => void refetch(),
    loadOlder: () => void feed.loadOlder(),
    searchFurther: () => {
      feed.searchFurther();
    },
    setAtTop: (atTop) => {
      if (feed.setAtTop(atTop)) void refetch();
    },
  };
}

function newFeed(query: EventsQuery, hold: number, paused: boolean) {
  return new EventFeed(query, {
    hold,
    paused,
    fetchOlder: (before) => fetchEventsPage(query, before),
  });
}

/**
 * The apps ["apps"] reports offline: a waiting call to one of them reads
 * "queued" (spec §1).
 */
export function useOfflineApps(): OfflineApps {
  const apps = useQuery(appsQuery).data;
  return useMemo(
    () =>
      new Set(
        (apps ?? [])
          .filter((a) => a.presence.status === "offline")
          .map((a) => a.app),
      ),
    [apps],
  );
}
