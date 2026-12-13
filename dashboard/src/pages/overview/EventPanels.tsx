import type { DeliverySummary, EventSummary } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  LiveRegion,
  useAnnouncer,
  type Announce,
} from "../../features/pairing/announce.js";
import { useCan } from "../../features/roles/useYou.js";
import { ReplayButton } from "./ReplayButton.js";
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
  /** The line's delivery, when it has one. */
  delivery: DeliverySummary | undefined;
  /** The called app and action, when the line is a delivery. */
  action: string | undefined;
  pill: Pill;
}

/**
 * The lines of the newest rows (spec §8): one per delivery, in rule order,
 * each with its event's time. Under Problems only failed and retrying
 * deliveries show, and events that broke their contract, and the calls in
 * kept: those replayed from the panel (§12.7).
 */
export function linesOf(
  rows: readonly EventSummary[],
  problems: boolean,
  offline: OfflineApps,
  max: number,
  kept: ReadonlySet<string> = new Set(),
): Line[] {
  const lines: Line[] = [];
  for (const row of rows) {
    if (!row.valid) {
      lines.push({
        key: row.id,
        row,
        delivery: undefined,
        action: undefined,
        pill: BREAKS_CONTRACT,
      });
    } else if (row.deliveries.length === 0) {
      if (!problems)
        lines.push({
          key: row.id,
          row,
          delivery: undefined,
          action: undefined,
          pill: NO_RULE,
        });
    } else {
      for (const d of row.deliveries) {
        const phase = phaseOf(d, offline);
        const problem = phase === "failed" || phase === "retrying";
        if (problems && !problem && !kept.has(d.call)) continue;
        lines.push({
          key: `${row.id}:${d.rule}`,
          row,
          delivery: d,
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
  // Calls replayed from the panel, by call id, with their event's id: under
  // Problems they stay until 8 newer lines push them out (spec §12.7).
  const [kept, setKept] = useState<ReadonlyMap<string, string>>(new Map());
  const feed = useEventFeed(
    problems ? { status: ["failed", "retrying"] } : {},
    { hold: PANEL_HOLD, paused, keep: [...new Set(kept.values())] },
  );
  const connected = useHubStatus().phase === "online";
  const [message, announce] = useAnnouncer();
  const replay = useMemo<Replay>(
    () => ({
      announce,
      kept: new Set(kept.keys()),
      keep: (call, event) => {
        setKept((k) => new Map(k).set(call, event));
      },
      shown: (calls) => {
        setKept((k) => {
          const left = [...k].filter(([call]) => calls.has(call));
          return left.length === k.size ? k : new Map(left);
        });
      },
    }),
    [announce, kept],
  );
  return (
    <section
      aria-labelledby="event-stream"
      className="overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <LiveRegion message={message} />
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
                  setKept(new Map());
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
        replay={replay}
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

/** What the Event stream's lines need to offer Replay (spec §12.7). */
interface Replay {
  announce: Announce;
  /** The calls replayed from the panel. */
  kept: ReadonlySet<string>;
  keep: (call: string, event: string) => void;
  /** The calls the panel shows now: kept calls not among them leave. */
  shown: (calls: ReadonlySet<string>) => void;
}

/** A failed line offers Replay, unless its map failed (spec §12.7). */
function replayable(d: DeliverySummary | undefined): d is DeliverySummary {
  return d?.state === "failed" && d.reason !== "mapping_error";
}

function Lines({
  feed,
  problems,
  max,
  pillSize,
  lineClass,
  replay,
}: {
  feed: EventFeedView;
  problems: boolean;
  max: number;
  pillSize: "text-11-5" | "text-12";
  lineClass: string;
  replay?: Replay;
}) {
  const offline = useOfflineApps();
  const now = useClock(60_000);
  const lines =
    feed.loaded && !feed.error
      ? linesOf(feed.rows, problems, offline, max, replay?.kept)
      : undefined;
  const shownCalls = (lines ?? [])
    .flatMap((l) => (l.delivery ? [l.delivery.call] : []))
    .join("\n");
  const shown = replay?.shown;
  const loaded = lines !== undefined;
  useEffect(() => {
    if (loaded && shown) shown(new Set(shownCalls.split("\n")));
  }, [loaded, shownCalls, shown]);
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
  if (lines === undefined) return <SkeletonLines />;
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
      {lines.map((line) => (
        <LineItem
          key={line.key}
          line={line}
          problems={problems}
          now={now}
          pillSize={pillSize}
          lineClass={lineClass}
          animated={feed.batch.ids.has(line.row.id)}
          replay={replay}
        />
      ))}
    </ul>
  );
}

/**
 * One line: a link to the event, and on the Event stream's failed lines
 * Replay after it, outside the link (spec §12.7).
 */
function LineItem({
  line,
  problems,
  now,
  pillSize,
  lineClass,
  animated,
  replay,
}: {
  line: Line;
  problems: boolean;
  now: number;
  pillSize: "text-11-5" | "text-12";
  lineClass: string;
  animated: boolean;
  replay: Replay | undefined;
}) {
  const linkRef = useRef<HTMLAnchorElement>(null);
  const at = Date.parse(line.row.receivedAt);
  const time = hoursMinutesSeconds(at);
  const ev = `${line.row.app}.${line.row.event}`;
  const d = line.delivery;
  // While its request is out, Replay stays, even once the stream has
  // moved the call on.
  const [sending, setSending] = useState(false);
  // Replay is for editors and owners (settings spec §6.2).
  const mayReplay = useCan()("editor");
  const offer =
    mayReplay &&
    replay !== undefined &&
    d !== undefined &&
    (sending || replayable(d));
  // The name comes from the content, so it holds the visible text:
  // "19:03:20, invoicer.invoice.paid to mailer.send_receipt,
  // delivered in 64 ms" (spec §8).
  return (
    <li
      className={`flex items-center border-b border-border-divider transition-colors duration-200 hover:bg-bg-hover ${animated ? "animate-row-in motion-reduce:animate-none" : ""}`}
    >
      <Link
        ref={linkRef}
        to="/events"
        search={{
          event: line.row.id,
          ...(problems && { status: "problems" }),
        }}
        className={`focus-ring flex min-w-0 flex-1 items-center gap-14 pl-18 text-text-secondary no-underline ${offer ? "pr-14" : "pr-18"} ${lineClass}`}
      >
        <span
          title={`${shortDate(at)}, ${time}`}
          className="w-line-time shrink-0 font-mono text-12 text-text-subtle"
        >
          {sameDay(at, now) ? time : shortDate(at)}
          <span className="name-comma">, </span>
        </span>
        <span
          title={line.action === undefined ? ev : `${ev} → ${line.action}`}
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
      {offer && (
        <span className="flex shrink-0 pr-18">
          <ReplayButton
            event={ev}
            delivery={d}
            announce={replay.announce}
            onSend={() => {
              setSending(true);
              replay.keep(d.call, line.row.id);
            }}
            onDone={(gone) => {
              setSending(false);
              if (gone) linkRef.current?.focus();
            }}
          />
        </span>
      )}
    </li>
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
