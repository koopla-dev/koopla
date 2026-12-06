import type { EventSummary } from "@koopla/spec/types";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { StatusPill } from "../../features/events/StatusPill.js";
import type { EventFeedView } from "../../features/events/useEventFeed.js";
import {
  dividerLabel,
  newEvents,
  optionParts,
  rowPill,
  rulesColumn,
  sameDay,
  type OfflineApps,
  type OptionParts,
} from "../../features/events/wording.js";
import { Icon } from "../../ui/Icon.js";

/** The fixed row height, --height-event-row (spec §3). */
export const ROW = 44;
/** loadOlder starts when the last this many rows render (spec §3). */
const NEAR_END = 10;
/** Short pages before the search stops for "Search further" (spec §6). */
export const MAX_FRUITLESS = 10;

type Item =
  | { kind: "row"; key: string; row: EventSummary; index: number }
  | { kind: "divider"; key: string; label: string };

export interface EventListProps {
  feed: EventFeedView;
  offline: OfflineApps;
  now: number;
  selected: string | undefined;
  /** Selects a row; viaKeys delays the detail by 150 ms (spec §7). */
  onSelect: (id: string, viaKeys: boolean) => void;
  /** The focused row, which the feed keeps. */
  onFocusRow: (id: string | undefined) => void;
  onResume: () => void;
  /** What the list shows when it has no rows: a state from spec §6. */
  empty: ReactNode;
  /** A token that changes when the list should scroll to the top. */
  scrollKey: number;
}

/**
 * The Events list (spec §3, §7): a virtualised listbox of 44px rows with a
 * roving tabindex, date dividers, the new-events button, and older rows
 * loaded near the end.
 */
export function EventList({
  feed,
  offline,
  now,
  selected,
  onSelect,
  onFocusRow,
  onResume,
  empty,
  scrollKey,
}: EventListProps) {
  const { rows, batch } = feed;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string | undefined>(undefined);
  const [atTop, setAtTop] = useState(true);

  const items = useMemo(() => itemsOf(rows, now), [rows, now]);
  const indexOf = useMemo(
    () => new Map(items.map((it, i) => [it.key, i])),
    [items],
  );
  const rowIndex = useMemo(
    () => new Map(rows.map((r, i) => [r.id, i])),
    [rows],
  );

  // The tab stop: the focused row, else the selected one, else the first.
  const stop =
    (focused !== undefined && rowIndex.has(focused) && focused) ||
    (selected !== undefined && rowIndex.has(selected) && selected) ||
    rows[0]?.id;
  const stopIndex = stop === undefined ? undefined : indexOf.get(stop);

  // The virtualiser's functions change as it measures, so this component
  // isn't memoised; nothing it returns is passed to a memoised child.
  // eslint-disable-next-line react-hooks/incompatible-library -- ADR-0015 §9 chose @tanstack/react-virtual
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 6,
    getItemKey: (i) => items[i]?.key ?? i,
    // The focused row is always rendered, so focus never falls out (§7).
    rangeExtractor: useCallback(
      (range: Parameters<typeof defaultRangeExtractor>[0]) => {
        const out = defaultRangeExtractor(range);
        if (stopIndex !== undefined && !out.includes(stopIndex)) {
          out.push(stopIndex);
          out.sort((a, b) => a - b);
        }
        return out;
      },
      [stopIndex],
    ),
  });

  // Rows added above while scrolled down, or while a row has focus, keep the
  // rows on screen where they are (spec §3).
  const previous = useRef<Item[] | undefined>(undefined);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const prev = previous.current;
    previous.current = items;
    if (!el || !prev || prev === items) return;
    const focusInside = el.contains(document.activeElement);
    if (atTop && !focusInside) return;
    const first = Math.floor(el.scrollTop / ROW);
    const key = prev[first]?.key;
    const moved = key === undefined ? undefined : indexOf.get(key);
    if (moved !== undefined && moved !== first)
      el.scrollTop += (moved - first) * ROW;
  }, [items, indexOf, atTop]);

  const reportTop = feed.setAtTop;
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop < ROW / 2;
    if (top !== atTop) {
      setAtTop(top);
      reportTop(top);
    }
  };

  const scrollToTop = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = 0;
    setAtTop(true);
    reportTop(true);
  };
  // Resume, a new filter or the button scroll to the top.
  const lastScrollKey = useRef(scrollKey);
  useEffect(() => {
    if (lastScrollKey.current === scrollKey) return;
    lastScrollKey.current = scrollKey;
    scrollToTop();
  });

  // Older rows load when the last 10 render.
  const virtualItems = virtualizer.getVirtualItems();
  const lastRendered = virtualItems.at(-1)?.index ?? -1;
  const canLoad =
    feed.loaded &&
    feed.next !== null &&
    !feed.loadingOlder &&
    feed.olderError === undefined &&
    feed.fruitless < MAX_FRUITLESS;
  const nearEnd = rows.length === 0 || lastRendered >= items.length - NEAR_END;
  const { loadOlder } = feed;
  useEffect(() => {
    if (canLoad && nearEnd) loadOlder();
  }, [canLoad, nearEnd, loadOlder]);

  // Focus follows the keyboard once its row is rendered.
  const wantFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = wantFocus.current;
    if (id === undefined) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(
      `[data-id="${id}"]`,
    );
    if (el) {
      wantFocus.current = undefined;
      el.focus({ preventScroll: true });
    }
  });

  const move = (to: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, to))];
    if (!row) return;
    wantFocus.current = row.id;
    setFocused(row.id);
    onFocusRow(row.id);
    onSelect(row.id, true);
    const i = indexOf.get(row.id);
    if (i !== undefined) virtualizer.scrollToIndex(i, { align: "auto" });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = stop === undefined ? -1 : (rowIndex.get(stop) ?? -1);
    const pageSize = Math.max(
      1,
      Math.floor((scrollRef.current?.clientHeight ?? ROW) / ROW) - 1,
    );
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: rows.length - 1,
      PageDown: at + pageSize,
      PageUp: at - pageSize,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    move(to);
  };

  const count = feed.newCount;
  let button: { text: string; onClick: () => void } | undefined;
  if (feed.paused && (count === undefined || count > 0)) {
    button = {
      text:
        count === undefined
          ? "New events · Resume"
          : `${newEvents(count)} · Resume`,
      onClick: onResume,
    };
  } else if (!feed.paused && !atTop && count !== undefined && count > 0) {
    button = { text: `↑ ${newEvents(count)}`, onClick: scrollToTop };
  }

  return (
    <div className="relative min-h-0 flex-1">
      {button && (
        <div className="pointer-events-none absolute inset-x-0 top-8 z-10 flex justify-center">
          <button
            type="button"
            onClick={button.onClick}
            className="focus-ring pointer-events-auto h-compact rounded-pill border border-border-control bg-bg-raised px-12 text-12 text-text-secondary shadow-popover hover:text-text-primary"
          >
            {button.text}
          </button>
        </div>
      )}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="h-full overflow-y-auto"
      >
        {rows.length === 0 ? (
          empty
        ) : (
          <>
            <div
              role="listbox"
              aria-label="Events"
              tabIndex={-1}
              onKeyDown={onKeyDown}
              className="relative w-full"
              style={{ height: `${String(virtualizer.getTotalSize())}px` }}
            >
              {virtualItems.map((v) => {
                const item = items[v.index];
                if (!item) return null;
                const style = { transform: `translateY(${String(v.start)}px)` };
                if (item.kind === "divider") {
                  return (
                    <div
                      key={item.key}
                      aria-hidden="true"
                      style={style}
                      className="absolute inset-x-0 top-0 flex h-event-row items-center border-t border-border-divider px-16 text-12 text-text-subtle"
                    >
                      {item.label}
                    </div>
                  );
                }
                const { row } = item;
                const isSelected = row.id === selected;
                return (
                  <Row
                    key={item.key}
                    row={row}
                    style={style}
                    selected={isSelected}
                    tabStop={row.id === stop}
                    fresh={batch.ids.has(row.id)}
                    parts={optionParts(row, offline, now)}
                    pos={item.index + 1}
                    setSize={feed.next === null ? rows.length : -1}
                    offline={offline}
                    onClick={() => {
                      setFocused(row.id);
                      onFocusRow(row.id);
                      onSelect(row.id, false);
                    }}
                    onFocus={() => {
                      setFocused(row.id);
                      onFocusRow(row.id);
                    }}
                  />
                );
              })}
            </div>
            <Footer feed={feed} />
          </>
        )}
      </div>
    </div>
  );
}

function Row({
  row,
  style,
  selected,
  tabStop,
  fresh,
  parts,
  pos,
  setSize,
  offline,
  onClick,
  onFocus,
}: {
  row: EventSummary;
  style: { transform: string };
  selected: boolean;
  tabStop: boolean;
  fresh: boolean;
  parts: OptionParts;
  pos: number;
  setSize: number;
  offline: OfflineApps;
  onClick: () => void;
  onFocus: () => void;
}) {
  const ev = parts.event;
  // The name comes from the content, the visible time and event and hidden
  // words for the other columns, so it holds every word the row shows
  // (WCAG 2.5.3). An aria-label couldn't: axe reads the app, the count and
  // the pill on screen, aria-hidden or not.
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-posinset={pos}
      aria-setsize={setSize}
      tabIndex={tabStop ? 0 : -1}
      data-id={row.id}
      onClick={onClick}
      onFocus={onFocus}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      style={style}
      className={`focus-ring absolute inset-x-0 top-0 grid h-event-row cursor-pointer grid-cols-event-row-narrow items-center gap-12 border-t border-l-2 border-t-border-divider px-16 text-13 text-text-secondary transition-colors duration-200 outline-none hover:bg-bg-hover wide:grid-cols-event-row ${selected ? "border-l-accent-fg bg-bg-hover" : "border-l-transparent"} ${fresh ? "animate-row-in motion-reduce:animate-none" : ""}`}
    >
      <span className="font-mono text-12 text-text-subtle">
        {parts.date !== undefined && (
          <span className="sr-only">{parts.date}, </span>
        )}
        {parts.time}
        <span className="name-comma">, </span>
      </span>
      <span
        title={ev}
        className="truncate font-mono text-12-5 text-text-primary"
      >
        {ev}
        <span className="name-comma">, </span>
      </span>
      <span
        aria-hidden="true"
        title={row.app}
        className="hidden truncate text-text-muted wide:block"
      >
        {row.app}
      </span>
      <span
        aria-hidden="true"
        className="hidden font-mono text-12 text-text-muted wide:block"
      >
        {rulesColumn(row)}
      </span>
      <span className="min-w-0 justify-self-start">
        <span className="sr-only">{parts.rest}</span>
        <StatusPill pill={rowPill(row, offline)} />
      </span>
    </div>
  );
}

/** The last row: loading, an error, the end, or a stopped search (§3, §6). */
function Footer({ feed }: { feed: EventFeedView }) {
  if (feed.loadingOlder) {
    return (
      <div
        aria-hidden="true"
        className="flex h-event-row items-center gap-12 border-t border-border-divider px-16"
      >
        <span className="block h-12 w-60 rounded-4 bg-bg-control" />
        <span className="block h-12 flex-1 rounded-4 bg-bg-control" />
      </div>
    );
  }
  if (feed.olderError) {
    return (
      <div className="flex h-event-row items-center justify-center gap-10 border-t border-border-divider px-16 text-12 text-text-muted">
        Couldn't load older events.
        <RetryButton onClick={feed.loadOlder} />
      </div>
    );
  }
  if (feed.next === null) {
    return (
      <p className="m-0 flex h-event-row items-center justify-center border-t border-border-divider text-12 text-text-subtle">
        Nothing older. Events are kept for 7 days.
      </p>
    );
  }
  if (feed.fruitless >= MAX_FRUITLESS) {
    return (
      <div className="flex h-event-row items-center justify-center gap-10 border-t border-border-divider px-16 text-12 text-text-muted">
        No more matches in the next 50,000 events.
        <button
          type="button"
          onClick={feed.searchFurther}
          className="focus-ring h-compact rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
        >
          Search further
        </button>
      </div>
    );
  }
  return null;
}

export function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="focus-ring flex h-compact items-center gap-6 rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
    >
      <Icon name="retry" size={13} stroke={2} />
      Retry
    </button>
  );
}

/** The rows with a divider wherever the local date changes (spec §3). */
function itemsOf(rows: readonly EventSummary[], now: number): Item[] {
  const items: Item[] = [];
  let prev: number | undefined;
  rows.forEach((row, index) => {
    const at = Date.parse(row.receivedAt);
    if (prev !== undefined && !sameDay(prev, at)) {
      items.push({
        kind: "divider",
        key: `day-${row.id}`,
        label: dividerLabel(at, now),
      });
    }
    prev = at;
    items.push({ kind: "row", key: row.id, row, index });
  });
  return items;
}
