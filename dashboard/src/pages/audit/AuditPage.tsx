import type { AuditEntry } from "@koopla/spec/types";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { auditExportPath, auditListQuery } from "../../api/queries.js";
import { count } from "../../features/apps/format.js";
import {
  LiveRegion,
  useAnnouncer,
  type Announce,
} from "../../features/pairing/announce.js";
import { useEditingClosed } from "../../features/roles/useRoleChange.js";
import { useCan } from "../../features/roles/useYou.js";
import { useClock } from "../../ui/clock.js";
import { Icon } from "../../ui/Icon.js";
import { Log, MAX_EMPTY_READS, type LogState } from "./Log.js";
import { filtered, filtersOf, type AuditSearch } from "./search.js";
import { WebhookCard } from "./WebhookCard.js";
import { WeekCard } from "./WeekCard.js";

/** The search box's wait after typing stops (spec §4). */
export const SEARCH_DELAY_MS = 250;

/** The first page's entries that rise in, 30 ms apart (spec §2). */
const RISING = 12;
const STAGGER_MS = 30;

const SEARCH_HELP =
  "Finds app and rule ids, versions, commits, scopes, and entry or token ids.";

/**
 * The Audit log (Audit.dc.html, BORG-411 spec): every change to the hub,
 * newest first by day, with This week and the webhook stream beside it.
 */
export function AuditPage() {
  const search = useSearch({ from: "/audit" });
  const navigate = useNavigate({ from: "/audit" });
  const setSearch = useCallback(
    (patch: SearchPatch) => {
      void navigate({
        search: (s) => clean({ ...s, ...patch }),
        replace: true,
      });
    },
    [navigate],
  );
  const filters = filtersOf(search);
  const filterKey = JSON.stringify(filters);
  // While a new filter's first page loads, the last list stays on screen,
  // stale, so the tag or app button that set the filter keeps focus (spec
  // §10: focus never moves on its own). Everything below reads fresh data.
  const list = useInfiniteQuery({
    ...auditListQuery(filters),
    placeholderData: keepPreviousData,
  });
  const stale = list.isPlaceholderData;
  const shown: readonly AuditEntry[] =
    list.data?.pages.flatMap((p) => p.entries) ?? NONE;
  const entries = stale ? NONE : shown;
  const loaded = list.data !== undefined && !stale;
  const more = !stale && list.hasNextPage;
  const emptyReads =
    loaded && entries.length === 0 ? list.data.pages.length : 0;
  const [limit, setLimit] = useState({
    key: filterKey,
    reads: MAX_EMPTY_READS,
  });
  if (limit.key !== filterKey)
    setLimit({ key: filterKey, reads: MAX_EMPTY_READS });
  const olderFailed = list.isFetchNextPageError;
  const searching =
    loaded &&
    entries.length === 0 &&
    more &&
    !olderFailed &&
    emptyReads < limit.reads;
  const gaveUp =
    loaded && entries.length === 0 && more && !olderFailed && !searching;

  const { fetchNextPage, isFetchingNextPage } = list;
  const loadOlder = useCallback(() => {
    if (!isFetchingNextPage && !stale) void fetchNextPage();
  }, [fetchNextPage, isFetchingNextPage, stale]);
  // A page with no match and a next keeps reading (spec §8).
  useEffect(() => {
    if (searching && !isFetchingNextPage) void fetchNextPage();
    // emptyReads: a fast page can arrive without a render that saw it load.
  }, [searching, isFetchingNextPage, fetchNextPage, emptyReads]);

  const isFiltered = filtered(search);
  const hubEmpty = !isFiltered && loaded && entries.length === 0 && !more;
  const now = useClock(60_000);
  const [message, announce] = useAnnouncer();
  // The webhook's URL is owner-only, even to read (ADR-0038 §4): the card
  // isn't rendered for anyone else, and asks for nothing.
  const mayStream = useCan()("owner");
  useEditingClosed(announce, "owner");

  // Open Details, keyed by id, closed when the filters change. An exact id
  // search opens its one entry (spec §2).
  const [open, setOpen] = useState<{ key: string; ids: ReadonlySet<string> }>({
    key: filterKey,
    ids: new Set(),
  });
  const [opened, setOpened] = useState<string | undefined>(undefined);
  // The entry whose tag or app button set the next filter (filterFrom).
  const [carry, setCarry] = useState<{ key: string; id: string }>();
  if (open.key !== filterKey) {
    const kept = carry?.key === filterKey && open.ids.has(carry.id);
    setOpen({ key: filterKey, ids: new Set(kept ? [carry.id] : []) });
  }
  const only = entries.length === 1 ? entries[0] : undefined;
  if (
    only !== undefined &&
    search.q === only.id &&
    opened !== `${filterKey}:${only.id}`
  ) {
    setOpened(`${filterKey}:${only.id}`);
    setOpen({ key: filterKey, ids: new Set([only.id]) });
  }
  // A tag or app button filters from inside its entry, which still matches
  // the new filter: its Details stay open, so the pressed button keeps focus.
  const filterFrom = (id: string, patch: SearchPatch) => {
    setCarry({
      key: JSON.stringify(filtersOf(clean({ ...search, ...patch }))),
      id,
    });
    setSearch(patch);
  };
  const toggle = (id: string) => {
    setOpen((o) => {
      const ids = new Set(o.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { key: o.key, ids };
    });
  };

  // The first page's first entries rise in, and so does each entry that
  // arrives live; paging, refetches and filter changes don't (spec §2).
  const [rise, setRise] = useState<{
    key: string | undefined;
    newest: number;
    delays: ReadonlyMap<string, number>;
  }>({ key: undefined, newest: 0, delays: new Map() });
  const newest = entries[0]?.seq ?? 0;
  if (loaded && rise.key !== filterKey) {
    setRise({
      key: filterKey,
      newest,
      delays:
        rise.key === undefined
          ? new Map(
              entries.slice(0, RISING).map((e, i) => [e.id, i * STAGGER_MS]),
            )
          : new Map(),
    });
  } else if (loaded && newest > rise.newest) {
    setRise({
      key: filterKey,
      newest,
      delays: new Map(
        entries.filter((e) => e.seq > rise.newest).map((e) => [e.id, 0]),
      ),
    });
  }

  // After a filter or search change, say how many changes show (§4).
  const [said, setSaid] = useState({ key: filterKey, text: "" });
  if (loaded && !searching && said.key !== filterKey) {
    setSaid({
      key: filterKey,
      text:
        entries.length === 0
          ? "No changes match"
          : more
            ? `Showing the newest ${count(entries.length)} changes`
            : `${count(entries.length)} ${entries.length === 1 ? "change" : "changes"}`,
    });
  }

  const log: LogState = {
    entries: shown,
    // A stale empty state would name the new filter too soon: skeletons.
    loaded: loaded || (stale && shown.length > 0),
    stale,
    more: list.hasNextPage,
    pages: list.data?.pages.length ?? 0,
    error: list.data === undefined ? list.error : null,
    loadingOlder: isFetchingNextPage && entries.length > 0,
    olderFailed,
    searching,
    gaveUp,
    loadOlder,
    searchFurther: () => {
      setLimit((l) => ({ key: l.key, reads: l.reads + MAX_EMPTY_READS }));
    },
    retry: () => void list.refetch(),
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-16">
        <div>
          <h1
            tabIndex={-1}
            className="m-0 text-24 font-semibold tracking--25 outline-none"
          >
            Audit log
          </h1>
          <p className="m-0 mt-6 text-13 text-text-muted">
            Every change to the hub, by people, apps and the hub itself.
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-10 wide:w-auto">
          <SearchBox
            q={search.q}
            disabled={hubEmpty}
            onSearch={(q) => {
              setSearch({ q });
            }}
          />
          <ExportLink
            href={auditExportPath(filters)}
            filtered={isFiltered}
            disabled={hubEmpty}
            announce={announce}
          />
        </div>
      </div>
      <div className="grid grid-cols-1 items-start gap-14 wide:grid-cols-audit">
        <div className="flex flex-col gap-14 wide:sticky wide:top-22 wide:col-start-2 wide:row-start-1">
          <WeekCard />
          {mayStream && <WebhookCard announce={announce} />}
        </div>
        <div className="min-w-0 wide:col-start-1 wide:row-start-1">
          <Log
            log={log}
            search={search}
            hubEmpty={hubEmpty}
            now={now}
            open={open.ids}
            animate={rise.delays}
            announce={announce}
            onActor={(actor) => {
              setSearch({ actor });
            }}
            onKind={(kind, id) => {
              filterFrom(id, { kind });
            }}
            onApp={(app, id) => {
              filterFrom(id, { app });
            }}
            onToggle={toggle}
            onRemove={(which) => {
              setSearch({ [which]: undefined });
            }}
            onClearKindApp={() => {
              setSearch({ kind: undefined, app: undefined });
            }}
            onClearAll={() => {
              setSearch({
                actor: undefined,
                kind: undefined,
                app: undefined,
                q: undefined,
              });
            }}
          />
        </div>
      </div>
      <div role="status" className="sr-only">
        {said.text}
      </div>
      <LiveRegion message={message} />
    </>
  );
}

const NONE: readonly AuditEntry[] = [];

/** A change to the URL: undefined clears a member. */
type SearchPatch = { [K in keyof AuditSearch]?: AuditSearch[K] | undefined };

/** Leaves out the members a patch cleared, so the URL stays short. */
function clean(search: SearchPatch): AuditSearch {
  return Object.fromEntries(
    Object.entries(search).filter(([, v]) => v !== undefined),
  );
}

/**
 * Search (Audit.dc.html, spec §4): sets q 250 ms after typing stops, and
 * Escape clears it. It says what it can find.
 */
function SearchBox({
  q,
  disabled,
  onSearch,
}: {
  q: string | undefined;
  disabled: boolean;
  onSearch: (q: string | undefined) => void;
}) {
  const [text, setText] = useState(q ?? "");
  // The URL changed by another way, such as Clear filters.
  const [lastQ, setLastQ] = useState(q);
  if (q !== lastQ) {
    setLastQ(q);
    setText(q ?? "");
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const send = (value: string, delay: number) => {
    clearTimeout(timer.current);
    const next = value === "" ? undefined : value;
    if (delay === 0) onSearch(next);
    else
      timer.current = setTimeout(() => {
        onSearch(next);
      }, delay);
  };
  const help = useId();
  return (
    <label className="flex h-field flex-1 items-center gap-8 rounded-10 border border-border-field bg-bg-surface px-10 text-text-subtle focus-within:border-accent-fg wide:flex-none">
      <Icon name="search" size={15} stroke={2} />
      <span className="sr-only">Search the audit log</span>
      <input
        type="search"
        value={text}
        maxLength={100}
        disabled={disabled}
        placeholder="Search changes"
        title={SEARCH_HELP}
        aria-describedby={help}
        onChange={(e) => {
          setText(e.target.value);
          send(e.target.value, SEARCH_DELAY_MS);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && text !== "") {
            e.preventDefault();
            setText("");
            send("", 0);
          }
        }}
        className="min-w-0 flex-1 border-none bg-transparent font-sans text-13 text-text-primary outline-none placeholder:text-text-subtle disabled:cursor-default wide:w-audit-search wide:flex-none"
      />
      <span id={help} hidden>
        {SEARCH_HELP}
      </span>
    </label>
  );
}

/** "audit-2026-12-07.csv": today in UTC, as the hub names the file (§7). */
export function exportName(now: number): string {
  return `audit-${new Date(now).toISOString().slice(0, 10)}.csv`;
}

/** How long the ✓ file name shows after a click (spec §7). */
const EXPORTED_MS = 4_000;

/**
 * Export CSV (Audit.dc.html, spec §7): a link the session cookie
 * authenticates. Filtered, it says so, since only an unfiltered export can
 * be verified.
 */
function ExportLink({
  href,
  filtered,
  disabled,
  announce,
}: {
  href: string;
  filtered: boolean;
  disabled: boolean;
  announce: Announce;
}) {
  const [done, setDone] = useState<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const style =
    "focus-ring btn-lift flex h-field items-center rounded-10 border border-border-control bg-bg-surface px-14 text-13 no-underline";
  const label = filtered ? "Export filtered CSV" : "Export CSV";
  if (disabled)
    return (
      <button
        type="button"
        disabled
        className={`${style} cursor-default text-text-primary opacity-55`}
      >
        {label}
      </button>
    );
  return (
    <a
      href={href}
      download
      title={
        filtered
          ? "Only the entries that match. Export with no filter for a copy you can verify."
          : undefined
      }
      onClick={() => {
        const name = exportName(Date.now());
        setDone(name);
        announce(`Downloading ${name}`);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setDone(undefined);
        }, EXPORTED_MS);
      }}
      className={`${style} ${done === undefined ? "text-text-primary hover:text-text-primary" : "text-accent-fg hover:text-accent-fg"}`}
    >
      {done === undefined ? label : `✓ ${done}`}
    </a>
  );
}
