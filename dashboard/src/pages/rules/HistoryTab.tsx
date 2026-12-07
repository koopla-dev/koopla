import type { RuleRevision } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ruleRevisionsQuery } from "../../api/queries.js";
import {
  PANEL_HOLD,
  useEventFeed,
  useOfflineApps,
} from "../../features/events/useEventFeed.js";
import { StatusPill } from "../../features/events/StatusPill.js";
import { deliveryPill } from "../../features/events/wording.js";
import { ago } from "../../ui/format.js";
import { Icon } from "../../ui/Icon.js";
import { hoursMinutesSeconds } from "../../ui/time.js";
import {
  Delayed,
  fullTime,
  Mark,
  RetryButton,
  shortEvent,
  TEXT_BUTTON,
} from "./parts.js";

const RUNS = 10;
const PAGE = 20;
const MAX = 100;

/** "Changed", "Added", "Removed" or "Added again" (spec §9). */
export function deployTitle(rev: RuleRevision, older: readonly RuleRevision[]) {
  if (rev.change === "removed") return "Removed";
  if (rev.change === "changed") return "Changed";
  return older.some((o) => o.change === "removed") ? "Added again" : "Added";
}

const heading = "m-0 mb-4 text-13 font-semibold text-text-muted";

/** The History tab (spec §9): deploys from the hub, and recent runs. */
export function HistoryTab({
  rule,
  deployed,
  now,
}: {
  rule: string;
  /** False for a new rule: it has no deploys. */
  deployed: boolean;
  now: number;
}) {
  const [limit, setLimit] = useState(PAGE);
  const revisions = useQuery({
    ...ruleRevisionsQuery(rule, limit),
    enabled: deployed,
  });
  const list = revisions.data ?? [];
  return (
    <div className="flex flex-col gap-20">
      <section aria-labelledby="deploys">
        <h3 id="deploys" className={heading}>
          Deploys
        </h3>
        {!deployed ? (
          <p className="m-0 py-12 text-13 text-text-subtle">
            Not deployed yet.
          </p>
        ) : revisions.isError && revisions.data === undefined ? (
          <div className="flex items-center gap-10 py-12 text-13 text-text-muted">
            Couldn't load deploys.
            <RetryButton onClick={() => void revisions.refetch()} />
          </div>
        ) : revisions.isPending ? (
          <Skeleton />
        ) : (
          <ul className="m-0 list-none p-0">
            {list.map((rev, i) => {
              const at = Date.parse(rev.appliedAt);
              const dirty = rev.commit.endsWith("-dirty");
              return (
                <li
                  key={rev.revision}
                  className="flex items-center gap-14 border-b border-border-divider py-12"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-28 flex-none items-center justify-center rounded-circle bg-bg-control text-text-muted"
                  >
                    <Icon name="commit" size={14} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-8 text-13-5">
                      {deployTitle(rev, list.slice(i + 1))}
                      {i === 0 && <Mark mark="draft" text="deployed" />}
                    </span>
                    <span className="mt-3 block text-12 text-text-subtle">
                      the operator ·{" "}
                      <span title={fullTime(at)}>{ago(now - at)}</span> ·
                      revision {rev.revision}
                    </span>
                  </span>
                  <span
                    title={
                      dirty ? "Applied with uncommitted changes" : undefined
                    }
                    className={`font-mono text-12 ${rev.commit === "" ? "text-text-subtle" : "text-accent-fg"}`}
                  >
                    {rev.commit === "" ? "–" : rev.commit}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {deployed && list.length >= limit && limit < MAX && (
          <button
            type="button"
            onClick={() => {
              setLimit((l) => Math.min(MAX, l + PAGE));
            }}
            className={`${TEXT_BUTTON} mt-10 text-12-5`}
          >
            Show older deploys
          </button>
        )}
      </section>
      <Runs rule={rule} />
      <p className="m-0 text-12-5 text-text-subtle">
        Pauses, resumes and pins are in the{" "}
        <Link
          to="/audit"
          search={{ kind: "rule", q: rule }}
          className="focus-ring rounded-4 text-accent-fg no-underline hover:text-accent-hover"
        >
          Audit log →
        </Link>
      </p>
    </div>
  );
}

function Runs({ rule }: { rule: string }) {
  const feed = useEventFeed({ rule }, { hold: PANEL_HOLD, paused: false });
  const offline = useOfflineApps();
  const rows = feed.rows.slice(0, RUNS);
  return (
    <section aria-labelledby="runs">
      <h3 id="runs" className={heading}>
        Recent runs
      </h3>
      {feed.error ? (
        <div className="flex items-center gap-10 py-12 text-13 text-text-muted">
          Couldn't load runs.
          <RetryButton onClick={feed.retry} />
        </div>
      ) : !feed.loaded ? (
        <Skeleton />
      ) : rows.length === 0 ? (
        <p className="m-0 py-12 text-13 text-text-subtle">
          No runs in the last 7 days.
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {rows.map((row) => {
            const d = row.deliveries.find((x) => x.rule === rule);
            if (!d) return null;
            const pill = deliveryPill(d, offline);
            const at = Date.parse(row.receivedAt);
            return (
              <li key={row.id}>
                <Link
                  to="/events"
                  search={{ event: row.id, rule }}
                  className="focus-ring flex items-center gap-14 border-b border-border-divider py-10 text-text-secondary no-underline hover:bg-bg-hover"
                >
                  <span
                    title={fullTime(at)}
                    className="font-mono text-12 text-text-subtle"
                  >
                    {hoursMinutesSeconds(at)}
                    <span className="name-comma">, </span>
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-12-5">
                    {shortEvent(row.id)}
                    <span className="name-comma">, </span>
                  </span>
                  <span className="sr-only">{pill.spoken}</span>
                  <StatusPill pill={pill} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <Link
        to="/events"
        search={{ rule }}
        className="focus-ring mt-10 inline-block rounded-4 text-12-5 text-accent-fg no-underline hover:text-accent-hover"
      >
        See all runs in Events →
      </Link>
    </section>
  );
}

function Skeleton() {
  return (
    <div aria-busy="true" role="status" aria-label="Loading">
      <Delayed>
        {Array.from({ length: 4 }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className="my-12 block h-12 rounded-4 bg-bg-control"
          />
        ))}
      </Delayed>
    </div>
  );
}
