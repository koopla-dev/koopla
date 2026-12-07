import type {
  CompatFinding,
  ContractComparison,
  ManifestDetail,
} from "@koopla/spec/types";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { problemTitle } from "../../api/errors.js";
import { count, plural } from "../../features/apps/format.js";
import type { Announce } from "../../features/pairing/announce.js";
import { RetryButton, useShownAfterDelay } from "../../ui/LoadStates.js";
import { versionText } from "../../ui/version.js";
import {
  changed,
  findingsOf,
  firstPart,
  groupChanges,
  onlyBreaking,
  PARTS,
  partCounts,
  partFindings,
  type ChangeGroup,
  type ManifestDoc,
  type SchemaPart,
} from "./changes.js";
import { ChangeList } from "./ChangeList.js";
import { DiffView, type PartDiff } from "./DiffView.js";
import { annotate, diffSchemas, partSchema, rowOf } from "./schemaDiff.js";
import type { ContractsSearch } from "./search.js";

/** "add_row, action, 3 breaking and 1 safe change" (spec §10). */
export function countWords(breaking: number, safe: number): string {
  const changes = (n: number) => (n === 1 ? "change" : "changes");
  if (breaking > 0 && safe > 0)
    return `${count(breaking)} breaking and ${count(safe)} safe ${changes(safe)}`;
  if (breaking > 0) return `${count(breaking)} breaking ${changes(breaking)}`;
  if (safe > 0) return `${count(safe)} safe ${changes(safe)}`;
  return "unchanged";
}

const groupKey = (g: { kind: string; name: string }) => `${g.kind}:${g.name}`;

/**
 * Changes and the schema diff (spec §5, §6): the toolbar with Breaking
 * only, one tab per action and event, the part switch, the change list
 * and the diff of the part shown.
 */
export function ChangesSection({
  first,
  from,
  to,
  comparison,
  fromDoc,
  toDoc,
  search,
  setSearch,
  announce,
}: {
  /** The app has had one current version: nothing is compared. */
  first: boolean;
  from: string | undefined;
  to: string;
  comparison: UseQueryResult<ContractComparison>;
  fromDoc: UseQueryResult<ManifestDetail>;
  toDoc: UseQueryResult<ManifestDetail>;
  search: ContractsSearch;
  setSearch: (patch: Partial<ContractsSearch>) => void;
  announce: Announce;
}) {
  const report = first ? undefined : comparison.data?.report;
  const fromManifest = first ? undefined : fromDoc.data?.manifest;
  const toManifest = toDoc.data?.manifest;
  const docsIn =
    toManifest !== undefined && (first || fromManifest !== undefined);
  const all = useMemo(
    () => groupChanges(report, fromManifest, toManifest),
    [report, fromManifest, toManifest],
  );
  const breakingTotal =
    report?.findings.filter((f) => f.effect === "breaking").length ?? 0;
  const total = report?.findings.length ?? 0;
  const only = search.only === "breaking";
  const visible = only ? onlyBreaking(all) : all;
  const withChanges = visible.filter(changed);
  const unchanged = only ? [] : visible.filter((g) => !changed(g));

  // The URL's group, if it names one; an unknown one is dropped once the
  // documents say every group there is (spec §9).
  const asked =
    search.action !== undefined
      ? { kind: "action", name: search.action }
      : search.event !== undefined
        ? { kind: "event", name: search.event }
        : undefined;
  const askedGroup =
    asked && visible.find((g) => groupKey(g) === groupKey(asked));
  const unknown =
    asked !== undefined &&
    docsIn &&
    !all.some((g) => groupKey(g) === groupKey(asked));
  useEffect(() => {
    if (unknown) setSearch({ action: undefined, event: undefined });
  }, [unknown, setSearch]);

  const [showUnchanged, setShowUnchanged] = useState<boolean | undefined>(
    undefined,
  );
  const unchangedOpen =
    first ||
    withChanges.length === 0 ||
    (askedGroup !== undefined && !changed(askedGroup)) ||
    (showUnchanged ?? false);
  const tabs = unchangedOpen ? [...withChanges, ...unchanged] : withChanges;
  const selected = askedGroup ?? tabs[0];

  const [parts, setParts] = useState<ReadonlyMap<string, SchemaPart>>(
    new Map(),
  );
  const part = selected
    ? (parts.get(groupKey(selected)) ?? firstPart(selected))
    : undefined;
  const [flash, setFlash] = useState<{ finding: CompatFinding; n: number }>();

  const diffs = useMemo(() => {
    const out = new Map<SchemaPart, PartDiff>();
    if (!selected || !toManifest) return out;
    for (const p of PARTS[selected.kind])
      out.set(
        p,
        partDiff(selected, p, first ? undefined : fromManifest, toManifest),
      );
    return out;
  }, [selected, first, fromManifest, toManifest]);

  const tablist = useId();
  if (first)
    return (
      <Section>
        <GroupTabs
          id={tablist}
          tabs={tabs}
          selected={selected}
          counts={false}
          onSelect={(g) => {
            setSearch(groupPatch(g));
          }}
        />
        <Panel
          tablist={tablist}
          group={selected}
          part={part}
          setPart={(p) => {
            if (selected) setParts(new Map(parts).set(groupKey(selected), p));
          }}
          counts={false}
          diff={part && diffs.get(part)}
          loading={toDoc.isPending}
          docError={toDoc.isError ? toDoc : undefined}
          from={undefined}
          to={to}
          single
          breakingOnly={false}
          flash={flash}
          onShow={() => undefined}
          diffs={diffs}
        />
      </Section>
    );

  if (comparison.isError)
    return (
      <Section>
        <div className="flex flex-wrap items-center gap-12 px-20 py-18">
          <p className="m-0 text-13 text-text-muted">
            Couldn&apos;t compare {versionText(from ?? "")} with{" "}
            {versionText(to)}. {problemTitle(comparison.error)}
          </p>
          <RetryButton onClick={() => void comparison.refetch()} />
        </div>
      </Section>
    );

  const pair = `${versionText(from ?? "")} → ${versionText(to)}`;
  return (
    <Section>
      <div className="flex flex-wrap items-center justify-between gap-12 px-20 pt-14 pb-10">
        <div className="flex flex-wrap items-baseline gap-10">
          <h3 className="m-0 text-14 font-medium">Changes</h3>
          {report === undefined ? (
            <LoadingBar />
          ) : (
            <span className="flex flex-wrap gap-10 text-12-5 text-text-muted">
              {total === 0 ? (
                <span>no changes · {pair}</span>
              ) : (
                <>
                  <span>
                    <span
                      className={breakingTotal > 0 ? "text-status-danger" : ""}
                    >
                      {count(breakingTotal)} breaking
                    </span>{" "}
                    · {count(total - breakingTotal)} safe · {pair}
                  </span>
                </>
              )}
            </span>
          )}
        </div>
        <button
          type="button"
          aria-pressed={only}
          disabled={report === undefined || (breakingTotal === 0 && !only)}
          title={
            report !== undefined && breakingTotal === 0 && !only
              ? "No breaking changes between these versions"
              : undefined
          }
          onClick={() => {
            const on = !only;
            setSearch({ only: on ? "breaking" : undefined });
            if (on && report) announce(onlyWords(all));
          }}
          className={`focus-ring h-compact rounded-8 border px-10 text-12-5 transition-colors duration-200 disabled:cursor-default disabled:opacity-55 ${only ? "border-transparent bg-text-primary text-bg-canvas" : "border-border-control text-text-muted hover:text-text-primary"}`}
        >
          Breaking only
        </button>
      </div>
      {report === undefined ? (
        <TabsSkeleton />
      ) : all.length === 0 && docsIn ? (
        <Note>This version declares no actions or events.</Note>
      ) : only && breakingTotal === 0 ? (
        <div className="flex flex-wrap items-center gap-10 px-20 pb-14">
          <p className="m-0 text-13 text-text-muted">
            No breaking changes between {versionText(from ?? "")} and{" "}
            {versionText(to)}.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearch({ only: undefined });
            }}
            className="focus-ring rounded-2 text-13 text-accent-fg hover:text-accent-hover"
          >
            Show all changes
          </button>
        </div>
      ) : (
        <>
          {total === 0 && (
            <Note>These versions declare the same actions and events.</Note>
          )}
          <GroupTabs
            id={tablist}
            tabs={tabs}
            selected={selected}
            counts
            onSelect={(g) => {
              setSearch(groupPatch(g));
            }}
            unchanged={
              !only && unchanged.length > 0 && withChanges.length > 0
                ? {
                    count: unchanged.length,
                    open: unchangedOpen,
                    toggle: () => {
                      setShowUnchanged(!unchangedOpen);
                    },
                  }
                : undefined
            }
          />
          <Panel
            tablist={tablist}
            group={selected}
            part={part}
            setPart={(p) => {
              if (selected) setParts(new Map(parts).set(groupKey(selected), p));
            }}
            counts
            diff={part && diffs.get(part)}
            loading={toDoc.isPending || fromDoc.isPending}
            docError={
              toDoc.isError ? toDoc : fromDoc.isError ? fromDoc : undefined
            }
            from={from}
            to={to}
            single={selected !== undefined && !changed(selected)}
            breakingOnly={only}
            flash={flash}
            onShow={(f, p) => {
              if (selected && p !== part)
                setParts(new Map(parts).set(groupKey(selected), p));
              setFlash((x) => ({ finding: f, n: (x?.n ?? 0) + 1 }));
            }}
            diffs={diffs}
          />
        </>
      )}
    </Section>
  );
}

/** The URL patch that selects a group. */
function groupPatch(g: ChangeGroup): Partial<ContractsSearch> {
  return g.kind === "action"
    ? { action: g.name, event: undefined }
    : { event: g.name, action: undefined };
}

/** "Showing 4 breaking changes in 2 actions." (spec §10) */
function onlyWords(groups: readonly ChangeGroup[]): string {
  const broken = onlyBreaking(groups);
  const n = broken.reduce((s, g) => s + g.breaking, 0);
  const actions = broken.filter((g) => g.kind === "action").length;
  const events = broken.length - actions;
  const where = [
    actions > 0 ? plural(actions, "action") : undefined,
    events > 0 ? plural(events, "event") : undefined,
  ]
    .filter((x) => x !== undefined)
    .join(" and ");
  return `Showing ${plural(n, "breaking change")} in ${where}.`;
}

/** One part of a group drawn as rows, with what the view needs to say. */
function partDiff(
  g: ChangeGroup,
  p: SchemaPart,
  from: ManifestDoc | undefined,
  to: ManifestDoc,
): PartDiff {
  const before = from && partSchema(from, g.kind, g.name, p);
  const after = partSchema(to, g.kind, g.name, p);
  return {
    rows: annotate(
      diffSchemas(before?.schema, after?.schema),
      partFindings(g, p),
    ),
    cut: (before?.cut ?? false) || (after?.cut ?? false),
    notInFrom: from !== undefined && before === undefined,
    notInTo: after === undefined,
  };
}

function Section({ children }: { children: ReactNode }) {
  return <div>{children}</div>;
}

function Note({ children }: { children: ReactNode }) {
  return <p className="m-0 px-20 pb-12 text-13 text-text-muted">{children}</p>;
}

function LoadingBar() {
  const shown = useShownAfterDelay();
  return shown ? (
    <span
      aria-hidden="true"
      className="block h-10 w-skeleton-short rounded-4 bg-bg-control"
    />
  ) : null;
}

function TabsSkeleton() {
  const shown = useShownAfterDelay();
  return (
    <div
      aria-busy="true"
      aria-label="Actions and events"
      role="region"
      className="flex gap-12 border-b border-border-row px-20 py-12"
    >
      {shown &&
        [0, 1].map((i) => (
          <span
            key={i}
            aria-hidden="true"
            className="block h-12 w-skeleton-short rounded-4 bg-bg-control"
          />
        ))}
    </div>
  );
}

/**
 * The group tabs (spec §5.2): the board's mono tabs with counts, wrapping
 * onto more rows; unchanged groups behind a button. Automatic activation:
 * ← → Home End move and select (spec §10).
 */
function GroupTabs({
  id,
  tabs,
  selected,
  counts,
  onSelect,
  unchanged,
}: {
  id: string;
  tabs: readonly ChangeGroup[];
  selected: ChangeGroup | undefined;
  counts: boolean;
  onSelect: (g: ChangeGroup) => void;
  unchanged?: { count: number; open: boolean; toggle: () => void } | undefined;
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const at = tabs.findIndex(
    (g) => selected && groupKey(g) === groupKey(selected),
  );
  const firstUnchanged = tabs.findIndex((g) => !changed(g));
  // Arrow keys, Home and End move between tabs and select (APG tabs,
  // automatic activation).
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const to = {
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      Home: 0,
      End: tabs.length - 1,
    }[e.key];
    if (to === undefined || tabs.length === 0) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length];
    if (!next) return;
    onSelect(next);
    refs.current.get(groupKey(next))?.focus();
  };
  return (
    <div className="flex flex-wrap items-center gap-4 border-b border-border-row px-20">
      <div
        role="tablist"
        aria-label="Actions and events"
        id={id}
        className="contents"
      >
        {tabs.map((g, i) => {
          const on = i === at;
          const k = groupKey(g);
          const words = countWords(g.breaking, g.safe);
          return (
            <span key={k} className="contents">
              {counts && i === firstUnchanged && i > 0 && (
                <span
                  aria-hidden="true"
                  className="mx-4 h-tab-divider w-1 bg-border-control"
                />
              )}
              <button
                ref={(el) => {
                  if (el) refs.current.set(k, el);
                  else refs.current.delete(k);
                }}
                type="button"
                role="tab"
                id={`${id}-${k}`}
                aria-selected={on}
                aria-controls={`${id}-panel`}
                // The visible words first (WCAG 2.5.3): name, "event", count.
                aria-label={`${g.name}${g.kind === "event" ? ", event" : ""}${counts && changed(g) ? `, ${words}` : ""}${g.kind === "action" ? ", action" : ""}`}
                tabIndex={on ? 0 : -1}
                onKeyDown={onKeyDown}
                onClick={() => {
                  onSelect(g);
                }}
                className={`focus-inset flex min-h-24 items-center gap-6 border-b-2 px-12 py-9 font-mono text-13 ${on ? "border-accent-default text-text-primary" : "border-transparent text-text-subtle hover:text-text-primary"}`}
              >
                <span className="max-w-group-tab truncate">{g.name}</span>{" "}
                {g.kind === "event" && (
                  <span className="font-sans text-11 text-text-subtle">
                    event
                  </span>
                )}
                {counts && changed(g) && (
                  <span
                    aria-hidden="true"
                    className={`text-11 ${g.breaking > 0 ? "text-status-danger" : "text-accent-fg"}`}
                  >
                    {g.breaking > 0
                      ? `✕ ${count(g.breaking)}`
                      : `✓ ${count(g.safe)}`}
                  </span>
                )}
              </button>
            </span>
          );
        })}
      </div>
      {unchanged && (
        <button
          type="button"
          aria-expanded={unchanged.open}
          onClick={unchanged.toggle}
          className="focus-inset rounded-4 px-8 py-9 text-12-5 text-text-muted hover:text-text-primary"
        >
          {unchanged.open
            ? "Hide unchanged"
            : `Show ${count(unchanged.count)} unchanged`}
        </button>
      )}
    </div>
  );
}

/** The selected group's panel: part switch, change list and diff. */
function Panel({
  tablist,
  group,
  part,
  setPart,
  counts,
  diff,
  diffs,
  loading,
  docError,
  from,
  to,
  single,
  breakingOnly,
  flash,
  onShow,
}: {
  tablist: string;
  group: ChangeGroup | undefined;
  part: SchemaPart | undefined;
  setPart: (p: SchemaPart) => void;
  counts: boolean;
  diff: PartDiff | undefined;
  diffs: ReadonlyMap<SchemaPart, PartDiff>;
  loading: boolean;
  docError: UseQueryResult<ManifestDetail> | undefined;
  from: string | undefined;
  to: string;
  single: boolean;
  breakingOnly: boolean;
  flash: { finding: CompatFinding; n: number } | undefined;
  onShow: (f: CompatFinding, part: SchemaPart) => void;
}) {
  if (!group || !part) return null;
  const k = groupKey(group);
  return (
    <div
      role="tabpanel"
      id={`${tablist}-panel`}
      aria-labelledby={`${tablist}-${k}`}
    >
      <div className="px-20 pt-12">
        {group.kind === "action" ? (
          <div className="inline-flex rounded-8 bg-bg-control p-2">
            {PARTS.action.map((p) => {
              const c = partCounts(group, p);
              const on = p === part;
              const has = counts && c.breaking + c.safe > 0;
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${p}${has ? `, ${countWords(c.breaking, c.safe)}` : ""}`}
                  onClick={() => {
                    setPart(p);
                  }}
                  className={`focus-ring flex min-h-24 items-center gap-6 rounded-6 px-10 font-mono text-12 ${on ? "bg-bg-selected text-text-primary" : "text-text-muted hover:text-text-primary"}`}
                >
                  {p}
                  {has && (
                    <span
                      aria-hidden="true"
                      className={
                        c.breaking > 0 ? "text-status-danger" : "text-accent-fg"
                      }
                    >
                      {c.breaking > 0
                        ? `✕ ${count(c.breaking)}`
                        : `✓ ${count(c.safe)}`}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="m-0 flex min-h-24 items-center font-mono text-12 text-text-subtle">
            payload
          </p>
        )}
      </div>
      {findingsOf(group).length > 0 && (
        <ChangeList
          key={k}
          group={group}
          breakingOnly={breakingOnly}
          drawn={(f, p) => {
            const d = diffs.get(p);
            return d !== undefined && rowOf(d.rows, f) !== -1;
          }}
          onShow={onShow}
        />
      )}
      <DiffView
        key={`${k}:${part}`}
        group={group}
        part={part}
        diff={diff}
        loading={loading}
        error={docError}
        from={from}
        to={to}
        single={single}
        breakingOnly={breakingOnly}
        flash={flash}
      />
    </div>
  );
}
