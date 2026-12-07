import { Link } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import {
  ago,
  count,
  duration,
  perMinute,
  plural,
} from "../../features/apps/format.js";
import {
  OTHER,
  type Cluster,
  type GroupBy,
} from "../../features/apps/groups.js";
import {
  contractWords,
  isFailing,
  MARK,
  shortText,
} from "../../features/apps/health.js";
import type { AppView } from "../../features/apps/view.js";
import { StatusMark, type MarkTone } from "../../ui/StatusMark.js";
import { HubTile } from "./Wiring.js";

const VIEW = { width: 900, height: 440 } as const;
const HUB = { x: 450, y: 220 } as const;

/**
 * Where clusters sit, clockwise from the top left (OverviewScale.dc.html's
 * POS), for 1 to 6 clusters.
 */
const LAYOUTS: Record<number, readonly (readonly [number, number])[]> = {
  1: [[450, 55]],
  2: [
    [175, 220],
    [725, 220],
  ],
  3: [
    [175, 95],
    [725, 95],
    [450, 385],
  ],
  4: [
    [175, 95],
    [725, 95],
    [725, 345],
    [175, 345],
  ],
  5: [
    [175, 95],
    [450, 55],
    [725, 95],
    [725, 345],
    [175, 345],
  ],
  6: [
    [175, 95],
    [450, 55],
    [725, 95],
    [725, 345],
    [450, 385],
    [175, 345],
  ],
};

/** At most 20 dots per cluster, then "+n" (spec §2b). */
export const MAX_DOTS = 20;

const pct = (v: number, of: number) => `${String((v / of) * 100)}%`;

/** "budget failing · old-crm offline", or "12 apps, all healthy". */
function noteOf(c: Cluster): string {
  const bad = c.apps.filter((v) => v.health.needsAttention);
  if (bad.length === 0) return `${plural(c.apps.length, "app")}, all healthy`;
  return bad
    .map((v) => `${v.id} ${isFailing(v.health) ? "failing" : "offline"}`)
    .join(" · ");
}

/**
 * The name a cluster shows: "Other" without its "(4 groups)", which the
 * calls per minute would cut (BORG-404 design review). The group panel's
 * heading and the accessible name keep it.
 */
function shortName(c: Cluster): string {
  return c.key === OTHER ? "Other" : c.name;
}

/**
 * The cluster's name as a screen reader hears it, in full (spec §2b). It
 * starts with the visible name, so speech input matches it (WCAG 2.5.3).
 */
function spokenName(c: Cluster): string {
  const parts = [
    c.name,
    plural(c.apps.length, "app"),
    `${perMinute(c.callsPerMinute)} calls per minute`,
  ];
  if (c.failing + c.offline === 0) parts.push("all healthy");
  if (c.failing > 0) parts.push(`${String(c.failing)} failing`);
  if (c.offline > 0) parts.push(`${String(c.offline)} offline`);
  return parts.join(", ");
}

/** A dot's title: "budget · calls failing" (spec §2b). */
const DOT_TEXT: Record<MarkTone, string> = {
  live: "online",
  danger: "calls failing",
  offline: "offline",
  quiet: "no calls yet",
};

/** "budget · contract failing", as the board's dots say it. */
function dotTitle(v: AppView): string {
  const text =
    v.health.state === "contract"
      ? "contract failing"
      : DOT_TEXT[MARK[v.health.state]];
  return `${v.id} · ${text}`;
}

interface ClustersProps {
  clusters: readonly Cluster[];
  selected: string;
  onSelect: (key: string) => void;
  hub: string;
  callsPerMinute: number | undefined;
  panelId: string;
}

/**
 * Live wiring for 9+ apps (OverviewScale.dc.html, spec §2b): one cluster per
 * group, one dot per app. The clusters are the only tab stops; the dots are
 * decoration with a title for the mouse.
 */
export function Clusters({
  clusters,
  selected,
  onSelect,
  hub,
  callsPerMinute,
  panelId,
}: ClustersProps) {
  const layout = LAYOUTS[clusters.length] ?? LAYOUTS[6] ?? [];
  return (
    <div className="wire-host">
      <div className="relative aspect-clusters rounded-12 bg-bg-inset wire-dots">
        <svg
          viewBox={`0 0 ${String(VIEW.width)} ${String(VIEW.height)}`}
          aria-hidden="true"
          className="absolute inset-0 size-full"
        >
          {clusters.map((c, i) => {
            const [x, y] = layout[i] ?? [HUB.x, HUB.y];
            const d = `M${String(HUB.x)} ${String(HUB.y)} L ${String(x)} ${String(y)}`;
            return (
              <g key={c.key}>
                <path
                  d={d}
                  fill="none"
                  strokeWidth={(1 + c.callsPerMinute / 400).toFixed(1)}
                  className="stroke-border-control"
                />
                {c.callsPerMinute > 0 && (
                  <path
                    d={d}
                    className={`wire-flow ${c.failing > 0 ? "stroke-status-danger" : "stroke-accent-fg"}`}
                    style={flowStyle(c, c.key === selected)}
                  />
                )}
              </g>
            );
          })}
        </svg>
        <HubTile
          hub={hub}
          sub={`${callsPerMinute === undefined ? "–" : perMinute(callsPerMinute)}/min`}
        />
        {clusters.map((c, i) => {
          const [x, y] = layout[i] ?? [HUB.x, HUB.y];
          const on = c.key === selected;
          const hidden = c.apps.length - MAX_DOTS;
          return (
            // The name is the button; its ::after covers the card, so the
            // whole card is the target while its visible text stays the name
            // its label starts with (WCAG 2.5.3). The figures repeat the
            // label for the eye only.
            <div
              key={c.key}
              style={{
                left: pct(x, VIEW.width),
                top: pct(y, VIEW.height),
                animationDelay: `${(i * 0.06).toFixed(2)}s`,
              }}
              className={`flex wire-node animate-pop flex-col wire-cluster border text-text-primary transition-colors duration-250 hover:border-border-hover motion-reduce:animate-none ${on ? "border-accent-fg bg-bg-hover" : "border-border-control bg-bg-raised"}`}
            >
              <span className="flex items-baseline justify-between gap-6">
                <button
                  type="button"
                  aria-pressed={on}
                  aria-controls={panelId}
                  aria-label={spokenName(c)}
                  onClick={() => {
                    onSelect(c.key);
                  }}
                  className="min-w-0 truncate wire-cluster-hit text-left wire-cluster-name font-semibold"
                >
                  {shortName(c)}
                </button>
                <span
                  aria-hidden="true"
                  className="shrink-0 font-mono wire-cluster-meta text-text-muted"
                >
                  {perMinute(c.callsPerMinute)}/min
                </span>
              </span>
              <span aria-hidden="true" className="flex items-end gap-6">
                {/* Above the button's ::after, so each dot's title shows on
                    hover; a click here selects the cluster like the card. */}
                {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- mouse only: the name button is the keyboard and screen reader target */}
                <span
                  className="relative wire-cluster-dots"
                  onClick={() => {
                    onSelect(c.key);
                  }}
                >
                  {c.apps.slice(0, MAX_DOTS).map((v) => {
                    const tone = MARK[v.health.state];
                    return (
                      <StatusMark
                        key={v.id}
                        tone={tone}
                        shape="square"
                        size="wire-cluster-dot"
                        className={
                          tone === "danger"
                            ? "animate-alarm motion-reduce:animate-none"
                            : ""
                        }
                        title={dotTitle(v)}
                      />
                    );
                  })}
                </span>
                {hidden > 0 && (
                  <span className="font-mono wire-cluster-note text-text-muted">
                    +{hidden}
                  </span>
                )}
              </span>
              <span
                aria-hidden="true"
                className={`truncate font-mono wire-cluster-note ${c.failing > 0 ? "text-status-danger" : c.offline > 0 ? "text-text-secondary" : "text-text-muted"}`}
              >
                {noteOf(c)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Busier clusters flow faster; unselected wires dim to the canvas's .55. */
function flowStyle(c: Cluster, on: boolean): CSSProperties {
  return {
    animationDuration: `${(3.4 - Math.min(c.callsPerMinute, 1200) / 600).toFixed(2)}s`,
    opacity: on ? 1 : 0.55,
  };
}

/** The selected cluster's apps (OverviewScale.dc.html right column). */
export function GroupPanel({
  cluster,
  by,
  id,
}: {
  cluster: Cluster;
  by: GroupBy;
  id: string;
}) {
  const total = cluster.apps.length;
  const ok = total - cluster.failing - cluster.offline;
  const share = (n: number): CSSProperties => ({
    width: `${String((n / total) * 100)}%`,
    minWidth: n > 0 ? "2px" : 0,
  });
  // The parts don't overlap, so they add up to the bar: online is healthy,
  // as the canvas's nOk (BORG-404 design review).
  const summary = [
    plural(total, "app"),
    ok > 0 && `${count(ok)} online`,
    cluster.failing > 0 && `${count(cluster.failing)} failing`,
    cluster.offline > 0 && `${count(cluster.offline)} offline`,
  ].filter(Boolean);
  return (
    <section
      id={id}
      aria-labelledby={`${id}-name`}
      className="flex min-w-0 flex-col gap-14 rounded-16 border border-border-default bg-bg-surface p-18"
    >
      <div className="flex items-start justify-between gap-12">
        <div className="min-w-0">
          <p className="m-0 font-mono text-12 text-text-subtle">
            {by === "group" ? "GROUP" : "KIND"}
          </p>
          <h2
            id={`${id}-name`}
            className="m-0 mt-4 truncate text-22 font-semibold tracking--20"
          >
            {cluster.name}
          </h2>
        </div>
        <span className="shrink-0 pt-18 font-mono text-13 text-text-muted">
          {perMinute(cluster.callsPerMinute)} calls/min
        </span>
      </div>
      <div
        aria-hidden="true"
        className="flex h-6 gap-2 overflow-hidden rounded-3"
      >
        {ok > 0 && <span className="bg-accent-fg" style={share(ok)} />}
        {cluster.failing > 0 && (
          <span className="bg-status-danger" style={share(cluster.failing)} />
        )}
        {cluster.offline > 0 && (
          <span
            className="box-border rounded-1 mark-hollow"
            style={share(cluster.offline)}
          />
        )}
      </div>
      <p className="m-0 text-13 text-text-muted">{summary.join(" · ")}</p>
      <ul className="m-0 flex max-h-group-list list-none flex-col overflow-y-auto border-t border-border-divider p-0">
        {cluster.apps.map((v) => {
          const noteText = cluster.groupOf
            ? `${rowNote(v)} · ${cluster.groupOf.get(v.id) ?? ""}`
            : rowNote(v);
          return (
            <li key={v.id}>
              <Link
                to="/apps/$id"
                params={{ id: v.id }}
                className="focus-ring flex items-center gap-10 rounded-6 border-b border-border-divider px-6 py-9 text-text-secondary no-underline transition-colors duration-200 hover:bg-bg-hover hover:text-text-primary"
              >
                <StatusMark
                  tone={MARK[v.health.state]}
                  shape="square"
                  size="size-mark-square"
                />
                <span
                  title={v.id}
                  className="min-w-name grow truncate text-13-5 text-text-primary"
                >
                  {v.id}
                </span>
                {/* The note gives way first: the name keeps at least half
                    the row (BORG-404 design review). */}
                <span
                  title={noteText}
                  className={`min-w-0 truncate text-12 ${isFailing(v.health) ? "text-status-danger" : "text-text-subtle"}`}
                >
                  {noteText}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <GroupLink cluster={cluster} />
    </section>
  );
}

function rowNote(v: AppView): string {
  return v.health.state === "failing"
    ? "calls failing"
    : shortText(v.health, v.app.transport.kind, "list");
}

function GroupLink({ cluster }: { cluster: Cluster }) {
  const className =
    "focus-ring mt-auto self-start rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover";
  if (cluster.key === OTHER) {
    return (
      <Link to="/apps" className={className}>
        Open all apps in Apps →
      </Link>
    );
  }
  return (
    <Link to="/apps" search={{ group: cluster.key }} className={className}>
      Open {cluster.name} in Apps →
    </Link>
  );
}

const rowClass =
  "focus-ring flex items-center gap-12 border-b border-border-divider px-18 py-12 text-text-secondary no-underline transition-colors duration-200 hover:bg-bg-hover";

/** The row's badge, title, sub line and call to action, as on the board. */
function RowText({
  danger,
  title,
  sub,
  cta,
}: {
  danger: boolean;
  title: string;
  sub: string;
  cta: string;
}) {
  return (
    <>
      <span
        aria-hidden="true"
        className={`flex size-badge shrink-0 items-center justify-center rounded-7 text-12 ${danger ? "bg-bg-danger-subtle text-status-danger" : "bg-bg-control text-text-muted"}`}
      >
        {danger ? "✕" : <StatusMark tone="offline" />}
      </span>
      <span className="min-w-0 flex-1">
        <span
          title={title}
          className="block truncate text-13-5 text-text-primary"
        >
          {title}
        </span>
        <span className="mt-2 block truncate text-12 text-text-subtle">
          {sub}
        </span>
      </span>
      <span className="text-12-5 whitespace-nowrap text-text-muted">
        {cta} →
      </span>
    </>
  );
}

/**
 * One app that needs attention. A failing contract reads "budget contract
 * v3.1.0 is breaking" · "Finance · 2 rules paused" · "Review →", and
 * Review opens the Audit log for the app until Contracts exists
 * (ADR-0022 §10, BORG-413). The rest open the app in Apps.
 */
function AttentionRow({
  view: v,
  group,
  now,
}: {
  view: AppView;
  group: string;
  now: number;
}) {
  const { contract, lastFailure: last } = v.health;
  if (contract) {
    return (
      <Link to="/audit" search={{ app: v.id }} className={rowClass}>
        <RowText
          danger
          title={contractWords.attention(v.id, contract)}
          sub={`${group} · ${contractWords.paused(contract)}`}
          cta="Review"
        />
      </Link>
    );
  }
  const failing = v.health.state === "failing";
  return (
    <Link to="/apps/$id" params={{ id: v.id }} className={rowClass}>
      <RowText
        danger={failing}
        title={
          failing
            ? `${v.id} has ${plural(v.health.failingCalls, "failing call")}`
            : `${v.id} is offline`
        }
        sub={`${group} · ${
          failing
            ? last
              ? `last ${ago(now - Date.parse(last.at))}`
              : "in the last 15 min"
            : duration(v.health.offlineFor ?? 0)
        }`}
        cta="View"
      />
    </Link>
  );
}

/** At most 5 rows, then "Show all" (spec §2b). */
const MAX_ATTENTION = 5;

/**
 * Needs attention (OverviewScale.dc.html, spec §2b): apps whose contract
 * pauses rules, offline apps and apps with failing calls, one link each.
 */
export function NeedsAttention({
  views,
  groupOf,
  now,
}: {
  views: readonly AppView[];
  groupOf: (v: AppView) => string;
  now: number;
}) {
  const items = views.filter((v) => v.health.needsAttention);
  return (
    <section
      aria-labelledby="needs-attention"
      className="overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <div className="border-b border-border-row px-18 py-14">
        <h2 id="needs-attention" className="m-0 text-15 font-semibold">
          Needs attention
        </h2>
      </div>
      {items.length === 0 ? (
        <div className="flex items-center gap-12 px-18 py-12">
          <span className="min-w-0 flex-1">
            <span className="block text-13-5 text-text-primary">
              Nothing needs attention.
            </span>
            <span className="mt-2 block text-12 text-text-subtle">
              All {views.length} apps are online and their calls are succeeding.
            </span>
          </span>
        </div>
      ) : (
        <ul className="m-0 list-none p-0">
          {items.slice(0, MAX_ATTENTION).map((v) => (
            <li key={v.id}>
              <AttentionRow view={v} group={groupOf(v)} now={now} />
            </li>
          ))}
          {items.length > MAX_ATTENTION && (
            <li>
              <Link
                to="/apps"
                search={{ status: "problems" }}
                className="focus-ring block px-18 py-12 text-13 text-accent-fg no-underline hover:text-accent-hover"
              >
                Show all {items.length} →
              </Link>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
