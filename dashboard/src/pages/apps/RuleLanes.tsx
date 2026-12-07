import type { RuleState as RulePauses } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import { perMinute } from "../../features/apps/format.js";
import {
  busiestFirst,
  type RuleState,
  type RuleView,
} from "../../features/apps/rules.js";
import type { AppView } from "../../features/apps/view.js";
import { ruleStatus } from "../../features/rules/status.js";
import { TAG } from "../../features/rules/wording.js";
import { LoadError, LoadingRows } from "../../ui/LoadStates.js";

/** Why the rule set couldn't load, and how to try again. */
export interface RulesError {
  detail: string;
  retry: () => void;
}

const head =
  "px-0 py-10 text-left font-mono text-11 font-normal tracking-40 text-text-subtle";
const chip =
  "block min-w-0 flex-1 truncate rounded-7 border px-9 py-6 font-mono text-12";

/**
 * How a lane draws (spec §3): by its state, or as paused or retrying by the
 * Rules page's status (dashboard-rules.md §13).
 */
type LaneLook = RuleState | "paused" | "retrying";

/** How each look draws its rule, link, action and bar (spec §3). */
const LOOK: Record<
  LaneLook,
  { rule: string; link: string; action: string; bar: string }
> = {
  ok: {
    rule: "border-border-tag",
    link: "bg-accent-fg/88",
    action: "text-text-primary",
    bar: "bg-accent-fg",
  },
  failing: {
    rule: "border-status-danger",
    link: "bg-status-danger",
    action: "text-status-danger",
    bar: "bg-status-danger",
  },
  offline: {
    rule: "border-border-tag",
    link: "bg-border-hover",
    action: "text-text-muted",
    bar: "bg-accent-fg",
  },
  paused: {
    rule: "border-border-tag",
    link: "bg-border-hover",
    action: "text-text-muted",
    bar: "bg-border-hover",
  },
  retrying: {
    rule: "border-border-tag",
    link: "bg-text-muted",
    action: "text-text-muted",
    bar: "bg-text-muted",
  },
};

/**
 * Rule lanes (AppsRules.dc.html, spec §3): every rule that touches the
 * filtered apps, busiest first, as event → rule → action. A lane's rule id
 * opens it on the Rules page.
 */
export function RuleLanes({
  rules,
  states,
  error,
  shown,
  filtered,
  onClear,
  id,
  labelledBy,
}: {
  /** Every active rule; undefined while they load. */
  rules: readonly RuleView[] | undefined;
  /** Each rule's pauses, by id; undefined while loading or after an error. */
  states: ReadonlyMap<string, RulePauses> | undefined;
  /** Set when the rule set couldn't load. */
  error: RulesError | undefined;
  /** The apps the filter leaves. */
  shown: readonly AppView[];
  /** Whether a filter is on. */
  filtered: boolean;
  onClear: () => void;
  id: string;
  labelledBy: string;
}) {
  const ids = new Set(shown.map((v) => v.id));
  const lanes =
    rules &&
    (filtered
      ? rules.filter((r) => ids.has(r.on.app) || ids.has(r.call.app))
      : [...rules]
    ).sort(busiestFirst);
  const busiest = Math.max(
    0,
    ...(lanes ?? []).map((r) => r.callsPerMinute ?? 0),
  );

  let body;
  if (rules === undefined || lanes === undefined) {
    body = error ? (
      <div className="p-18">
        <LoadError
          title="Couldn't load rules."
          detail={error.detail}
          onRetry={error.retry}
        />
      </div>
    ) : (
      <div className="p-18">
        <LoadingRows label="Loading rules" />
      </div>
    );
  } else if (rules.length === 0) {
    body = (
      <p className="m-0 px-18 py-20 text-13 text-text-muted">
        No rules yet. Rules live in git: add one, then run{" "}
        <code className="font-mono">koopla rules apply</code>.
      </p>
    );
  } else if (lanes.length === 0) {
    body = (
      <p className="m-0 px-18 py-20 text-13">
        <span className="text-text-muted">No rules touch these apps.</span>{" "}
        <button
          type="button"
          onClick={onClear}
          className="focus-ring rounded-4 text-accent-fg hover:text-accent-hover"
        >
          Clear filters
        </button>
      </p>
    );
  } else {
    body = (
      <div className="px-18">
        <table
          aria-label="Rule lanes"
          className="w-full table-fixed border-collapse text-13"
        >
          <colgroup>
            <col className="w-col-lane" />
            <col className="w-col-lane" />
            <col />
            <col className="w-col-runs" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className={head}>
                EVENT
              </th>
              <th scope="col" className={head}>
                RULE
              </th>
              <th scope="col" className={head}>
                ACTION
              </th>
              <th scope="col" className={`${head} text-right`}>
                RUNS / MIN
              </th>
            </tr>
          </thead>
          <tbody>
            {lanes.map((r) => (
              <Lane
                key={r.id}
                rule={r}
                look={lookOf(r, states)}
                busiest={busiest}
              />
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div id={id} role="tabpanel" aria-labelledby={labelledBy}>
      <div className="border-b border-border-row px-18 py-16">
        <h2 className="m-0 text-15 font-semibold">Rule lanes</h2>
        {rules && rules.length > 0 && lanes && (
          <p className="m-0 mt-4 text-12-5 text-text-subtle">
            Busiest first.{" "}
            {lanes.length === rules.length
              ? count(rules.length)
              : `${String(lanes.length)} of ${count(rules.length)}`}
            . Reads left to right: event, rule, action.
          </p>
        )}
      </div>
      {body}
    </div>
  );
}

/** "6 rules", "1 rule". */
const count = (n: number) => `${String(n)} ${n === 1 ? "rule" : "rules"}`;

/** A paused rule reads paused, and a retrying one muted (§13). */
function lookOf(
  rule: RuleView,
  states: ReadonlyMap<string, RulePauses> | undefined,
): LaneLook {
  if (states === undefined) return rule.state;
  const status = ruleStatus(states.get(rule.id), rule.lastCall);
  return status === "paused" || status === "retrying" ? status : rule.state;
}

function Lane({
  rule,
  look: lookName,
  busiest,
}: {
  rule: RuleView;
  look: LaneLook;
  busiest: number;
}) {
  const look = LOOK[lookName];
  const paused = lookName === "paused";
  const event = `${rule.on.app}.${rule.on.event}`;
  const action = `${rule.call.app}.${rule.call.action}`;
  const rate = rule.callsPerMinute ?? 0;
  const link = (
    <span
      aria-hidden="true"
      className={`block h-1 w-lane-link shrink-0 ${look.link}`}
    />
  );
  return (
    <tr className="border-t border-border-divider hover:bg-bg-hover">
      <td className="py-9">
        <span className="flex items-center">
          <span
            title={event}
            className={`${chip} border-dashed border-border-tag text-text-secondary`}
          >
            {event}
          </span>
          {link}
        </span>
      </td>
      <td className="py-9">
        <span className="flex items-center">
          <Link
            to="/rules"
            search={{ rule: rule.id }}
            title={rule.id}
            className={`${chip} focus-ring bg-bg-raised text-text-primary no-underline hover:border-border-hover ${look.rule}`}
          >
            {rule.id}
            {lookName === "failing" && (
              <span className="sr-only">, failing</span>
            )}
            {paused && <span className="sr-only">, paused</span>}
          </Link>
          {link}
        </span>
      </td>
      <td className="py-9">
        <span
          title={action}
          className={`${chip} border-border-control ${look.action}`}
        >
          {action}
          {rule.state === "offline" && (
            <span className="sr-only">, {rule.call.app} offline</span>
          )}
        </span>
      </td>
      <td className="py-9">
        <span className="flex items-center justify-end gap-8">
          <span
            aria-hidden="true"
            className="block h-4 w-56 overflow-hidden rounded-2 bg-bg-control"
          >
            <span
              className={`block h-full rounded-2 ${look.bar}`}
              style={{
                width: `${String(busiest > 0 ? Math.round((rate / busiest) * 100) : 0)}%`,
              }}
            />
          </span>
          {paused ? (
            <span className={`${TAG} border-border-tag text-text-muted`}>
              paused
            </span>
          ) : (
            <span className="w-lane-number text-right font-mono text-12 text-text-secondary tabular-nums">
              {rule.callsPerMinute === undefined ? "–" : perMinute(rate)}
            </span>
          )}
        </span>
      </td>
    </tr>
  );
}
