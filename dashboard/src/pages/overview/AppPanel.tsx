import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { manifestQuery } from "../../api/queries.js";
import {
  ago,
  connectedVia,
  count,
  duration,
  KIND_LABEL,
  perMinute,
  plural,
} from "../../features/apps/format.js";
import {
  contractWords,
  OUTCOME_TEXT,
  type PausingContract,
} from "../../features/apps/health.js";
import { rulesOf, type RuleView } from "../../features/apps/rules.js";
import type { AppView } from "../../features/apps/view.js";
import { MoreList } from "../../ui/MoreList.js";
import { hoursMinutes } from "../../ui/time.js";

/** Why the panel shows this app (spec §2a). */
export type Why = "attention" | "new" | "busiest" | "picked";

const WHY: Record<Why, string> = {
  attention:
    "Shown first because it needs attention most. Click any app in the graph to switch.",
  new: "Shown first because it was paired most recently. Click any app in the graph to switch.",
  busiest:
    "Shown first because it's the busiest. Click any app in the graph to switch.",
  picked: "Picked by you. Click another app in the graph to switch.",
};

/** The reason the automatic pick is first in the ranking. */
export function whyFirst(view: AppView): Why {
  if (view.health.needsAttention) return "attention";
  if (view.health.state === "new") return "new";
  return "busiest";
}

export const DOCS_URL = "https://koopla.dev/docs";

const panelLink =
  "focus-ring flex h-field items-center rounded-10 px-14 text-13 text-text-muted no-underline hover:text-text-primary";

/**
 * The selected app (Dashboard.dc.html's right column, spec §2a): its facts,
 * its actions and events, and only the one thing that needs it most.
 */
export function AppPanel({
  view,
  rules,
  why,
  now,
  id,
}: {
  view: AppView;
  /** Every active rule; undefined while they load. */
  rules: readonly RuleView[] | undefined;
  why: Why;
  now: number;
  id: string;
}) {
  const { app } = view;
  const own = rules && rulesOf(app.app, rules);
  const online = app.presence.status === "online";
  return (
    <section
      id={id}
      aria-labelledby={`${id}-name`}
      className="flex min-w-0 flex-col gap-16 rounded-16 border border-border-default bg-bg-surface p-18"
    >
      <div className="flex items-start justify-between gap-12">
        <div className="min-w-0">
          <p className="m-0 font-mono text-12 text-text-subtle">
            {KIND_LABEL[app.transport.kind]}
          </p>
          <h2
            id={`${id}-name`}
            title={app.app}
            className="m-0 mt-4 line-clamp-2 text-22 font-semibold tracking--20 wrap-anywhere"
          >
            {app.app}
          </h2>
          <p className="m-0 mt-6 text-12 leading-150 text-text-subtle">
            {WHY[why]}
          </p>
        </div>
        <span
          className={`flex shrink-0 items-center gap-6 rounded-pill border px-10 py-4 text-12 ${online ? "border-accent-fg/40 text-accent-fg" : "border-border-tag text-text-muted"}`}
        >
          <span
            aria-hidden="true"
            className={`size-mark rounded-circle ${online ? "bg-accent-fg" : "bg-text-muted"}`}
          />
          {online ? "Online" : "Offline"}
        </span>
      </div>
      <dl className="m-0 grid grid-cols-facts gap-x-16 gap-y-8 text-13">
        <dt className="text-text-subtle">Connected via</dt>
        <dd className="m-0 min-w-0 truncate">{connectedVia(app)}</dd>
        <dt className="text-text-subtle">Manifest</dt>
        <dd className="m-0 font-mono">v{app.current.version}</dd>
        <dt className="text-text-subtle">Calls</dt>
        <dd className="m-0">
          {view.health.callsPerMinute === undefined
            ? "–"
            : `${perMinute(view.health.callsPerMinute)}/min`}
        </dd>
        <dt className="text-text-subtle">Rules</dt>
        <dd className="m-0 min-w-0">
          <RuleChips rules={own} />
        </dd>
      </dl>
      <Link
        to="/events"
        search={{ app: app.app }}
        className="focus-ring -mt-8 self-start rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
      >
        See its events →
      </Link>
      <ManifestNames
        app={app.app}
        version={app.current.version}
        mcp={app.transport.kind === "mcp"}
      />
      <OneThing view={view} rules={own?.length} now={now} />
      {/* Dashboard.dc.html's "Contract details →" (ADR-0023 §9). "Run
          contract test" stays hidden: it tests a working tree's manifest,
          which the dashboard doesn't have. */}
      <div className="mt-auto flex flex-wrap">
        <Link to="/apps/$id" params={{ id: app.app }} className={panelLink}>
          Open in Apps →
        </Link>
        <Link
          to="/contracts/$app"
          params={{ app: app.app }}
          className={panelLink}
        >
          Contract details →
        </Link>
      </div>
    </section>
  );
}

/** The app's rules: mono chips, the first 3, then "+N more" (spec §2a, §5). */
function RuleChips({ rules }: { rules: readonly RuleView[] | undefined }) {
  if (rules === undefined) return <>–</>;
  if (rules.length === 0)
    return <span className="text-text-subtle">None yet</span>;
  return (
    <MoreList
      items={rules}
      shown={3}
      label={(r) => r.id}
      render={(r) => (
        <span
          key={r.id}
          title={r.id}
          className="max-w-full truncate rounded-6 border border-border-control bg-bg-raised px-8 py-4 font-mono text-12"
        >
          {r.id}
        </span>
      )}
    />
  );
}

/**
 * Actions and events from the current manifest's document. mcp: the app is
 * an MCP server, which publishes no events (spec §2).
 */
function ManifestNames({
  app,
  version,
  mcp,
}: {
  app: string;
  version: string;
  mcp: boolean;
}) {
  const manifest = useQuery(manifestQuery(app, version));
  const doc = manifest.data?.manifest;
  const actions = Object.keys(asRecord(doc?.["actions"]));
  const events = Object.keys(asRecord(doc?.["events"]));
  const pending = manifest.isPending;
  return (
    <>
      <div>
        <p className="m-0 mb-8 text-12 text-text-subtle">Actions</p>
        {pending ? (
          <Note>Loading…</Note>
        ) : actions.length === 0 ? (
          <Note>None declared</Note>
        ) : (
          <MoreList
            items={actions}
            shown={6}
            label={(a) => `${a}()`}
            render={(a) => (
              <span
                key={a}
                className="rounded-6 border border-border-control bg-bg-raised px-8 py-4 font-mono text-12"
              >
                {a}()
              </span>
            )}
          />
        )}
      </div>
      <div>
        <p className="m-0 mb-8 text-12 text-text-subtle">Events</p>
        {pending ? (
          <Note>Loading…</Note>
        ) : events.length === 0 ? (
          <Note>
            {mcp ? "MCP servers don't publish events" : "None published"}
          </Note>
        ) : (
          <MoreList
            items={events}
            shown={6}
            label={(e) => e}
            render={(e) => (
              <span
                key={e}
                className="rounded-6 border border-dashed border-border-tag px-8 py-4 font-mono text-12 text-text-secondary"
              >
                {e}
              </span>
            )}
          />
        )}
      </div>
    </>
  );
}

const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};

function Note({ children }: { children: ReactNode }) {
  return <p className="m-0 text-12 text-text-subtle">{children}</p>;
}

/** The highest-ranked thing about the app, never a list (spec §2a). */
function OneThing({
  view,
  rules,
  now,
}: {
  view: AppView;
  /** How many rules use it; undefined while they load. */
  rules: number | undefined;
  now: number;
}) {
  const { health, app } = view;
  const plain = "border-border-default bg-bg-surface";
  switch (health.state) {
    case "contract":
      return (
        health.contract && (
          <ContractBox app={app.app} contract={health.contract} />
        )
      );
    case "offline":
      return (
        <Box className={plain}>
          <Title className="text-text-primary">
            Offline for {duration(health.offlineFor ?? 0)}
          </Title>
          <Text>
            Last seen {hoursMinutes(Date.parse(app.presence.lastSeenAt))}. Calls
            to it wait at the hub until it's back.
          </Text>
        </Box>
      );
    case "failing": {
      const last = health.lastFailure;
      return (
        <Box className="border-status-danger/40 bg-bg-danger-subtle">
          <Title className="text-status-danger">
            ✕ {plural(health.failingCalls, "call")} failed in the last 15 min
          </Title>
          {last && (
            <Text>
              Last: {last.action} · {OUTCOME_TEXT[last.outcome]} ·{" "}
              {ago(now - Date.parse(last.at))}.
            </Text>
          )}
          <Link
            to="/events"
            search={{ app: app.app, status: "problems" }}
            className="focus-ring mt-12 inline-flex h-32 items-center gap-6 rounded-8 border border-status-danger bg-bg-danger-subtle px-12 text-12-5 font-semibold text-status-danger no-underline"
          >
            See the failing calls →
          </Link>
        </Box>
      );
    }
    case "new":
    case "quiet":
      return (
        <Box className={plain}>
          <Title className="text-text-primary">
            {health.state === "new"
              ? `Paired ${ago(health.pairedAgo)}`
              : "No calls yet"}
          </Title>
          <Text>
            {rules ? (
              `${plural(rules, "rule")} ${rules === 1 ? "uses" : "use"} it, but nothing has called it yet.`
            ) : (
              <>
                No rule uses it yet. Rules live in git: add one, then run{" "}
                <code className="font-mono">koopla rules apply</code>.
              </>
            )}
          </Text>
          <a
            href={DOCS_URL}
            className="focus-ring mt-8 inline-block rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
          >
            How rules work →
          </a>
        </Box>
      );
    case "healthy": {
      const calls = view.traffic?.lastHour.counts.reduce((a, b) => a + b, 0);
      return (
        <Box className={plain}>
          <Title className="text-accent-fg">✓ Calls succeeding</Title>
          <Text>
            {calls === undefined
              ? "Loading calls…"
              : `${count(calls)} ${calls === 1 ? "call" : "calls"} in the last hour, none failed.`}
          </Text>
        </Box>
      );
    }
  }
}

/**
 * Dashboard.dc.html's contract box (ADR-0022 §10): Review opens the app on
 * the Contracts page (ADR-0023 §9).
 */
function ContractBox({
  app,
  contract,
}: {
  app: string;
  contract: PausingContract;
}) {
  return (
    <Box className="border-status-danger/55 bg-bg-danger-subtle">
      <Title className="text-status-danger">
        {contractWords.title(contract)}
      </Title>
      <Text>{contractWords.text(contract)}</Text>
      <Link
        to="/contracts/$app"
        params={{ app }}
        className="focus-ring mt-12 inline-flex h-32 items-center gap-6 rounded-8 bg-status-danger-fill px-12 text-12-5 font-semibold text-text-on-accent no-underline"
      >
        {contractWords.review(contract)}
      </Link>
    </Box>
  );
}

function Box({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return (
    <div className={`rounded-12 border p-14 ${className}`}>{children}</div>
  );
}

function Title({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return (
    <p
      className={`m-0 flex items-center gap-8 text-13 font-medium ${className}`}
    >
      {children}
    </p>
  );
}

function Text({ children }: { children: ReactNode }) {
  return <p className="m-0 mt-6 text-12-5 text-text-muted">{children}</p>;
}
