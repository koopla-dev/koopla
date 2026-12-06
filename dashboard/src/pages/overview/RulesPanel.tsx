import { Link } from "@tanstack/react-router";
import { count, perMinute } from "../../features/apps/format.js";
import { problemsFirst, type RuleView } from "../../features/apps/rules.js";

/** The panel shows this many rules; "View all" leads to the rest. */
const SHOWN = 5;

/**
 * Overview's Rules panel (Dashboard.dc.html bottom row): failing rules
 * first, then rules whose target is offline, then the busiest. In P1 rules
 * come from git, so the canvas's on/off toggles are left out, and each rule
 * shows its calls per minute where the canvas counts runs today.
 */
export function RulesPanel({ rules }: { rules: readonly RuleView[] }) {
  const shown = [...rules].sort(problemsFirst).slice(0, SHOWN);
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
          // Rule lanes lists every rule until the Rules page (BORG-412).
          <Link
            to="/apps"
            search={{ view: "lanes" }}
            className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
          >
            View all {count(rules.length)}
          </Link>
        )}
      </div>
      {rules.length === 0 ? (
        <p className="m-0 px-18 py-28 text-center text-13 text-text-subtle">
          No rules yet. Rules live in git: add one, then run{" "}
          <code className="font-mono">koopla rules apply</code>.
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {shown.map((r) => (
            <li
              key={r.id}
              className="flex items-center gap-14 border-b border-border-divider px-18 py-13 last:border-b-0"
            >
              <div className="min-w-0 flex-1">
                <p className="m-0 flex min-w-0 items-center gap-8 font-mono text-13">
                  <span title={r.id} className="truncate">
                    {r.id}
                  </span>
                  {r.state === "failing" && (
                    <span className="shrink-0 rounded-5 bg-status-danger/22 px-6 py-1 font-sans text-11 text-status-danger">
                      failing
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
                {r.callsPerMinute === undefined
                  ? "–"
                  : `${perMinute(r.callsPerMinute)}/min`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
