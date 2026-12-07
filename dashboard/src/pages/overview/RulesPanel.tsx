import type { RuleState } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import { count, perMinute } from "../../features/apps/format.js";
import { busiestFirst, type RuleView } from "../../features/apps/rules.js";
import {
  ruleStatus,
  STATUS_RANK,
  type RuleStatus,
} from "../../features/rules/status.js";
import { TAG } from "../../features/rules/wording.js";

/** The panel shows this many rules; "View all" leads to the rest. */
const SHOWN = 5;

const LINK =
  "focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover";

/**
 * Overview's Rules panel (Dashboard.dc.html bottom row): failing rules
 * first, then paused, then retrying, then the busiest, by the Rules page's
 * statuses (dashboard-rules.md §13). Rules come from git, so the canvas's
 * on/off toggles are left out, and each rule shows its calls per minute
 * where the canvas counts runs today.
 */
export function RulesPanel({
  rules,
  states,
}: {
  rules: readonly RuleView[];
  /** Each rule's pauses, by id; undefined while loading or after an error. */
  states: ReadonlyMap<string, RuleState> | undefined;
}) {
  const statusOf = (r: RuleView): RuleStatus | undefined =>
    states === undefined && r.lastCall === undefined
      ? undefined
      : ruleStatus(states?.get(r.id), r.lastCall);
  const rank = (r: RuleView) => {
    const s = statusOf(r);
    return s === undefined ? STATUS_RANK.active : STATUS_RANK[s];
  };
  const shown = [...rules]
    .sort((a, b) => rank(a) - rank(b) || busiestFirst(a, b))
    .slice(0, SHOWN);
  return (
    <section
      aria-labelledby="rules-panel"
      className="min-w-0 overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <div className="flex items-center justify-between gap-12 border-b border-border-row px-18 py-14">
        <h2 id="rules-panel" className="m-0 text-15 font-semibold">
          Rules
        </h2>
        {rules.length > 0 && (
          <Link to="/rules" className={LINK}>
            View all {count(rules.length)}
          </Link>
        )}
      </div>
      {rules.length === 0 ? (
        <div className="flex flex-col items-center gap-10 px-18 py-28">
          <p className="m-0 text-center text-13 text-text-subtle">
            No rules yet. Rules live in git: add one, then run{" "}
            <code className="font-mono">koopla rules apply</code>.
          </p>
          <Link to="/rules" search={{ new: 1 }} className={LINK}>
            + New rule
          </Link>
        </div>
      ) : (
        <ul className="m-0 list-none p-0">
          {shown.map((r) => {
            const status = statusOf(r);
            return (
              <li
                key={r.id}
                className="border-b border-border-divider last:border-b-0"
              >
                <Link
                  to="/rules"
                  search={{ rule: r.id }}
                  className="focus-ring flex items-center gap-14 px-18 py-13 text-text-primary no-underline hover:bg-bg-hover"
                >
                  <div className="min-w-0 flex-1">
                    <p className="m-0 flex min-w-0 items-center gap-8 font-mono text-13">
                      <span title={r.id} className="truncate">
                        {r.id}
                      </span>
                      {status === "failing" && (
                        <span className="shrink-0 rounded-5 bg-status-danger/22 px-6 py-1 font-sans text-11 text-status-danger">
                          failing
                        </span>
                      )}
                      {(status === "paused" || status === "retrying") && (
                        <span
                          className={`${TAG} border-border-tag text-text-muted`}
                        >
                          {status}
                        </span>
                      )}
                    </p>
                    <p
                      title={`${r.on.app}.${r.on.event} → ${r.call.app}.${r.call.action}`}
                      className="m-0 mt-3 truncate text-12 text-text-subtle"
                    >
                      {r.on.app}.{r.on.event} → {r.call.app}.{r.call.action}
                    </p>
                  </div>
                  <span className="shrink-0 text-right font-mono text-12 whitespace-nowrap text-text-muted">
                    {status === "paused"
                      ? "paused"
                      : r.callsPerMinute === undefined
                        ? "–"
                        : `${perMinute(r.callsPerMinute)}/min`}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
