import { Link } from "@tanstack/react-router";
import { Fragment, type RefObject } from "react";
import { perMinute } from "../../features/apps/format.js";
import { groupKey, type Grouping } from "../../features/apps/groups.js";
import { MARK } from "../../features/apps/health.js";
import type { AppView } from "../../features/apps/view.js";
import { Icon } from "../../ui/Icon.js";
import { StatusMark } from "../../ui/StatusMark.js";
import { appsSearch, type AppsSearch, type SearchPatch } from "./search.js";

interface AppListProps {
  /** Every app, problems first. */
  all: readonly AppView[];
  /** The apps that pass the filter. */
  shown: readonly AppView[];
  grouping: Grouping;
  /** Group headers and the Group select: 9+ apps and 2+ groups (spec §3). */
  grouped: boolean;
  selected: string | undefined;
  search: AppsSearch;
  onSearch: (patch: SearchPatch, replace: boolean) => void;
  onClear: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

/** The left column (AppsTable.dc.html): filter, group select and the list. */
export function AppList({
  all,
  shown,
  grouping,
  grouped,
  selected,
  search,
  onSearch,
  onClear,
  inputRef,
}: AppListProps) {
  const label = grouping.by === "group" ? "Group" : "Kind";
  const sections = grouped
    ? grouping.groups
        .map((g) => ({
          key: g.key,
          name: g.name,
          apps: shown.filter((v) => groupKey(v, grouping.by) === g.key),
        }))
        .filter((g) => g.apps.length > 0)
    : [{ key: "", name: "", apps: [...shown] }];
  return (
    <section
      aria-label="App list"
      className="flex min-h-0 flex-col overflow-hidden rounded-16 border border-border-default bg-bg-surface wide:h-apps-pane"
    >
      <div className="flex flex-col gap-10 border-b border-border-row p-12">
        <label className="flex h-36 items-center gap-8 rounded-9 border border-border-default bg-bg-canvas px-10 text-text-subtle focus-within:border-accent-fg">
          <Icon name="search" size={14} stroke={2} />
          <span className="sr-only">Filter apps</span>
          <input
            ref={inputRef}
            type="search"
            value={search.q ?? ""}
            placeholder={`Filter ${String(all.length)} apps`}
            onChange={(e) => {
              const q = e.target.value;
              onSearch({ q: q === "" ? undefined : q }, true);
            }}
            className="min-w-0 flex-1 bg-transparent text-13 text-text-primary outline-none placeholder:text-text-subtle"
          />
        </label>
        {grouped && (
          <label className="flex items-center gap-8 text-12 text-text-subtle">
            {label}
            <select
              value={search.group ?? ""}
              onChange={(e) => {
                const group = e.target.value;
                onSearch({ group: group === "" ? undefined : group }, false);
              }}
              className="focus-ring h-32 min-w-0 flex-1 rounded-8 border border-border-control bg-bg-canvas px-8 text-13 text-text-primary"
            >
              <option value="">
                {grouping.by === "group" ? "All groups" : "All kinds"} (
                {all.length})
              </option>
              {grouping.groups.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.name} ({g.apps.length})
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0 ? (
          <NoMatch q={search.q} onClear={onClear} />
        ) : (
          sections.map((s) => (
            <Fragment key={s.key}>
              {grouped && (
                <p className="sticky top-0 m-0 flex justify-between gap-8 border-b border-border-divider bg-bg-sidebar px-14 pt-10 pb-6 font-mono text-11 tracking-50 text-text-subtle uppercase">
                  <span className="truncate">{s.name}</span>
                  <span>{s.apps.length}</span>
                </p>
              )}
              <ul className="m-0 list-none p-0">
                {s.apps.map((v) => (
                  <li key={v.id}>
                    <Row view={v} current={v.id === selected} />
                  </li>
                ))}
              </ul>
            </Fragment>
          ))
        )}
      </div>
    </section>
  );
}

function Row({ view, current }: { view: AppView; current: boolean }) {
  const cpm = view.health.callsPerMinute;
  return (
    <Link
      to="/apps/$id"
      params={{ id: view.id }}
      search={(s) => appsSearch(s)}
      aria-current={current ? "true" : undefined}
      className={`focus-ring flex items-center gap-10 border-l-2 px-14 py-9 text-text-secondary no-underline transition-colors duration-200 hover:bg-bg-hover hover:text-text-primary ${current ? "border-accent-fg bg-bg-hover" : "border-transparent"}`}
    >
      <StatusMark tone={MARK[view.health.state]} />
      <span title={view.id} className="min-w-0 flex-1 truncate text-13">
        {view.id}
      </span>
      <span className="font-mono text-11 text-text-subtle">
        {cpm === undefined ? "–" : perMinute(cpm)}/m
      </span>
    </Link>
  );
}

function NoMatch({
  q,
  onClear,
}: {
  q: string | undefined;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-6 px-14 py-20">
      <p className="m-0 text-13 text-text-muted">
        {q ? `No apps match "${q}".` : "No apps match these filters."}
      </p>
      <button
        type="button"
        onClick={onClear}
        className="focus-ring rounded-4 text-13 text-accent-fg hover:text-accent-hover"
      >
        Clear filters
      </button>
    </div>
  );
}
