import type { EventStats } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError } from "../../api/errors.js";
import { eventStatsQuery, type EventRange } from "../../api/queries.js";
import { count } from "../../features/apps/format.js";
import {
  PAGE_HOLD,
  useEventFeed,
  useOfflineApps,
} from "../../features/events/useEventFeed.js";
import { LiveRegion, useAnnouncer } from "../../features/pairing/announce.js";
import { useHubStatus } from "../../live/live.js";
import { useClock } from "../../ui/clock.js";
import { Chart, RANGE } from "./Chart.js";
import { Detail } from "./Detail.js";
import { EventList, MAX_FRUITLESS, RetryButton } from "./EventList.js";
import { listSelection } from "../../features/events/replay.js";
import { ReplayBar } from "./ReplayBar.js";
import {
  chipsOf,
  filtered,
  queryOf,
  toggleChip,
  type EventsSearch,
} from "./search.js";
import { FilterRow, Toolbar } from "./Toolbar.js";

/** The detail waits this long after a key moves the selection (spec §7). */
const KEY_DELAY_MS = 150;

const RANGES: readonly EventRange[] = ["15m", "1h", "24h", "7d"];

/** The docs the empty hub links to (spec §6). */
const DOCS_URL = "https://koopla.dev/docs";

/**
 * Events (Events.dc.html, BORG-405 spec): the header's numbers, the chart,
 * the live list and the detail of the selected event.
 */
export function EventsPage() {
  const search = useSearch({ from: "/events" });
  const navigate = useNavigate({ from: "/events" });
  const setSearch = (patch: SearchPatch) => {
    void navigate({
      search: (s) => clean({ ...s, ...patch }),
      replace: true,
    });
  };

  const range: EventRange = search.range ?? "1h";
  const query = queryOf(search);
  const [paused, setPaused] = useState(false);
  const [focusedRow, setFocusedRow] = useState<string | undefined>(undefined);
  const selected = search.event;
  const keep = [selected, focusedRow].filter(
    (id): id is string => id !== undefined,
  );
  const feed = useEventFeed(query, { hold: PAGE_HOLD, paused, keep });
  const stats = useQuery(eventStatsQuery(range));
  const offline = useOfflineApps();
  const now = useClock(60_000);
  const connected = useHubStatus().phase === "online";
  const [message, announce] = useAnnouncer();
  const searchRef = useRef<HTMLInputElement>(null);

  // The detail follows the keyboard 150 ms late, a click at once (§7).
  const [shownId, setShownId] = useState(selected);
  const [keyed, setKeyed] = useState(false);
  const keyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(keyTimer.current);
    },
    [],
  );
  const detailId = keyed ? shownId : selected;
  const select = (id: string, viaKeys: boolean) => {
    clearTimeout(keyTimer.current);
    if (viaKeys) {
      if (!keyed) setShownId(detailId);
      setKeyed(true);
      keyTimer.current = setTimeout(() => {
        setShownId(id);
        setKeyed(false);
      }, KEY_DELAY_MS);
    } else {
      setKeyed(false);
    }
    setSearch({ event: id });
  };

  // Resume, and every filter, search or range change, scroll to the top.
  const filterKey = JSON.stringify([query, range]);
  const [scroll, setScroll] = useState({ key: filterKey, n: 0 });
  if (scroll.key !== filterKey) setScroll({ key: filterKey, n: scroll.n + 1 });
  const resume = () => {
    setPaused(false);
    setScroll((s) => ({ ...s, n: s.n + 1 }));
  };

  // After a filter, search or range change, say how many events show (§4).
  const [said, setSaid] = useState({ key: filterKey, text: "" });
  if (feed.loaded && said.key !== filterKey) {
    setSaid({
      key: filterKey,
      text:
        feed.rows.length === 0
          ? "No events"
          : `${count(feed.rows.length)} ${feed.rows.length === 1 ? "event" : "events"}`,
    });
  }

  // The batch bar replays the list's own filter (spec §12.6). It stays while
  // it has something to say, even once its rows have left the list.
  const batch = listSelection(query);
  const batchKey = JSON.stringify(batch);
  const [barBusy, setBarBusy] = useState(false);

  const { ref: paneRef, style: paneStyle } = useFillHeight();
  const isFiltered = filtered(search);
  const hubEmpty =
    !isFiltered && feed.loaded && feed.rows.length === 0 && feed.next === null;

  const clearFilters = () => {
    setSearch({
      q: undefined,
      status: undefined,
      app: undefined,
      rule: undefined,
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-16">
        <div>
          <h1
            tabIndex={-1}
            className="m-0 text-24 font-semibold tracking--25 outline-none"
          >
            Events
          </h1>
          <StatsLine range={range} stats={stats.data} />
        </div>
        <div className="flex flex-wrap items-center gap-10">
          <div
            role="group"
            aria-label="Range"
            className="flex gap-2 rounded-10 border border-border-default bg-bg-surface p-3"
          >
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={r === range}
                onClick={() => {
                  setSearch({ range: r === "1h" ? undefined : r });
                }}
                className={`focus-ring rounded-7 px-12 py-6 text-12-5 transition-colors duration-200 ${r === range ? "bg-text-primary text-bg-canvas" : "text-text-muted hover:text-text-primary"}`}
              >
                {r}
              </button>
            ))}
          </div>
          <LiveToggle
            paused={paused}
            connected={connected}
            onToggle={() => {
              if (paused) resume();
              else setPaused(true);
            }}
          />
        </div>
      </div>
      <Chart
        range={range}
        stats={stats.data}
        error={stats.isError}
        onRetry={() => void stats.refetch()}
      />
      <div
        ref={paneRef}
        className="grid grid-cols-1 gap-14 wide:grid-cols-events"
      >
        <section
          aria-label="Event list"
          className="flex h-events-narrow min-h-events-pane flex-col overflow-hidden rounded-16 border border-border-default bg-bg-surface"
          style={paneStyle}
        >
          <Toolbar
            q={search.q}
            status={search.status}
            disabled={hubEmpty}
            inputRef={searchRef}
            onSearch={(q) => {
              setSearch({ q });
            }}
            onAll={() => {
              setSearch({ status: undefined });
            }}
            onChip={(chip) => {
              setSearch({ status: toggleChip(search.status, chip) });
            }}
          />
          <FilterRow
            app={search.app}
            rule={search.rule}
            onRemove={(which) => {
              setSearch({ [which]: undefined });
            }}
            onClear={clearFilters}
          />
          {chipsOf(search.status).has("failed") &&
            (feed.rows.length > 0 || barBusy) && (
              <ReplayBar
                key={batchKey}
                select={batch}
                onRefetch={feed.retry}
                onBusy={setBarBusy}
                announce={announce}
              />
            )}
          <div
            aria-hidden="true"
            className="hidden grid-cols-event-row gap-12 px-16 py-10 font-mono text-11 tracking-40 text-text-subtle wide:grid"
          >
            <span>TIME</span>
            <span>EVENT</span>
            <span>FROM</span>
            <span>RULES</span>
            <span>STATUS</span>
          </div>
          <EventList
            feed={feed}
            offline={offline}
            now={now}
            selected={selected}
            onSelect={select}
            onFocusRow={setFocusedRow}
            onResume={resume}
            scrollKey={scroll.n}
            empty={
              <ListState
                feed={feed}
                search={search}
                hubEmpty={hubEmpty}
                onClear={clearFilters}
              />
            }
          />
        </section>
        <Detail
          id={detailId}
          row={feed.rows.find((r) => r.id === detailId)}
          offline={offline}
          now={now}
          onApp={(app) => {
            setSearch({ app });
          }}
          onRule={(rule) => {
            setSearch({ rule });
          }}
          onClear={() => {
            setSearch({ event: undefined });
          }}
          announce={announce}
          className="min-h-events-pane rounded-16 border border-border-default bg-bg-surface"
          style={paneStyle}
        />
      </div>
      <div role="status" className="sr-only">
        {said.text}
      </div>
      <LiveRegion message={message} />
    </>
  );
}

/** A change to the URL: undefined clears a member. */
type SearchPatch = { [K in keyof EventsSearch]?: EventsSearch[K] | undefined };

/** Leaves out the members a patch cleared, so the URL stays short. */
function clean(search: SearchPatch): EventsSearch {
  return Object.fromEntries(
    Object.entries(search).filter(([, v]) => v !== undefined),
  );
}

/**
 * The header's numbers (spec §2): events, the share delivered first try in
 * accent, and failures in danger, for the range. Hub-wide: list filters
 * don't change them.
 */
function StatsLine({
  range,
  stats,
}: {
  range: EventRange;
  stats: EventStats | undefined;
}) {
  // Empty, it keeps one line's height, so the chart below doesn't move.
  if (stats === undefined)
    return (
      <p aria-hidden="true" className="m-0 mt-6 text-13 text-text-muted">
        {"\u00a0"}
      </p>
    );
  const rate = stats.deliveredFirstTry;
  return (
    <p className="m-0 mt-6 flex flex-wrap gap-14 text-13 text-text-muted">
      <span>
        <span className="text-text-primary">{count(stats.events)}</span> events
        in {RANGE[range].name}
      </span>
      {rate !== null && (
        <span>
          <span className="text-accent-fg">{firstTry(rate)}</span> delivered
          first try
        </span>
      )}
      <span>
        <span
          className={
            stats.failed > 0 ? "text-status-danger" : "text-text-muted"
          }
        >
          {count(stats.failed)}
        </span>{" "}
        failed
      </span>
    </p>
  );
}

/** One decimal, rounded down, so it reads 100% only when it is 1 (§2). */
export function firstTry(rate: number): string {
  if (rate >= 1) return "100%";
  return `${(Math.floor(rate * 1000) / 10).toFixed(1)}%`;
}

/**
 * The Live toggle (spec §2): its text is the state, and its name adds the
 * action, "Live, pause", so the name holds the visible label (WCAG 2.5.3).
 * The name is set whole: a flex button's hidden text would gain a space
 * before its comma in Chrome.
 */
function LiveToggle({
  paused,
  connected,
  onToggle,
}: {
  paused: boolean;
  connected: boolean;
  onToggle: () => void;
}) {
  const beating = !paused && connected;
  return (
    <button
      type="button"
      aria-label={paused ? "Paused, resume" : "Live, pause"}
      onClick={onToggle}
      className={`focus-ring btn-lift flex h-search items-center gap-8 rounded-10 border bg-bg-surface px-12 text-13 text-text-primary ${paused ? "border-border-control" : "border-accent-fg/55"}`}
    >
      <span
        aria-hidden="true"
        className={`size-dot rounded-circle ${beating ? "animate-beat bg-accent-fg motion-reduce:animate-none" : "bg-text-disabled"}`}
      />
      {paused ? "Paused" : "Live"}
    </button>
  );
}

/** What the list says with no rows (spec §6). */
function ListState({
  feed,
  search,
  hubEmpty,
  onClear,
}: {
  feed: ReturnType<typeof useEventFeed>;
  search: EventsSearch;
  hubEmpty: boolean;
  onClear: () => void;
}) {
  if (feed.error) {
    return (
      <State title="Couldn't load events.">
        <p className="m-0 text-13 text-text-muted">
          {feed.error instanceof ApiError
            ? (feed.error.problem?.title ?? feed.error.message)
            : feed.error.message}
        </p>
        <RetryButton onClick={feed.retry} />
      </State>
    );
  }
  const searching =
    !feed.loaded ||
    (feed.next !== null && feed.fruitless < MAX_FRUITLESS && !feed.olderError);
  if (searching) {
    return (
      <Skeleton label={feed.loaded ? "Searching older events…" : undefined} />
    );
  }
  if (hubEmpty) {
    return (
      <State title="No events yet" heading>
        <p className="m-0 text-13 text-text-muted">
          Events show up here the moment an app publishes one.
        </p>
        <a
          href={DOCS_URL}
          className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
        >
          How events work
        </a>
      </State>
    );
  }
  const clear = (
    <button
      type="button"
      onClick={onClear}
      className="focus-ring h-compact rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
    >
      Clear filters
    </button>
  );
  if (feed.olderError) {
    return (
      <State title="Couldn't load older events.">
        <RetryButton onClick={feed.loadOlder} />
      </State>
    );
  }
  if (feed.next !== null) {
    return (
      <State title="No match in the newest 50,000 events.">
        <button
          type="button"
          onClick={feed.searchFurther}
          className="focus-ring h-compact rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
        >
          Search further
        </button>
      </State>
    );
  }
  const only =
    search.q === undefined && search.status === undefined
      ? search.app !== undefined && search.rule === undefined
        ? `No events involve "${search.app}" in the last 7 days.`
        : search.rule !== undefined && search.app === undefined
          ? `No events for rule "${search.rule}" in the last 7 days.`
          : undefined
      : undefined;
  return (
    <State title={only ?? "No events match these filters."}>{clear}</State>
  );
}

function State({
  title,
  heading = false,
  children,
}: {
  title: string;
  heading?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-10 px-16 py-26 text-center">
      {heading ? (
        <h2 className="m-0 text-15 font-semibold">{title}</h2>
      ) : (
        <p className="m-0 text-13 text-text-subtle">{title}</p>
      )}
      {children}
    </div>
  );
}

/** Nothing for 300 ms, then 8 still skeleton rows (spec §6). */
function Skeleton({ label }: { label: string | undefined }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setShown(true);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, []);
  return (
    <div aria-busy="true" role="status" aria-label={label ?? "Loading events"}>
      {label !== undefined && (
        <p className="m-0 px-16 py-12 text-12 text-text-subtle">{label}</p>
      )}
      {shown &&
        Array.from({ length: 8 }, (_, i) => (
          <div
            key={i}
            aria-hidden="true"
            className="flex h-event-row items-center gap-12 border-t border-border-divider px-16"
          >
            <span className="block h-12 w-60 rounded-4 bg-bg-control" />
            <span className="block h-12 flex-1 rounded-4 bg-bg-control" />
            <span className="block h-12 w-60 rounded-4 bg-bg-control" />
          </div>
        ))}
    </div>
  );
}

/**
 * The list and the detail run to the bottom of the viewport, leaving main's
 * 32px bottom padding, and never shorter than 480px (spec §2). Below the
 * wide breakpoint the list is 60vh and the detail follows it.
 */
function useFillHeight(): {
  ref: (el: HTMLDivElement | null) => void;
  style: { height: string } | undefined;
} {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const wide =
        typeof window.matchMedia !== "function" ||
        window.matchMedia("(width >= 780px)").matches;
      if (!wide) {
        setHeight(undefined);
        return;
      }
      const top = el.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.max(480, Math.round(window.innerHeight - top - 32)));
    };
    measure();
    window.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    const main = el.parentElement;
    if (main) observer?.observe(main);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [el]);
  return {
    ref: setEl,
    style: height === undefined ? undefined : { height: `${String(height)}px` },
  };
}
