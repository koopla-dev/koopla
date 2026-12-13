import type {
  CallAttempt,
  DeliveryDetail,
  DeliveryReplay,
  EventDetail,
  EventSummary,
  RuleSet,
} from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { ApiError } from "../../api/errors.js";
import {
  eventDetailQuery,
  ruleRevisionQuery,
  rulesQuery,
} from "../../api/queries.js";
import { byWhom, replayRun, ruleChange } from "../../features/events/replay.js";
import { TONE_TEXT } from "../../features/events/StatusPill.js";
import {
  attemptLine,
  attemptWords,
  deliveryPill,
  hasNoBody,
  matchedTitle,
  phaseOf,
  receivedAt,
  stepSub,
  unmappedInput,
  withMillis,
  type OfflineApps,
} from "../../features/events/wording.js";
import type { Announce } from "../../features/pairing/announce.js";
import { Icon } from "../../ui/Icon.js";
import { hoursMinutesSeconds } from "../../ui/time.js";
import { JsonBox } from "../../ui/JsonBox.js";
import { useCan } from "../../features/roles/useYou.js";
import { ReplayArea } from "./ReplayArea.js";

export interface DetailProps {
  /** The event shown, after the keyboard's 150 ms; undefined for none. */
  id: string | undefined;
  /** Its row in the feed, when held: the header shows at once. */
  row: EventSummary | undefined;
  offline: OfflineApps;
  now: number;
  onApp: (app: string) => void;
  onRule: (rule: string) => void;
  /** Clears ?event=: "Show the newest events". */
  onClear: () => void;
  announce: Announce;
  className: string;
  /** The pane's height, which runs to the bottom of the viewport. */
  style?: { height: string } | undefined;
}

/**
 * The detail panel (Events.dc.html right column, spec §5): the header, the
 * delivery timeline, the payload, then one section per call. It refetches
 * when the row's changes grows, keeping what it shows until then.
 */
export function Detail({
  id,
  row,
  offline,
  now,
  onApp,
  onRule,
  onClear,
  announce,
  className,
  style,
}: DetailProps) {
  const headingId = useId();
  const detail = useQuery({
    ...eventDetailQuery(id ?? "", row?.changes),
    enabled: id !== undefined,
    placeholderData: (previous) =>
      previous !== undefined && previous.id === id ? previous : undefined,
  });

  if (id === undefined) {
    return (
      <section
        aria-label="Event detail"
        style={style}
        className={`flex items-center justify-center p-18 ${className}`}
      >
        <p className="m-0 max-w-pair-text text-center text-13 text-text-subtle">
          Select an event to see its payload, the input each rule sent and every
          response.
        </p>
      </section>
    );
  }

  const gone = detail.error instanceof ApiError && detail.error.status === 404;
  if (gone) {
    return (
      <section
        aria-labelledby={headingId}
        style={style}
        className={`flex flex-col items-start gap-8 p-18 ${className}`}
      >
        <h2 id={headingId} className="m-0 text-15 font-semibold">
          This event is gone
        </h2>
        <p className="m-0 text-13 text-text-muted">
          Events are kept for 7 days, so{" "}
          <span className="font-mono wrap-anywhere">{id}</span> is no longer on
          this hub.
        </p>
        <button
          type="button"
          onClick={onClear}
          className="focus-ring mt-4 h-control rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
        >
          Show the newest events
        </button>
      </section>
    );
  }

  const shown: EventSummary | EventDetail | undefined = detail.data ?? row;
  return (
    <section
      aria-labelledby={headingId}
      style={style}
      className={`flex flex-col gap-16 overflow-y-auto p-18 ${className}`}
    >
      <Header
        id={id}
        shown={shown}
        headingId={headingId}
        now={now}
        onApp={onApp}
      />
      {detail.data ? (
        <Body
          key={detail.data.id}
          detail={detail.data}
          offline={offline}
          onApp={onApp}
          onRule={onRule}
          announce={announce}
        />
      ) : detail.isError ? (
        <div className="flex flex-col items-start gap-8">
          <p className="m-0 text-13 font-semibold">Couldn't load this event.</p>
          <p className="m-0 text-13 text-text-muted">
            {detail.error instanceof ApiError
              ? (detail.error.problem?.title ?? detail.error.message)
              : detail.error.message}
          </p>
          <button
            type="button"
            onClick={() => void detail.refetch()}
            className="focus-ring flex h-control items-center gap-6 rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
          >
            <Icon name="retry" size={13} stroke={2} />
            Retry
          </button>
        </div>
      ) : (
        <Skeleton />
      )}
    </section>
  );
}

function Header({
  id,
  shown,
  headingId,
  now,
  onApp,
}: {
  id: string;
  shown: EventSummary | undefined;
  headingId: string;
  now: number;
  onApp: (app: string) => void;
}) {
  return (
    <div>
      <p className="m-0 font-mono text-12 text-text-subtle wrap-anywhere">
        {id}
      </p>
      <h2
        id={headingId}
        className="m-0 mt-4 font-mono text-17 font-medium wrap-anywhere"
      >
        {shown ? `${shown.app}.${shown.event}` : "Loading event…"}
      </h2>
      {shown && (
        <p className="m-0 mt-6 text-12-5 text-text-muted">
          from{" "}
          <FilterButton
            label={`Show only events that involve ${shown.app}`}
            onClick={() => {
              onApp(shown.app);
            }}
          >
            {shown.app}
          </FilterButton>{" "}
          · {receivedAt(Date.parse(shown.receivedAt), now)}
        </p>
      )}
    </div>
  );
}

/** Skeleton blocks for the timeline and payload, after 300 ms (spec §6). */
function Skeleton() {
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
    <div aria-busy="true" aria-label="Loading the event" role="status">
      {shown && (
        <div className="flex flex-col gap-12">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              aria-hidden="true"
              className="block h-12 rounded-4 bg-bg-control"
            />
          ))}
          <span
            aria-hidden="true"
            className="block h-120 rounded-10 bg-bg-control"
          />
        </div>
      )}
    </div>
  );
}

/** A text button that sets a filter (spec §4). */
export function FilterButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="focus-ring inline min-h-24 rounded-4 p-0 text-text-secondary underline decoration-dotted underline-offset-2 hover:decoration-solid"
    >
      {children}
    </button>
  );
}

interface Step {
  key: string;
  title: ReactNode;
  sub: ReactNode;
  subClass: string;
  dot: string;
  hollow: boolean;
  /** Below the sub line: an invalid event's contract problems. */
  problems?: readonly { at: string; message: string }[];
}

function Body({
  detail,
  offline,
  onApp,
  onRule,
  announce,
}: {
  detail: EventDetail;
  offline: OfflineApps;
  onApp: (app: string) => void;
  onRule: (rule: string) => void;
  announce: Announce;
}) {
  // Replaying is for editors and owners (settings spec §6.2).
  const mayReplay = useCan()("editor");
  // The rules as they are now, and as they were when the event arrived,
  // only for an event with a failed call (spec §12.3).
  const failed = detail.deliveries.some((d) => d.state === "failed");
  const active = useQuery({ ...rulesQuery, enabled: failed });
  const then = useQuery({
    ...ruleRevisionQuery(detail.ruleSet ?? 0),
    enabled: failed && detail.ruleSet !== null,
  });
  const change = (rule: string) =>
    ruleChange(rule, then.data, active.data, active.isError || then.isError);
  const steps = timeline(detail, offline, onApp, onRule, active.data);
  // Only the first steps rise in; those a refetch adds don't (spec §5).
  const [first] = useState(() => new Set(steps.map((s) => s.key)));
  return (
    <>
      <div>
        <p className="m-0 mb-10 text-12 text-text-subtle">Delivery</p>
        <ol className="m-0 list-none p-0">
          {steps.map((s, i) => (
            <li
              key={s.key}
              className={`flex gap-12 ${first.has(s.key) ? "animate-step motion-reduce:animate-none" : ""}`}
              style={
                first.has(s.key)
                  ? { animationDelay: `${String(i * 60)}ms` }
                  : undefined
              }
            >
              <div
                aria-hidden="true"
                className="flex w-step-rail flex-none flex-col items-center"
              >
                <span
                  className={`mt-4 box-border size-step-dot rounded-circle border-2 border-current ${s.dot} ${s.hollow ? "" : "bg-current"}`}
                />
                <span
                  className={`min-h-step-line w-1 flex-1 ${i === steps.length - 1 ? "" : "bg-border-control"}`}
                />
              </div>
              <div className="min-w-0 pb-12">
                <p className="m-0 text-13 text-text-primary wrap-anywhere">
                  {s.title}
                </p>
                <p
                  className={`m-0 mt-3 font-mono text-11-5 wrap-anywhere ${s.subClass}`}
                >
                  {s.sub}
                </p>
                {s.problems && (
                  <div className="mt-6">
                    <Problems problems={s.problems} />
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
      {mayReplay && (
        <ReplayArea
          detail={detail}
          change={change}
          activeRevision={active.data?.revision}
          announce={announce}
        />
      )}
      <JsonBox
        value={detail.payload}
        label="Payload"
        copyLabel="Copy payload"
        announce={announce}
      />
      {detail.deliveries.map((d) => (
        <CallSection
          key={d.rule}
          delivery={d}
          rules={active.data}
          announce={announce}
        />
      ))}
    </>
  );
}

/**
 * The revision a replay with the current rules ran: the active one, when it
 * was applied before the replay. A later apply hides it, since the replay
 * then ran an older one.
 */
function revisionOf(
  replay: DeliveryReplay,
  rules: RuleSet | undefined,
): number | undefined {
  if (rules?.appliedAt == null) return undefined;
  return Date.parse(rules.appliedAt) <= Date.parse(replay.at)
    ? rules.revision
    : undefined;
}

const clock = (iso: string) => hoursMinutesSeconds(Date.parse(iso));

/** "1 attempt", "3 attempts". */
const attemptsWord = (n: number) =>
  `${String(n)} ${n === 1 ? "attempt" : "attempts"}`;

/**
 * A replayed call step's sub line: how the run before its latest replay
 * ended (spec §12.4). Its reason isn't kept, so it says what happened.
 */
function beforeSub(d: DeliveryDetail, base: number): string {
  if (base === 0) return "nothing was sent";
  const last = d.calls.filter((c) => c.attempt <= base).at(-1);
  return `${last ? attemptWords(last) : "no attempt recorded"} · ${attemptsWord(base)}`;
}

/** A replayed delivery's replay step (spec §12.4's table). */
function replayStep(
  d: DeliveryDetail,
  replay: DeliveryReplay,
  offline: OfflineApps,
  rules: RuleSet | undefined,
): Step {
  const who = byWhom(replay.actor);
  const at = clock(replay.at);
  const revision = revisionOf(replay, rules);
  const current =
    replay.against === "current"
      ? ` · current rule${revision === undefined ? "" : `, revision ${String(revision)}`}`
      : "";
  const waiting = (sub: string): Step => ({
    key: `replay-${d.rule}`,
    title: "Replaying…",
    sub: `${sub}${current}`,
    subClass: "text-text-subtle",
    dot: "text-text-muted",
    hollow: true,
  });
  switch (replayRun(d, offline)) {
    case "waiting":
      return waiting(`sent by ${who} at ${at}`);
    case "queued":
      return waiting(`target offline · queued · started by ${who} at ${at}`);
    case "sending":
    case "retrying":
      return waiting(stepSub(d, offline, clock));
    case "delivered":
      return {
        key: `replay-${d.rule}`,
        title: `Replayed by ${who}`,
        sub: (
          <>
            <span aria-hidden="true">✓ </span>
            {stepSub(d, offline, clock)}
            {current}
          </>
        ),
        subClass: "text-text-subtle",
        dot: "text-accent-fg",
        hollow: false,
      };
    case "failed":
      return {
        key: `replay-${d.rule}`,
        title: "Replay failed",
        sub: `${stepSub(d, offline, clock)}${current}`,
        subClass: "text-status-danger",
        dot: "text-status-danger",
        hollow: false,
      };
  }
}

/** The timeline's steps (spec §5's table). */
function timeline(
  detail: EventDetail,
  offline: OfflineApps,
  onApp: (app: string) => void,
  onRule: (rule: string) => void,
  rules: RuleSet | undefined,
): Step[] {
  const at = withMillis(Date.parse(detail.receivedAt));
  const steps: Step[] = [
    {
      key: "received",
      title: `Received from ${detail.app}`,
      sub: detail.valid
        ? `${at} · schema ✓`
        : `${at} · schema ✗ v${detail.version}`,
      subClass: detail.valid ? "text-text-subtle" : "text-status-danger",
      dot: detail.valid ? "text-accent-fg" : "text-status-danger",
      hollow: false,
    },
  ];
  if (!detail.valid) {
    steps.push({
      key: "routed",
      title: "Not routed",
      sub: `The payload breaks ${detail.app}'s contract v${detail.version}`,
      subClass: "text-status-danger",
      dot: "text-status-danger",
      hollow: false,
      ...(detail.problems && { problems: detail.problems }),
    });
    return steps;
  }
  if (detail.deliveries.length === 0) {
    steps.push({
      key: "matched",
      title: matchedTitle(0),
      sub: `No active rule listens for ${detail.app}.${detail.event}`,
      subClass: "text-text-subtle",
      dot: "text-text-subtle",
      hollow: true,
    });
    return steps;
  }
  steps.push({
    key: "matched",
    title: matchedTitle(detail.deliveries.length),
    sub: detail.deliveries.map((d, i) => (
      <span key={d.rule}>
        {i > 0 && ", "}
        <FilterButton
          label={`Show only events for rule ${d.rule}`}
          onClick={() => {
            onRule(d.rule);
          }}
        >
          {d.rule}
        </FilterButton>
      </span>
    )),
    subClass: "text-text-subtle",
    dot: "text-accent-fg",
    hollow: false,
  });
  for (const d of detail.deliveries) {
    const phase = phaseOf(d, offline);
    const tone = deliveryPill(d, offline).tone;
    const title = (
      <>
        <FilterButton
          label={`Show only events that involve ${d.app}`}
          onClick={() => {
            onApp(d.app);
          }}
        >
          {d.app}
        </FilterButton>
        .{d.action}
      </>
    );
    if (d.replay !== null) {
      // The call step tells how the run before the replay ended, and the
      // replay step follows it (spec §12.4).
      steps.push(
        {
          key: `call-${d.rule}`,
          title,
          sub: beforeSub(d, d.replay.base),
          subClass: "text-status-danger",
          dot: "text-status-danger",
          hollow: false,
        },
        replayStep(d, d.replay, offline, rules),
      );
      continue;
    }
    steps.push({
      key: `call-${d.rule}`,
      title,
      sub: stepSub(d, offline),
      subClass: phase === "failed" ? "text-status-danger" : "text-text-subtle",
      dot: TONE_TEXT[tone],
      hollow:
        phase === "sending" ||
        phase === "queued" ||
        phase === "retrying" ||
        phase === "paused",
    });
  }
  return steps;
}

/** One call: the input it sent and every attempt (spec §5, item 4). */
function CallSection({
  delivery,
  rules,
  announce,
}: {
  delivery: DeliveryDetail;
  rules: RuleSet | undefined;
  announce: Announce;
}) {
  const replay = delivery.replay;
  const revision = replay === null ? undefined : revisionOf(replay, rules);
  // The first attempt of the latest replay gets a divider before it.
  const firstReplayed =
    replay === null
      ? undefined
      : delivery.calls.find((c) => c.attempt > replay.base)?.attempt;
  return (
    <section className="flex flex-col gap-12 border-t border-border-divider pt-16">
      <h3 className="m-0 flex flex-wrap items-baseline gap-8 text-13 font-semibold wrap-anywhere">
        <span className="font-mono">
          {delivery.app}.{delivery.action}
        </span>
        <span className="text-12 font-regular text-text-subtle">
          rule {delivery.rule}
        </span>
      </h3>
      {delivery.problems ? (
        <div>
          <p className="m-0 mb-8 text-12 text-text-subtle">Map problems</p>
          <Problems problems={delivery.problems} />
        </div>
      ) : delivery.input === undefined ? (
        <div>
          <p className="m-0 mb-8 text-12 text-text-subtle">Input</p>
          <p className="m-0 text-12 text-text-subtle">
            {unmappedInput(delivery)}
          </p>
        </div>
      ) : (
        <JsonBox
          value={delivery.input}
          label="Input sent"
          name={`Input sent, rule ${delivery.rule}, JSON`}
          copyLabel="Copy input"
          announce={announce}
          note={
            replay?.against === "current"
              ? `Mapped again by ${revision === undefined ? "the current rule" : `revision ${String(revision)}`} when replayed at ${clock(replay.at)}.`
              : undefined
          }
        />
      )}
      <div>
        <p className="m-0 mb-8 text-12 text-text-subtle">Attempts</p>
        {delivery.calls.length === 0 ? (
          <p className="m-0 text-12 text-text-subtle">
            {delivery.attempts > 0
              ? "Attempt details were deleted after 7 days."
              : "No attempt yet."}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {delivery.calls.map((c, i) => (
              <Fragment key={c.attempt}>
                {replay !== null && c.attempt === firstReplayed && (
                  <li className="py-4 font-mono text-11-5 text-text-subtle">
                    Replayed by {byWhom(replay.actor)} at {clock(replay.at)} ·{" "}
                    {replay.against === "current"
                      ? "with the current rule"
                      : "as it ran"}
                  </li>
                )}
                <Attempt
                  rule={delivery.rule}
                  call={c}
                  newest={i === delivery.calls.length - 1}
                  announce={announce}
                />
              </Fragment>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function Attempt({
  rule,
  call,
  newest,
  announce,
}: {
  rule: string;
  call: CallAttempt;
  newest: boolean;
  announce: Announce;
}) {
  const [toggled, setToggled] = useState<boolean | undefined>(undefined);
  const open = toggled ?? newest;
  const panelId = useId();
  const ok = call.outcome === "ok";
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setToggled(!open);
        }}
        className={`focus-ring flex min-h-24 w-full items-center gap-6 rounded-4 text-left font-mono text-12 wrap-anywhere ${ok ? "text-text-secondary" : "text-status-danger"}`}
      >
        <span aria-hidden="true" className="text-text-subtle">
          {open ? "▾" : "▸"}
        </span>
        {String(call.attempt)} · {withMillis(Date.parse(call.startedAt))} ·{" "}
        {ok ? "✓" : "✕"} {attemptLine(call)}
      </button>
      {open && (
        <div id={panelId} className="mt-8 flex flex-col gap-8">
          {hasNoBody(call.outcome) || call.response === undefined ? (
            <p className="m-0 text-12 text-text-subtle">No response body</p>
          ) : (
            <JsonBox
              value={call.response}
              label="Response"
              name={`Response, attempt ${String(call.attempt)}, rule ${rule}, JSON`}
              copyLabel="Copy response"
              announce={announce}
            />
          )}
          {call.problems && <Problems problems={call.problems} />}
          {call.detail !== undefined && (
            <p className="m-0 text-12 text-text-muted wrap-anywhere">
              {call.detail}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function Problems({
  problems,
}: {
  problems: readonly { at: string; message: string }[];
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-4 p-0 font-mono text-12 text-status-danger">
      {problems.map((p, i) => (
        <li key={i} className="wrap-anywhere">
          {p.at}: {p.message}
        </li>
      ))}
    </ul>
  );
}
