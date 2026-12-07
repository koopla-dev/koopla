import { Link, useNavigate } from "@tanstack/react-router";
import { useRef, type CSSProperties, type RefObject } from "react";
import {
  duration,
  KIND_LABEL,
  perMinute,
  plural,
} from "../../features/apps/format.js";
import { isFailing, MARK, pausedRules } from "../../features/apps/health.js";
import {
  connectionsOf,
  lastCallText,
  neighbours,
  type Connection,
  type LastCallText,
  type Neighbour,
  type RuleView,
} from "../../features/apps/rules.js";
import type { AppView } from "../../features/apps/view.js";
import { StatusMark } from "../../ui/StatusMark.js";
import type { RulesError } from "./RuleLanes.js";
import { appsSearch } from "./search.js";

/** The rules the Focus view reads: undefined while they load. */
export interface FocusRules {
  rules: readonly RuleView[] | undefined;
  /** Set when the rule set couldn't load. */
  error: RulesError | undefined;
}

/**
 * Focus on one app (DashboardScale.dc.html, spec §3): the apps that send to
 * it on the left, the apps it calls on the right, and every connection in
 * the table below.
 */
export function FocusView({
  view,
  views,
  rules,
  missing,
  id,
  labelledBy,
}: {
  view: AppView | undefined;
  /** Every app, problems first: the graph's order and "the other N". */
  views: readonly AppView[];
  rules: FocusRules;
  /** The id in the URL when no app has it. */
  missing: string | undefined;
  id: string;
  labelledBy: string;
}) {
  return (
    <div id={id} role="tabpanel" aria-labelledby={labelledBy}>
      {view ? (
        <Focus view={view} views={views} rules={rules} />
      ) : (
        <div className="flex flex-col items-start gap-8 px-18 py-16">
          <h2 className="m-0 text-15 font-semibold">
            {missing === undefined
              ? "No app to show"
              : `No app called "${missing}" on this hub.`}
          </h2>
          <Link
            to="/apps"
            search={(s) => appsSearch(s)}
            className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
          >
            Show all apps
          </Link>
        </div>
      )}
    </div>
  );
}

/** The canvas's box, its two columns and its row step. */
const BOX = { width: 900, height: 440 } as const;
const SIDE_X = { in: 150, out: 750 } as const;
const MIDDLE_Y = 220;
const ROW_STEP = 96;
/** A side holds 4 nodes; past that the 4th says "+N more" (spec §3). */
const SLOTS = 4;

function Focus({
  view,
  views,
  rules,
}: {
  view: AppView;
  views: readonly AppView[];
  rules: FocusRules;
}) {
  const tableRef = useRef<HTMLTableElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const kind = KIND_LABEL[view.app.transport.kind];
  const meta = [view.app.group, kind].filter(Boolean).join(" · ");
  const status = statusLine(view);
  const connections = rules.rules && connectionsOf(view.id, rules.rules, views);
  const sides = connections && {
    in: neighbours(connections, "in"),
    out: neighbours(connections, "out"),
  };
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-12 px-18 py-16">
        <div className="min-w-0">
          <h2
            ref={headingRef}
            tabIndex={-1}
            title={view.id}
            className="m-0 truncate text-15 font-semibold outline-none"
          >
            Focus: {view.id}
          </h2>
          <p className="m-0 mt-4 text-12-5 text-text-subtle">
            {sides ? (
              <SubLine view={view} views={views} sides={sides} />
            ) : rules.error ? (
              <>
                Couldn't load the rules that connect it.{" "}
                <button
                  type="button"
                  onClick={rules.error.retry}
                  className="focus-ring rounded-4 text-accent-fg hover:text-accent-hover"
                >
                  Retry
                </button>
              </>
            ) : (
              "Loading connections…"
            )}
          </p>
        </div>
        <div className="flex flex-col items-end gap-4">
          <span className="font-mono text-12 text-text-muted">{meta}</span>
          <Link
            to="/events"
            search={{ app: view.id }}
            className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
          >
            See its events →
          </Link>
        </div>
      </div>
      <div className="px-18 pb-18">
        <div className="wire-host">
          <div className="relative aspect-clusters rounded-12 bg-bg-inset wire-dots">
            {sides && <Wires view={view} sides={sides} />}
            <div
              className={`wire-centre flex flex-col wire-focus border bg-bg-focus ${status.border}`}
            >
              <span className="font-mono wire-focus-kind text-text-muted">
                {kind}
              </span>
              <span
                title={view.id}
                className="truncate wire-focus-name font-semibold tracking--20"
              >
                {view.id}
              </span>
              <span className={`wire-focus-status ${status.color}`}>
                {status.text}
              </span>
            </div>
            {sides && (
              <Peers
                id={view.id}
                sides={sides}
                tableRef={tableRef}
                headingRef={headingRef}
              />
            )}
          </div>
        </div>
        {connections && connections.length > 0 && (
          <ConnectionsTable
            id={view.id}
            connections={connections}
            tableRef={tableRef}
          />
        )}
      </div>
    </>
  );
}

interface Sides {
  in: Neighbour[];
  out: Neighbour[];
}

/** "Showing 1 app and its 3 direct connections. The other 52 apps are hidden." */
function SubLine({
  view,
  views,
  sides,
}: {
  view: AppView;
  views: readonly AppView[];
  sides: Sides;
}) {
  const connected = new Set([...sides.in, ...sides.out].map((n) => n.app));
  if (connected.size === 0) {
    return (
      <>
        No rule connects {view.id} to another app yet. Rules live in git: add
        one, then run <code className="font-mono">koopla rules apply</code>.
      </>
    );
  }
  const rest = views.filter(
    (v) => v.id !== view.id && !connected.has(v.id),
  ).length;
  const hidden =
    rest === 0
      ? ""
      : rest === 1
        ? " The other app is hidden."
        : ` The other ${String(rest)} apps are hidden.`;
  return (
    <>
      Showing 1 app and its {plural(connected.size, "direct connection")}.
      {hidden}
    </>
  );
}

/** A side's slots: up to 4 apps, or 3 and a "+N more" node. */
function slots(list: readonly Neighbour[]): {
  shown: Neighbour[];
  more: number;
} {
  if (list.length <= SLOTS) return { shown: [...list], more: 0 };
  return { shown: list.slice(0, SLOTS - 1), more: list.length - (SLOTS - 1) };
}

/** y = 220 + (i − (n−1)/2) × 96 (DashboardScale.dc.html). */
function slotY(i: number, n: number): number {
  return MIDDLE_Y + (i - (n - 1) / 2) * ROW_STEP;
}

function wirePath(dir: Connection["dir"], y: number): string {
  const Y = String(y);
  return dir === "in"
    ? `M245 ${Y} C 300 ${Y}, 300 220, 360 220`
    : `M540 220 C 600 220, 600 ${Y}, 655 ${Y}`;
}

/** A wire is red when a rule on it fails, and flows while it has calls. */
function wireTone(n: Neighbour): { stroke: string; flows: boolean } {
  const failing = n.rules.some((r) => r.state === "failing");
  return {
    stroke: failing ? "stroke-status-danger" : "stroke-accent-fg",
    flows:
      n.view?.health.state !== "offline" &&
      n.rules.some((r) => (r.callsPerMinute ?? 0) > 0),
  };
}

function Wires({ view, sides }: { view: AppView; sides: Sides }) {
  const wires = (["in", "out"] as const).flatMap((dir) => {
    const { shown, more } = slots(sides[dir]);
    const n = shown.length + (more > 0 ? 1 : 0);
    return shown.map((peer, i) => ({ dir, peer, i, y: slotY(i, n) }));
  });
  return (
    <svg
      viewBox={`0 0 ${String(BOX.width)} ${String(BOX.height)}`}
      aria-hidden="true"
      className="absolute inset-0 hidden size-full wire-wide:block"
    >
      {wires.map((w) => (
        <path
          key={`base-${w.dir}-${w.peer.app}`}
          d={wirePath(w.dir, w.y)}
          fill="none"
          strokeWidth={1.5}
          strokeDasharray={
            w.peer.view?.health.state === "offline" ? "4 5" : undefined
          }
          className="stroke-border-control"
        />
      ))}
      {wires.map((w) => {
        const tone = wireTone(w.peer);
        return tone.flows ? (
          <path
            key={`flow-${w.dir}-${w.peer.app}`}
            d={wirePath(w.dir, w.y)}
            className={`wire-flow ${tone.stroke}`}
            style={flowTiming(w.i, isFailing(view.health))}
          />
        ) : null;
      })}
    </svg>
  );
}

/** The canvas's timings, per slot. */
function flowTiming(i: number, fast: boolean): CSSProperties {
  return {
    animationDuration: fast ? "1.1s" : `${(1.8 + i * 0.3).toFixed(2)}s`,
    animationDelay: `${(i * 0.35).toFixed(2)}s`,
  };
}

const pct = (v: number, of: number) => `${String((v / of) * 100)}%`;

/** How a connected app's state reads in its node's name. */
function peerState(n: Neighbour): string {
  if (n.view === undefined) return "not on this hub";
  switch (n.view.health.state) {
    case "contract":
      return "contract failing";
    case "offline":
      return "offline";
    case "failing":
      return "calls failing";
    default:
      return "online";
  }
}

/**
 * What a node's name adds to the app id it shows, for screen readers: its
 * side and its state. A node's name starts with its visible text (WCAG
 * 2.5.3), so this follows the id rather than replacing it.
 */
function peerDetail(id: string, dir: Connection["dir"], n: Neighbour): string {
  const how = dir === "in" ? `sends to ${id}` : `called by ${id}`;
  return `, ${how}, ${peerState(n)}`;
}

/** What "+N more" adds for screen readers, after its visible text. */
function moreDetail(id: string, dir: Connection["dir"]): string {
  return dir === "in"
    ? `apps send to ${id}. Show them in the table`
    : `apps ${id} calls. Show them in the table`;
}

/**
 * The connected apps: buttons that focus that app. The button goes with the
 * graph it was in, so focus moves to the new "Focus: {id}" heading. Under
 * 560px only the centre stays, and the connections table, whose app names
 * are links too, stands in for the graph (spec §2a's fallback).
 */
function Peers({
  id,
  sides,
  tableRef,
  headingRef,
}: {
  id: string;
  sides: Sides;
  tableRef: RefObject<HTMLTableElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const navigate = useNavigate();
  const go = (app: string) => {
    void navigate({
      to: "/apps/$id",
      params: { id: app },
      search: (s) => appsSearch(s),
    }).then(() => {
      headingRef.current?.focus();
    });
  };
  // Focusing the table scrolls it into view.
  const showTable = () => {
    tableRef.current?.focus();
  };
  const sideNodes = (dir: Connection["dir"]) => {
    const { shown, more } = slots(sides[dir]);
    const n = shown.length + (more > 0 ? 1 : 0);
    const at = (i: number): CSSProperties => ({
      left: pct(SIDE_X[dir], BOX.width),
      top: pct(slotY(i, n), BOX.height),
    });
    const nodeClass =
      "focus-ring flex wire-node items-center wire-peer border border-border-control bg-bg-raised text-left text-text-primary transition-colors duration-250 hover:border-border-hover";
    return (
      <>
        {shown.map((peer, i) => (
          <button
            key={peer.app}
            type="button"
            title={peer.app}
            onClick={() => {
              go(peer.app);
            }}
            style={at(i)}
            className={nodeClass}
          >
            <StatusMark
              tone={peer.view ? MARK[peer.view.health.state] : "offline"}
              size="wire-peer-dot"
            />
            <span className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="truncate wire-peer-name font-semibold">
                {peer.app}
                <span className="sr-only">{peerDetail(id, dir, peer)}</span>
              </span>
              <span
                aria-hidden="true"
                className="truncate font-mono wire-peer-via text-text-muted"
              >
                {via(peer)}
              </span>
            </span>
          </button>
        ))}
        {more > 0 && (
          <button
            type="button"
            onClick={showTable}
            style={at(SLOTS - 1)}
            className={`${nodeClass} justify-center border-dashed font-mono wire-peer-name text-text-muted`}
          >
            +{more} more <span className="sr-only">{moreDetail(id, dir)}</span>
          </button>
        )}
      </>
    );
  };
  return (
    <>
      {sides.in.length > 0 && (
        <SideLabel x={SIDE_X.in}>{`sends to ${id}`}</SideLabel>
      )}
      {sides.out.length > 0 && (
        <SideLabel x={SIDE_X.out}>{`${id} calls`}</SideLabel>
      )}
      {/* Tab order: the left side top to bottom, then the right. */}
      <div
        role="group"
        aria-label={`Connections of ${id}`}
        className="hidden wire-wide:block"
      >
        {sideNodes("in")}
        {sideNodes("out")}
      </div>
    </>
  );
}

function SideLabel({ x, children }: { x: number; children: string }) {
  return (
    <span
      aria-hidden="true"
      style={{ left: pct(x, BOX.width) }}
      className="hidden truncate font-mono wire-side-label tracking-40 text-text-subtle uppercase wire-wide:block"
    >
      {children}
    </span>
  );
}

/** "Finance · web app", or the kind alone. */
function via(n: Neighbour): string {
  if (n.view === undefined) return "not on this hub";
  return [n.view.app.group, KIND_LABEL[n.view.app.transport.kind]]
    .filter(Boolean)
    .join(" · ");
}

const head =
  "py-9 text-left font-mono text-11 font-normal tracking-40 text-text-subtle";
const TONE: Record<LastCallText["tone"], string> = {
  ok: "text-accent-fg",
  failing: "text-status-danger",
  retrying: "text-text-secondary",
  none: "text-text-subtle",
};

/**
 * Every connection, not only the graph's 8 (spec §3): the graph's text
 * equivalent, one row per rule.
 */
function ConnectionsTable({
  id,
  connections,
  tableRef,
}: {
  id: string;
  connections: readonly Connection[];
  tableRef: RefObject<HTMLTableElement | null>;
}) {
  return (
    <div className="mt-14 overflow-x-auto rounded-12 border border-border-default">
      <table
        ref={tableRef}
        tabIndex={-1}
        aria-label={`Connections of ${id}`}
        className="focus-ring w-full table-fixed border-collapse text-13"
      >
        <colgroup>
          <col className="w-col-dir" />
          <col />
          <col />
          <col className="w-col-per-min" />
          <col className="w-col-last-call" />
        </colgroup>
        <thead className="bg-bg-inset">
          <tr>
            <th scope="col" className={`${head} pl-14`}>
              DIR
            </th>
            <th scope="col" className={`${head} pl-12`}>
              APP
            </th>
            <th scope="col" className={`${head} pl-12`}>
              RULE
            </th>
            <th scope="col" className={`${head} pl-12 text-right`}>
              PER MIN
            </th>
            <th scope="col" className={`${head} px-12`}>
              LAST CALL
            </th>
          </tr>
        </thead>
        <tbody>
          {connections.map((c) => {
            const last = lastCallText(c.rule.lastCall);
            return (
              <tr
                key={`${c.dir}-${c.rule.id}`}
                className="border-t border-border-divider"
              >
                <td className="py-9 pl-14 font-mono text-11-5 whitespace-nowrap text-text-muted">
                  {c.dir === "in" ? "→ in" : "out →"}
                  <span className="sr-only">
                    {c.dir === "in" ? ` sends to ${id}` : ` called by ${id}`}
                  </span>
                </td>
                <td className="truncate py-9 pl-12">
                  <Link
                    to="/apps/$id"
                    params={{ id: c.app }}
                    search={(s) => appsSearch(s)}
                    title={c.app}
                    className="focus-ring rounded-4 text-text-primary no-underline hover:text-accent-fg"
                  >
                    {c.app}
                  </Link>
                </td>
                <td className="py-9 pl-12">
                  <span
                    title={c.rule.id}
                    className="block truncate font-mono text-12 text-text-muted"
                  >
                    {c.rule.id}
                  </span>
                </td>
                <td className="py-9 pl-12 text-right font-mono text-12 tabular-nums">
                  {c.rule.callsPerMinute === undefined
                    ? "–"
                    : perMinute(c.rule.callsPerMinute)}
                </td>
                <td
                  className={`truncate px-12 py-9 font-mono text-11-5 ${TONE[last.tone]}`}
                >
                  {last.text}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The centre node's status line, in §1's colours (spec §3). */
function statusLine(view: AppView): {
  text: string;
  color: string;
  border: string;
} {
  const h = view.health;
  switch (h.state) {
    case "contract":
      return {
        text: `✕ contract failing · ${plural(pausedRules(h), "rule")} paused`,
        color: "text-status-danger",
        border: "border-status-danger",
      };
    case "offline":
      return {
        text: `offline · ${duration(h.offlineFor ?? 0)}`,
        color: "text-text-muted",
        border: "border-border-hover",
      };
    case "failing":
      return {
        text: `✕ ${plural(h.failingCalls, "call")} failing`,
        color: "text-status-danger",
        border: "border-status-danger",
      };
    case "new":
    case "quiet":
      return {
        text: "no calls yet",
        color: "text-text-subtle",
        border: "border-border-hover",
      };
    case "healthy":
      return {
        text:
          h.callsPerMinute === undefined
            ? "● online"
            : `● online · ${perMinute(h.callsPerMinute)} calls/min`,
        color: "text-accent-fg",
        border: "border-accent-fg",
      };
  }
}
