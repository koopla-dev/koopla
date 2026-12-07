import type { Traffic } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  count,
  duration,
  perMinute,
  plural,
} from "../../features/apps/format.js";
import type { RuleView } from "../../features/apps/rules.js";
import type { AppView } from "../../features/apps/view.js";
import { Sparkline } from "../../ui/Sparkline.js";

interface StatCardsProps {
  /** Every app, problems first. */
  views: readonly AppView[];
  traffic: Traffic | undefined;
  /** The active rules; undefined while they load. */
  rules: readonly RuleView[] | undefined;
  /** 2–8 apps draw the sparkline; 9+ say "across all apps". */
  large: boolean;
}

/**
 * The stat row (spec §2): apps online, calls per minute, active rules and
 * needs attention.
 */
export function StatCards({ views, traffic, rules, large }: StatCardsProps) {
  const offline = views.filter((v) => v.health.state === "offline");
  const failing = views.filter((v) => v.health.state === "failing");
  const contracts = views.filter((v) => v.health.state === "contract").length;
  const attention = views.filter((v) => v.health.needsAttention).length;
  return (
    <div className="grid grid-cols-1 gap-14 wide:grid-cols-4">
      <Card label="Apps online">
        <Number>
          {views.length - offline.length}
          <span className="text-text-subtle"> / {views.length}</span>
        </Number>
        <Sub>{offlineLine(offline)}</Sub>
      </Card>
      <Card label="Calls per minute">
        <Number>{traffic ? perMinute(traffic.hub.callsPerMinute) : "–"}</Number>
        {large || !traffic ? (
          <Sub>across all apps</Sub>
        ) : (
          <Sparkline
            counts={traffic.hub.lastHour.counts}
            stroke="stroke-accent-fg"
            strokeWidth={2}
            width={200}
            height={36}
            className="mt-6 h-28 w-full"
          />
        )}
      </Card>
      <Card label="Active rules">
        <Number>{rules ? count(rules.length) : "–"}</Number>
        {rules && (
          <Sub>
            {rules.length === 0
              ? "none applied yet"
              : `of ${count(rules.length)} · all versioned in git`}
          </Sub>
        )}
      </Card>
      <NeedsAttentionCard
        count={attention}
        contracts={contracts}
        offline={offline.length}
        failing={failing.length}
      />
    </div>
  );
}

const cardClass = "rounded-16 border bg-bg-surface p-18";

function Card({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={`${cardClass} border-border-default`}>
      <p className="m-0 text-13 text-text-muted">{label}</p>
      {children}
    </div>
  );
}

function Number({
  children,
  danger = false,
}: {
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <p
      className={`m-0 mt-10 text-30 font-semibold tracking--30 tabular-nums ${danger ? "text-status-danger" : "text-text-primary"}`}
    >
      {children}
    </p>
  );
}

function Sub({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 mt-6 truncate text-13 text-text-subtle">{children}</p>
  );
}

/** "All online", "old-crm offline · 12 min", "a and b offline", "3 offline". */
function offlineLine(offline: readonly AppView[]): string {
  const [first, second] = offline;
  if (first === undefined) return "All online";
  if (second === undefined) {
    return `${first.id} offline · ${duration(first.health.offlineFor ?? 0)}`;
  }
  if (offline.length === 2) return `${first.id} and ${second.id} offline`;
  return `${String(offline.length)} offline`;
}

function NeedsAttentionCard({
  count,
  contracts,
  offline,
  failing,
}: {
  count: number;
  /** Apps whose contract pauses rules (ADR-0022 §10). */
  contracts: number;
  offline: number;
  failing: number;
}) {
  if (count === 0) {
    return (
      <Card label="Needs attention">
        <Number>0</Number>
        <Sub>Nothing needs you right now</Sub>
      </Card>
    );
  }
  const parts = [
    contracts > 0 && `${plural(contracts, "contract")} breaking`,
    offline > 0 && `${plural(offline, "app")} offline`,
    failing > 0 && `${plural(failing, "app")} failing calls`,
  ].filter(Boolean);
  return (
    <Link
      to="/apps"
      search={{ status: "problems" }}
      aria-label={`Needs attention: ${String(count)}, ${parts.join(", ")}. Show them`}
      className={`${cardClass} focus-ring block border-status-danger/40 text-text-primary no-underline transition-transform duration-150 hover:-translate-y-1 motion-reduce:transition-none`}
    >
      <p className="m-0 text-13 text-text-muted">Needs attention</p>{" "}
      <Number danger>{count}</Number> <Sub>{parts.join(" · ")}</Sub>
    </Link>
  );
}
