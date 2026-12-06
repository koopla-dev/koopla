import type { EventSummary } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { StatusPill } from "../../features/events/StatusPill.js";
import {
  PANEL_HOLD,
  useEventFeed,
  useOfflineApps,
  type EventFeedView,
} from "../../features/events/useEventFeed.js";
import {
  BREAKS_CONTRACT,
  deliveryPill,
  NO_RULE,
  phaseOf,
  sameDay,
  shortDate,
  type OfflineApps,
  type Pill,
} from "../../features/events/wording.js";
import { useHubStatus } from "../../live/live.js";
import { useClock } from "../../ui/clock.js";
import { Icon } from "../../ui/Icon.js";
import { hoursMinutesSeconds } from "../../ui/time.js";

/** One line of an Overview panel: one delivery, or one event without any. */
interface Line {
  key: string;
  row: EventSummary;
  /** The called app and action, when the line is a delivery. */
  action: string | undefined;
  pill: Pill;
}

/**
 * The lines of the newest rows (spec §8): one per delivery, in rule order,
 * each with its event's time. Under Problems only failed and retrying
 * deliveries show, and events that broke their contract.
 */
export function linesOf(
  rows: readonly EventSummary[],
  problems: boolean,
  offline: OfflineApps,
  max: number,
): Line[] {
  const lines: Line[] = [];
  for (const row of rows) {
    if (!row.valid) {
      lines.push({
        key: row.id,
        row,
        action: undefined,
        pill: BREAKS_CONTRACT,
      });
    } else if (row.deliveries.length === 0) {
      if (!problems)
        lines.push({ key: row.id, row, action: undefined, pill: NO_RULE });
    } else {
      for (const d of row.deliveries) {
        const phase = phaseOf(d, offline);
        if (problems && phase !== "failed" && phase !== "retrying") continue;
        lines.push({
          key: `${row.id}:${d.rule}`,
          row,
          action: `${d.app}.${d.action}`,
          pill: deliveryPill(d, offline),
        });
      }
    }
    if (lines.length >= max) break;
  }
  return lines.slice(0, max);
}

/** The lines Event stream and Live events show. */
const STREAM_LINES = 8;
const LIVE_LINES = 6;

/**
 * Event stream (Dashboard.dc.html, spec §8): the newest 8 lines, with All
 * and Problems and a Pause that works as the Events page's does.
 */
export function EventStream() {
  const [problems, setProblems] = useState(false);
  const [paused, setPaused] = useState(false);
  const feed = useEventFeed(
    problems ? { status: ["failed", "retrying"] } : {},
    { hold: PANEL_HOLD, paused },
  );
  const connected = useHubStatus().phase === "online";
  return (
    <section
      aria-labelledby="event-stream"
      className="overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-12 border-b border-border-row px-18 py-14">
        <h2
          id="event-stream"
          className="m-0 flex items-center gap-10 text-15 font-semibold"
        >
          <LiveDot beating={!paused && connected} />
          Event stream
        </h2>
        <div className="flex items-center gap-8">
          <div
            role="group"
            aria-label="Show"
            className="flex gap-2 rounded-9 border border-border-default p-3"
          >
            {[false, true].map((p) => (
              <button
                key={String(p)}
                type="button"
                aria-pressed={problems === p}
                onClick={() => {
                  setProblems(p);
                }}
                className={`focus-ring h-24 rounded-6 px-10 text-12 transition-colors duration-200 ${problems === p ? "bg-bg-control text-text-primary" : "text-text-subtle hover:text-text-primary"}`}
              >
                {p ? "Problems" : "All"}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              setPaused(!paused);
            }}
            className="focus-ring btn-lift h-control rounded-8 border border-border-control px-12 text-12 text-text-secondary"
          >
            <span aria-hidden="true">{paused ? "▶ " : "❚❚ "}</span>
            {paused ? "Resume" : "Pause"}
          </button>
        </div>
      </div>
      <Lines
        feed={feed}
        problems={problems}
        max={STREAM_LINES}
        pillSize="text-12"
        lineClass="py-11"
      />
    </section>
  );
}

/**
 * Live events (OverviewScale.dc.html, spec §8): the newest 6 lines and a
 * link to the Events page. No chips and no Pause, as on the board.
 */
export function LiveEvents() {
  const feed = useEventFeed({}, { hold: PANEL_HOLD, paused: false });
  const connected = useHubStatus().phase === "online";
  return (
    <section
      aria-labelledby="live-events"
      className="min-w-0 overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <div className="flex items-center justify-between gap-12 border-b border-border-row px-18 py-14">
        <h2
          id="live-events"
          className="m-0 flex items-center gap-10 text-15 font-semibold"
        >
          <LiveDot beating={connected} />
          Live events
        </h2>
        <Link
          to="/events"
          className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
        >
          All events →
        </Link>
      </div>
      <Lines
        feed={feed}
        problems={false}
        max={LIVE_LINES}
        pillSize="text-11-5"
        lineClass="py-10"
      />
    </section>
  );
}

function LiveDot({ beating }: { beating: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`size-dot rounded-circle ${beating ? "animate-beat bg-accent-fg motion-reduce:animate-none" : "bg-text-disabled"}`}
    />
  );
}

function Lines({
  feed,
  problems,
  max,
  pillSize,
  lineClass,
}: {
  feed: EventFeedView;
  problems: boolean;
  max: number;
  pillSize: "text-11-5" | "text-12";
  lineClass: string;
}) {
  const offline = useOfflineApps();
  const now = useClock(60_000);
  if (feed.error) {
    return (
      <div className="flex flex-col items-start gap-8 px-18 py-16">
        <p className="m-0 text-13 text-text-muted">Couldn't load events.</p>
        <button
          type="button"
          onClick={feed.retry}
          className="focus-ring flex h-control items-center gap-6 rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
        >
          <Icon name="retry" size={13} stroke={2} />
          Retry
        </button>
      </div>
    );
  }
  if (!feed.loaded) return <SkeletonLines />;
  const lines = linesOf(feed.rows, problems, offline, max);
  if (lines.length === 0) {
    return (
      <p className="m-0 px-18 py-28 text-center text-13 text-text-subtle">
        {problems
          ? "No failed or retrying calls in the last 7 days."
          : "No events yet. They show up here as apps publish them."}
      </p>
    );
  }
  return (
    <ul className="m-0 list-none p-0">
      {lines.map((line) => {
        const at = Date.parse(line.row.receivedAt);
        const time = hoursMinutesSeconds(at);
        const ev = `${line.row.app}.${line.row.event}`;
        // The name comes from the content, so it holds the visible text:
        // "19:03:20, invoicer.invoice.paid to mailer.send_receipt,
        // delivered in 64 ms" (spec §8).
        return (
          <li key={line.key}>
            <Link
              to="/events"
              search={{
                event: line.row.id,
                ...(problems && { status: "problems" }),
              }}
              className={`focus-ring flex items-center gap-14 border-b border-border-divider px-18 text-text-secondary no-underline transition-colors duration-200 hover:bg-bg-hover ${lineClass} ${feed.batch.ids.has(line.row.id) ? "animate-row-in motion-reduce:animate-none" : ""}`}
            >
              <span
                title={`${shortDate(at)}, ${time}`}
                className="w-line-time shrink-0 font-mono text-12 text-text-subtle"
              >
                {sameDay(at, now) ? time : shortDate(at)}
                <span className="name-comma">, </span>
              </span>
              <span
                title={
                  line.action === undefined ? ev : `${ev} → ${line.action}`
                }
                className="min-w-0 flex-1 truncate font-mono text-12-5"
              >
                <span className="text-text-primary">{ev}</span>
                {line.action !== undefined && (
                  <>
                    <span aria-hidden="true" className="text-text-hint">
                      {" → "}
                    </span>
                    <span className="sr-only"> to </span>
                    <span className="text-text-muted">{line.action}</span>
                  </>
                )}
                <span className="name-comma">, </span>
              </span>
              <span className="sr-only">{line.pill.spoken}</span>
              <StatusPill pill={line.pill} size={pillSize} />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** 4 skeleton lines after 300 ms (spec §8). */
function SkeletonLines() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setShown(true);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, []);
  return (
    <div aria-busy="true" role="status" aria-label="Loading events">
      {shown &&
        Array.from({ length: 4 }, (_, i) => (
          <div
            key={i}
            aria-hidden="true"
            className="flex items-center gap-14 border-b border-border-divider px-18 py-14"
          >
            <span className="block h-12 w-line-time rounded-4 bg-bg-control" />
            <span className="block h-12 flex-1 rounded-4 bg-bg-control" />
          </div>
        ))}
    </div>
  );
}
