import type { AuditEntry } from "@koopla/spec/types";
import { useEffect, useRef, type ReactNode } from "react";
import type { Announce } from "../../features/pairing/announce.js";
import { Entry } from "./Entry.js";
import { problemTitle } from "../../api/errors.js";
import type { AuditActorFilter } from "../../api/queries.js";
import { RetryButton, useShownAfterDelay } from "../../ui/LoadStates.js";
import { PEOPLE, type AuditSearch } from "./search.js";
import { dayHeading, dayKey } from "./time.js";

/** Older entries start loading this far below the viewport (spec §2). */
const LOAD_MARGIN = "600px";

/** Empty reads before the page stops looking: 10 × 5,000 entries (§8). */
export const MAX_EMPTY_READS = 10;

const CHIPS: readonly {
  actor: AuditActorFilter | undefined;
  label: string;
}[] = [
  { actor: undefined, label: "Everyone" },
  { actor: PEOPLE, label: "People" },
  { actor: "app", label: "Apps" },
  { actor: "hub", label: "Hub" },
];

/** What the log has loaded, from the page's infinite query. */
export interface LogState {
  entries: readonly AuditEntry[];
  /** The first page arrived. */
  loaded: boolean;
  /** The entries are the last filter's, shown while the new one loads. */
  stale: boolean;
  /** Older entries exist past what is loaded. */
  more: boolean;
  /** Pages read so far: each one may leave the footer in reach. */
  pages: number;
  /** The first page failed, with nothing to show. */
  error: Error | null;
  loadingOlder: boolean;
  olderFailed: boolean;
  /** Short pages are being read until one matches (§8). */
  searching: boolean;
  /** MAX_EMPTY_READS reads found nothing; Search further reads on. */
  gaveUp: boolean;
  loadOlder: () => void;
  searchFurther: () => void;
  retry: () => void;
}

/**
 * The log's card (Audit.dc.html, spec §2, §4, §8): the actor chips, the
 * filter row, the entries by day, and the footer.
 */
export function Log({
  log,
  search,
  hubEmpty,
  now,
  open,
  animate,
  announce,
  onActor,
  onKind,
  onApp,
  onToggle,
  onRemove,
  onClearKindApp,
  onClearAll,
}: {
  log: LogState;
  search: AuditSearch;
  hubEmpty: boolean;
  now: number;
  open: ReadonlySet<string>;
  /** Each animating entry's delay in ms. */
  animate: ReadonlyMap<string, number>;
  announce: Announce;
  onActor: (actor: AuditActorFilter | undefined) => void;
  /** From the entry whose tag or app button was pressed, by id. */
  onKind: (kind: string, entry: string) => void;
  onApp: (app: string, entry: string) => void;
  onToggle: (id: string) => void;
  onRemove: (which: "kind" | "app") => void;
  onClearKindApp: () => void;
  onClearAll: () => void;
}) {
  const days = byDay(log.entries, now);
  return (
    <section
      aria-label="Audit log"
      aria-busy={log.stale || (!log.loaded && log.error === null)}
      className="overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <div
        role="group"
        aria-label="Who made the change"
        className="flex flex-wrap gap-6 border-b border-border-row px-16 py-12"
      >
        {CHIPS.map(({ actor, label }) => {
          const on = search.actor === actor;
          return (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              disabled={hubEmpty}
              onClick={() => {
                onActor(actor);
              }}
              className={`focus-ring min-h-24 rounded-pill border px-11 py-5 text-12 transition-colors duration-200 disabled:cursor-default disabled:opacity-55 ${on ? "border-transparent bg-text-primary text-bg-canvas" : "border-border-tag text-text-muted hover:text-text-primary"}`}
            >
              {label}
            </button>
          );
        })}
      </div>
      <FilterRow
        kind={search.kind}
        app={search.app}
        onRemove={onRemove}
        onClear={onClearKindApp}
      />
      {log.entries.length === 0 ? (
        <ListState
          log={log}
          search={search}
          hubEmpty={hubEmpty}
          onClear={onClearAll}
        />
      ) : (
        <>
          {days.map((day) => (
            <section key={day.key} aria-labelledby={`audit-day-${day.key}`}>
              <h2
                id={`audit-day-${day.key}`}
                className="m-0 px-16 pt-16 pb-6 font-mono text-11-5 font-regular tracking-50 text-text-subtle uppercase"
              >
                {day.heading}
              </h2>
              <ol className="m-0 list-none p-0">
                {day.entries.map((e) => (
                  <Entry
                    key={e.id}
                    entry={e}
                    open={open.has(e.id)}
                    onToggle={() => {
                      onToggle(e.id);
                    }}
                    onKind={(kind) => {
                      onKind(kind, e.id);
                    }}
                    onApp={(app) => {
                      onApp(app, e.id);
                    }}
                    announce={announce}
                    delay={animate.get(e.id)}
                  />
                ))}
              </ol>
            </section>
          ))}
          {log.loadingOlder && <SkeletonEntries rows={1} />}
          <Footer log={log} filtered={hasFilter(search)} />
        </>
      )}
    </section>
  );
}

const hasFilter = (s: AuditSearch) =>
  s.actor !== undefined ||
  s.kind !== undefined ||
  s.app !== undefined ||
  s.q !== undefined;

interface Day {
  /** The local date. */
  date: string;
  /** Unique: a date can show twice, so the run's first seq is in it. */
  key: string;
  heading: string;
  entries: AuditEntry[];
}

/**
 * Runs of entries on the same local date, in seq order: a date the clock
 * went back to shows its heading again (spec §2).
 */
function byDay(entries: readonly AuditEntry[], now: number): Day[] {
  const out: Day[] = [];
  // A day's key is its date, and its run's number when a clock change put
  // it twice: stable across filters, so its entries keep focus (§10).
  const runs = new Map<string, number>();
  for (const e of entries) {
    const at = Date.parse(e.at);
    const date = Number.isNaN(at) ? "unknown" : dayKey(at);
    const last = out.at(-1);
    if (last?.date === date) last.entries.push(e);
    else {
      const run = (runs.get(date) ?? 0) + 1;
      runs.set(date, run);
      out.push({
        date,
        key: run === 1 ? date : `${date}-${String(run)}`,
        heading: Number.isNaN(at) ? "Unknown date" : dayHeading(at, now),
        entries: [e],
      });
    }
  }
  return out;
}

/**
 * The footer (spec §2): loads older entries as it comes within 600px of
 * the viewport, and says when the end is reached.
 */
function Footer({ log, filtered }: { log: LogState; filtered: boolean }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const { more, loadingOlder, olderFailed, loadOlder } = log;
  const pages = log.pages;
  useEffect(() => {
    const el = ref.current;
    if (!el || !more || loadingOlder || olderFailed) return;
    if (typeof IntersectionObserver === "undefined") return;
    // A new observer after each page reports at once whether the footer is
    // still in reach, so a short page loads the next.
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((r) => r.isIntersecting)) loadOlder();
      },
      { rootMargin: LOAD_MARGIN },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [more, loadingOlder, olderFailed, loadOlder, pages]);
  return (
    <p
      ref={ref}
      className="m-0 flex flex-wrap items-center gap-10 border-t border-border-divider px-16 py-14 text-12-5 text-text-subtle"
    >
      {olderFailed ? (
        <>
          Couldn't load older entries.
          <RetryButton onClick={loadOlder} />
        </>
      ) : more ? (
        "Older entries load as you scroll"
      ) : filtered ? (
        "No older entries match."
      ) : (
        "That's every entry since the log began."
      )}
    </p>
  );
}

/** What the log says with no entries to show (spec §8). */
function ListState({
  log,
  search,
  hubEmpty,
  onClear,
}: {
  log: LogState;
  search: AuditSearch;
  hubEmpty: boolean;
  onClear: () => void;
}) {
  if (log.error !== null)
    return (
      <State title="Couldn't load the audit log.">
        <p className="m-0 text-13 text-text-muted">{problemTitle(log.error)}</p>
        <RetryButton onClick={log.retry} />
      </State>
    );
  if (!log.loaded) return <SkeletonEntries rows={6} />;
  if (log.searching)
    return (
      <div role="status" aria-label="Searching older entries…">
        <p className="m-0 px-16 pt-12 text-12 text-text-subtle">
          Searching older entries…
        </p>
        <SkeletonEntries rows={1} />
      </div>
    );
  if (hubEmpty)
    return (
      <div className="flex flex-col items-center gap-8 px-16 py-28 text-center">
        <h2 className="m-0 text-15 font-semibold">No changes yet</h2>
        <p className="m-0 text-13 text-text-muted">
          Pairing an app, applying rules or changing a setting adds the first
          entry.
        </p>
      </div>
    );
  const clear = (
    <button
      type="button"
      onClick={onClear}
      className="focus-ring h-compact rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
    >
      Clear filters
    </button>
  );
  if (log.olderFailed)
    return (
      <State title="Couldn't load older entries.">
        <RetryButton onClick={log.loadOlder} />
      </State>
    );
  if (log.gaveUp)
    return (
      <State title="No match in the newest 50,000 entries.">
        <button
          type="button"
          onClick={log.searchFurther}
          className="focus-ring h-compact rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
        >
          Search further
        </button>
      </State>
    );
  if (search.q !== undefined)
    return (
      <State title={`No changes match "${search.q}".`}>
        <p className="m-0 text-12-5 text-text-subtle">
          Search finds ids, versions and commits, not the words in each line.
        </p>
        {clear}
      </State>
    );
  if (search.app !== undefined)
    return <State title={`No changes involve "${search.app}".`}>{clear}</State>;
  return <State title="Nothing matches.">{clear}</State>;
}

function State({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-10 px-16 py-28 text-center">
      <p className="m-0 text-13 wrap-anywhere text-text-subtle">{title}</p>
      {children}
    </div>
  );
}

/**
 * Still skeleton entries after 300 ms (spec §8): a time bar, the avatar's
 * block and two text bars.
 */
function SkeletonEntries({ rows }: { rows: number }) {
  const shown = useShownAfterDelay();
  if (!shown) return null;
  return (
    <div aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="px-16">
          <div className="flex items-start gap-14 border-t border-border-divider py-12">
            <span className="mt-8 block h-10 w-32 rounded-4 bg-bg-control" />
            <span className="block size-28 rounded-4 bg-bg-control" />
            <span className="flex flex-1 flex-col gap-8 pt-4">
              <span className="block h-12 w-skeleton-long rounded-4 bg-bg-control" />
              <span className="block h-12 w-skeleton-short rounded-4 bg-bg-control" />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The filter row (spec §4): "Only [rule ×] changes that involve [shop ×]". */
function FilterRow({
  kind,
  app,
  onRemove,
  onClear,
}: {
  kind: string | undefined;
  app: string | undefined;
  onRemove: (which: "kind" | "app") => void;
  onClear: () => void;
}) {
  // Focus moves after the render that removed the chip (spec §4).
  const focusAfter = useRef<"kind" | "app" | "all">(undefined);
  useEffect(() => {
    const removed = focusAfter.current;
    if (removed === undefined) return;
    focusAfter.current = undefined;
    const next =
      removed === "all"
        ? null
        : document.querySelector<HTMLButtonElement>(
            `[data-audit-filter]:not([data-audit-filter="${removed}"])`,
          );
    if (next) next.focus();
    else
      document.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  });
  if (kind === undefined && app === undefined) return null;
  const remove = (which: "kind" | "app") => {
    focusAfter.current = which;
    onRemove(which);
  };
  const kindChip = kind !== undefined && (
    <FilterChip
      which="kind"
      value={kind}
      onRemove={() => {
        remove("kind");
      }}
    />
  );
  const appChip = app !== undefined && (
    <FilterChip
      which="app"
      value={app}
      onRemove={() => {
        remove("app");
      }}
    />
  );
  return (
    <div className="flex flex-wrap items-center gap-6 border-b border-border-row px-16 py-8 text-12-5 text-text-muted">
      <span>Only</span>
      {kindChip}
      {kind !== undefined && <span>changes</span>}
      {app !== undefined && (
        <span>
          {kind === undefined ? "changes that involve" : "that involve"}
        </span>
      )}
      {appChip}
      <button
        type="button"
        onClick={() => {
          focusAfter.current = "all";
          onClear();
        }}
        className="focus-ring ml-4 min-h-24 rounded-4 px-4 text-12-5 text-text-secondary underline decoration-dotted underline-offset-2 hover:decoration-solid"
      >
        Clear filters
      </button>
    </div>
  );
}

function FilterChip({
  which,
  value,
  onRemove,
}: {
  which: "kind" | "app";
  value: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      data-audit-filter={which}
      aria-label={`Remove filter: ${which} ${value}`}
      title={value}
      onClick={onRemove}
      className="focus-ring inline-flex min-h-24 max-w-full items-center gap-6 rounded-5 border border-border-tag px-7 py-2 font-mono text-11 text-text-secondary hover:border-border-hover hover:text-text-primary"
    >
      <span className="truncate">{value}</span>
      <span aria-hidden="true">×</span>
    </button>
  );
}
