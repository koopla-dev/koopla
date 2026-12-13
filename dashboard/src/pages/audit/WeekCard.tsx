import type { AuditStats } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { auditStatsQuery } from "../../api/queries.js";
import { count } from "../../features/apps/format.js";
import { useClock } from "../../ui/clock.js";
import { RetryButton, useShownAfterDelay } from "../../ui/LoadStates.js";
import { firstDayOfWeek, startOfWeek } from "./time.js";

const PARTS = [
  { key: "people", label: "People", fill: "bg-text-primary" },
  { key: "app", label: "Apps", fill: "bg-accent-default" },
  { key: "hub", label: "Hub", fill: "bg-text-hint" },
  { key: "link", label: "Links", fill: "bg-border-control" },
] as const;

/** People are the operator and every member (spec §5). */
function countOf(
  byActor: AuditStats["byActor"],
  key: (typeof PARTS)[number]["key"],
): number {
  return key === "people" ? byActor.operator + byActor.member : byActor[key];
}

/**
 * This week (Audit.dc.html, spec §5): changes since the start of the
 * person's week, split by People, Apps and Hub, and Links in a week that
 * has link entries. Hub-wide: filters don't change it.
 */
export function WeekCard() {
  // The week turns over at midnight, so the clock ticks once a minute.
  const now = useClock(60_000);
  const since = startOfWeek(
    now,
    firstDayOfWeek(
      typeof navigator === "undefined" ? "en-US" : navigator.language,
    ),
  ).toISOString();
  const stats = useQuery(auditStatsQuery(since));
  const total = stats.data?.total ?? 0;
  // The board's three parts always show; Links only when the week has some.
  const parts = PARTS.filter(
    (p) => p.key !== "link" || (stats.data?.byActor.link ?? 0) > 0,
  );
  return (
    <section
      aria-labelledby="audit-week"
      className="rounded-16 border border-border-default bg-bg-surface p-18"
    >
      <h2 id="audit-week" className="m-0 text-13 font-regular text-text-muted">
        This week
      </h2>
      {stats.isError ? (
        <div className="mt-8 flex flex-col items-start gap-8">
          <p className="m-0 text-13 text-text-muted">
            Couldn't load this week's numbers.
          </p>
          <RetryButton onClick={() => void stats.refetch()} />
        </div>
      ) : stats.data === undefined ? (
        <WeekSkeleton />
      ) : (
        <>
          <p className="m-0 mt-8 text-30 font-semibold tracking--30">
            {count(total)}{" "}
            <span className="text-14 font-regular text-text-subtle">
              {total === 1 ? "change" : "changes"}
            </span>
          </p>
          <div
            aria-hidden="true"
            className="mt-14 flex h-8 gap-2 overflow-hidden rounded-4"
          >
            {total === 0 ? (
              <span className="block w-full bg-bg-control" />
            ) : (
              parts
                .filter((p) => countOf(stats.data.byActor, p.key) > 0)
                .map((p) => (
                  <span
                    key={p.key}
                    className={`block ${p.fill}`}
                    style={{
                      width: `${String((countOf(stats.data.byActor, p.key) / total) * 100)}%`,
                    }}
                  />
                ))
            )}
          </div>
          <ul className="m-0 mt-12 flex list-none flex-col gap-8 p-0 text-13">
            {parts.map((p) => (
              <li key={p.key} className="flex items-center gap-8">
                <span
                  aria-hidden="true"
                  className={`size-8 shrink-0 rounded-2 ${p.fill}`}
                />
                <span className="flex-1 text-text-secondary">{p.label}</span>
                <span className="font-mono text-text-muted tabular-nums">
                  {count(countOf(stats.data.byActor, p.key))}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Nothing for 300 ms, then still bars (spec §5). */
function WeekSkeleton() {
  const shown = useShownAfterDelay();
  return (
    <div
      aria-busy="true"
      role="status"
      aria-label="Loading this week's numbers"
    >
      {shown && (
        <div aria-hidden="true">
          <span className="mt-8 block h-week-skeleton w-60 rounded-4 bg-bg-control" />
          <span className="mt-14 block h-8 rounded-4 bg-bg-control" />
          <span className="mt-12 flex flex-col gap-8">
            {PARTS.filter((p) => p.key !== "link").map((p) => (
              <span
                key={p.key}
                className="block h-16 rounded-4 bg-bg-control"
              />
            ))}
          </span>
        </div>
      )}
    </div>
  );
}
