import { Link } from "@tanstack/react-router";
import { KIND_LABEL, perMinute } from "../../features/apps/format.js";
import { isFailing, MARK } from "../../features/apps/health.js";
import type { AppView } from "../../features/apps/view.js";
import { MoreList } from "../../ui/MoreList.js";
import { Sparkline } from "../../ui/Sparkline.js";
import { StatusMark } from "../../ui/StatusMark.js";
import { setScopesExpanded, useScopesExpanded } from "./expanded.js";
import { appsSearch, filtersOf } from "./search.js";

const head =
  "px-0 py-10 text-left font-mono text-11 font-normal tracking-40 text-text-subtle";
const cell = "py-10 align-middle";

/**
 * All apps in a native table (AppsTable.dc.html, spec §3): problems first,
 * then busiest, every row. CONTRACT waits for the contract checks (P2).
 */
export function AppsTable({
  shown,
  total,
  showGroup,
  onClear,
  id,
  labelledBy,
}: {
  shown: readonly AppView[];
  total: number;
  showGroup: boolean;
  onClear: () => void;
  id: string;
  labelledBy: string;
}) {
  const columns = showGroup ? 6 : 5;
  return (
    <div id={id} role="tabpanel" aria-labelledby={labelledBy}>
      <div className="border-b border-border-row px-18 py-16">
        <h2 className="m-0 text-15 font-semibold">All apps</h2>
        <p className="m-0 mt-4 text-12-5 text-text-subtle">
          Problems first, then busiest.{" "}
          {shown.length === total
            ? `${String(total)} apps.`
            : `Showing ${String(shown.length)} of ${String(total)}.`}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-apps-table table-fixed border-collapse text-13">
          <colgroup>
            <col className="w-col-app" />
            {showGroup && <col className="w-col-group" />}
            <col className="w-col-kind" />
            <col />
            <col className="w-col-calls" />
            <col className="w-col-spark" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className={`${head} pl-18`}>
                APP
              </th>
              {showGroup && (
                <th scope="col" className={head}>
                  GROUP
                </th>
              )}
              <th scope="col" className={head}>
                KIND
              </th>
              <th scope="col" className={head}>
                SCOPES
              </th>
              <th scope="col" className={`${head} pr-12 text-right`}>
                CALLS/MIN
              </th>
              <th scope="col" className={`${head} pr-18`}>
                LAST HOUR
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td
                  colSpan={columns}
                  className="border-t border-border-divider px-18 py-20"
                >
                  <span className="text-text-muted">
                    No apps match these filters.
                  </span>{" "}
                  <button
                    type="button"
                    onClick={onClear}
                    className="focus-ring rounded-4 text-accent-fg hover:text-accent-hover"
                  >
                    Clear filters
                  </button>
                </td>
              </tr>
            ) : (
              shown.map((v) => (
                <Row key={v.id} view={v} showGroup={showGroup} />
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Row({ view, showGroup }: { view: AppView; showGroup: boolean }) {
  const expanded = useScopesExpanded(view.id);
  const { health } = view;
  const offline = health.state === "offline";
  const counts = view.traffic?.lastHour.counts ?? [];
  const flat = counts.every((c) => c === 0);
  const stroke = flat
    ? "stroke-border-hover"
    : offline
      ? "stroke-text-hint"
      : isFailing(health)
        ? "stroke-status-danger"
        : "stroke-accent-fg";
  return (
    // The name's link covers the row for the mouse; "+N more" sits above it.
    <tr className="relative border-t border-border-divider text-text-secondary transition-colors duration-200 hover:bg-bg-hover">
      <td className={`${cell} pr-12 pl-18`}>
        <span className="flex min-w-0 items-center gap-8">
          <StatusMark tone={MARK[health.state]} />
          <Link
            to="/apps/$id"
            params={{ id: view.id }}
            search={(s) => filtersOf(appsSearch(s))}
            title={view.id}
            className="focus-ring truncate rounded-4 text-text-primary no-underline after:absolute after:inset-0"
          >
            {view.id}
          </Link>
        </span>
      </td>
      {showGroup && (
        <td className={`${cell} truncate pr-12 text-text-muted`}>
          {view.app.group ?? "–"}
        </td>
      )}
      <td
        className={`${cell} truncate pr-12 font-mono text-12 text-text-muted`}
      >
        {KIND_LABEL[view.app.transport.kind]}
      </td>
      <td className={`${cell} pr-12`}>
        {view.scopes === undefined ? (
          <span className="text-text-subtle">–</span>
        ) : view.scopes.length === 0 ? (
          <span className="text-12-5 text-text-subtle">— not paired</span>
        ) : (
          <MoreList
            items={view.scopes}
            shown={2}
            label={(s) => s}
            expanded={expanded}
            onExpandedChange={(open) => {
              setScopesExpanded(view.id, open);
            }}
            className="relative"
            render={(s) => (
              <span
                key={s}
                className="rounded-5 border border-border-tag px-7 py-2 font-mono text-11 text-text-secondary"
              >
                {s}
              </span>
            )}
          />
        )}
      </td>
      <td className={`${cell} pr-12 text-right font-mono text-12 tabular-nums`}>
        {offline
          ? "0"
          : health.callsPerMinute === undefined
            ? "–"
            : perMinute(health.callsPerMinute)}
      </td>
      <td className={`${cell} pr-18`}>
        <Sparkline
          counts={flat ? [] : counts}
          stroke={stroke}
          width={110}
          height={24}
          className="h-22 w-spark"
        />
      </td>
    </tr>
  );
}
