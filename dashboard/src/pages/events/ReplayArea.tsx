import type {
  DeliveryDetail,
  EventDetail,
  ReplayAgainst,
  ReplayItem,
  ReplayRequest,
  ReplaySkip,
  ReplayStarted,
} from "@koopla/spec/types";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../../api/errors.js";
import { queryKeys, replayPlan, startReplay } from "../../api/queries.js";
import {
  againstWords,
  byWhom,
  calls,
  changedLine,
  detailOffer,
  mapNote,
  showsReplay,
  skipNote,
  startedCalls,
  type RuleChange,
  type SkipNote,
} from "../../features/events/replay.js";
import { failureWhy } from "../../features/events/wording.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { hoursMinutesSeconds } from "../../ui/time.js";
import { WordsOf } from "./Words.js";

/** What the area says under its button, after an answer (spec §12.4). */
type Message =
  | { kind: "rulesChanged" }
  | { kind: "error"; title: string; forbidden: boolean }
  | { kind: "nothing" };

/** The button that is waiting for its answer: the main one, or a skip's. */
const MAIN = "main";

/**
 * The detail's replay area (spec §12.3 to §12.5), between the timeline and
 * the payload: "Run with" when a rule changed, the Replay button, the
 * started line, skip notes and errors. Its state lasts while its event stays
 * selected: the detail keys it by the event's id.
 */
export function ReplayArea({
  detail,
  change,
  activeRevision,
  announce,
}: {
  detail: EventDetail;
  /** How each rule stands since the event arrived. */
  change: (rule: string) => RuleChange;
  /** The active revision, once the rules are read. */
  activeRevision: number | undefined;
  announce: Announce;
}) {
  const queryClient = useQueryClient();
  const guard = useGuard();
  const ids = { description: useId(), name: useId() };
  const [chosen, setChosen] = useState<ReplayAgainst>("original");
  const [sending, setSending] = useState<string | undefined>(undefined);
  const [started, setStarted] = useState<ReplayStarted | undefined>(undefined);
  const [notes, setNotes] = useState<SkipNote[]>([]);
  const [message, setMessage] = useState<Message | undefined>(undefined);
  const startedRef = useRef<HTMLParagraphElement>(null);
  const focusStarted = useRef(false);

  // Calls this area replayed whose rows haven't caught up yet: they still
  // read failed from before, so they don't bring the button back.
  const moved = started ? startedCalls(started.calls) : new Set<string>();
  const stale = (d: DeliveryDetail) =>
    started !== undefined &&
    moved.has(d.call) &&
    !showsReplay(d, started.replay.id);
  const deliveries = detail.deliveries.filter((d) => !stale(d));
  const offer = detailOffer(deliveries, change);

  useEffect(() => {
    if (focusStarted.current && startedRef.current) {
      focusStarted.current = false;
      startedRef.current.focus();
    }
  });

  // Each call this area replayed is announced once, when it settles.
  const announced = useRef(new Set<string>());
  useEffect(() => {
    if (!started) return;
    for (const d of detail.deliveries) {
      if (!moved.has(d.call) || announced.current.has(d.call)) continue;
      if (!showsReplay(d, started.replay.id)) continue;
      const action = `${d.app}.${d.action}`;
      if (d.state === "delivered") {
        announced.current.add(d.call);
        announce(`${action} delivered on replay`);
      } else if (d.state === "failed") {
        announced.current.add(d.call);
        announce(`${action} failed again: ${failureWhy(d)}`);
      }
    }
  });

  const event = `${detail.app}.${detail.event}`;
  const notesOf = (items: readonly ReplayItem[]) =>
    items.flatMap((i) => {
      if (i.skip === null) return [];
      const d = detail.deliveries.find((x) => x.call === i.call);
      return [
        skipNote(
          { ...i, skip: i.skip } satisfies ReplayItem & { skip: ReplaySkip },
          event,
          d?.reason,
          change(i.rule) !== "inactive",
        ),
      ];
    });

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ["events", "detail", detail.id],
    });

  const send = async (key: string, request: ReplayRequest) => {
    if (sending !== undefined) return;
    setSending(key);
    setMessage(undefined);
    try {
      const answer = await guard(() => startReplay(request));
      setStarted(answer);
      setNotes(notesOf(answer.calls));
      focusStarted.current = true;
      const actions = [
        ...new Set(
          answer.calls
            .filter((i) => i.skip === null)
            .map((i) => `${i.app}.${i.action}`),
        ),
      ];
      announce(`Replaying ${actions.join(" and ")}`);
      void refresh();
    } catch (error) {
      const code = error instanceof ApiError ? error.problem?.code : undefined;
      if (code === "nothing_to_replay") {
        // The page plans the same request to say why (§12.4): skips say
        // it themselves; without any, the calls moved on elsewhere.
        try {
          const skipped = notesOf(
            (await guard(() => replayPlan(request))).calls,
          );
          setNotes(skipped);
          setMessage(skipped.length === 0 ? { kind: "nothing" } : undefined);
        } catch {
          setMessage({ kind: "nothing" });
        }
        void refresh();
      } else if (code === "rules_changed") {
        setMessage({ kind: "rulesChanged" });
        void queryClient.invalidateQueries({ queryKey: queryKeys.rules });
      } else {
        announceForbidden(error, announce);
        setMessage({
          kind: "error",
          forbidden: error instanceof Forbidden,
          title:
            error instanceof ApiError
              ? (error.problem?.title ?? error.message)
              : error instanceof Error
                ? error.message
                : "",
        });
      }
    } finally {
      setSending(undefined);
    }
  };

  const showChoice = offer?.kind === "button" && offer.choice;
  const against =
    offer?.kind === "button" ? (offer.choice ? chosen : offer.against) : chosen;

  return (
    <div className="flex flex-col gap-10">
      {started && (
        <p
          ref={startedRef}
          tabIndex={-1}
          className="m-0 text-12-5 text-text-muted outline-none"
        >
          Replay started by {byWhom(started.replay.actor)} at{" "}
          {hoursMinutesSeconds(Date.parse(started.replay.at))} ·{" "}
          {calls(started.replay.count)}
        </p>
      )}
      {notes.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-8 p-0">
          {notes.map((n) => (
            <li key={n.call} className="flex flex-col items-start gap-4">
              <p className="m-0 text-12-5 wrap-anywhere text-text-secondary">
                <WordsOf words={n.words} mono />
              </p>
              {n.problems && (
                <ul className="m-0 flex list-none flex-col gap-4 p-0 font-mono text-12 text-status-danger">
                  {n.problems.map((p, i) => (
                    <li key={i} className="wrap-anywhere">
                      {p.at}: {p.message}
                    </li>
                  ))}
                </ul>
              )}
              {n.fix && (
                <TextButton
                  busy={sending === n.call}
                  onClick={() => {
                    const fix = n.fix;
                    if (fix)
                      void send(n.call, {
                        select: { ids: [n.call] },
                        against: fix.against,
                      });
                  }}
                >
                  {sending === n.call ? "Replaying…" : n.fix.label}
                </TextButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {message?.kind === "nothing" && (
        <p className="m-0 text-12-5 text-text-muted">
          Nothing to replay: its calls were replayed from somewhere else.
        </p>
      )}
      {offer?.kind === "note" && (
        <p className="m-0 text-12-5 wrap-anywhere text-text-muted">
          <WordsOf words={mapNote(offer.rule, offer.why)} />
        </p>
      )}
      {offer?.kind === "waiting" && <WaitingBar />}
      {offer?.kind === "button" && (
        <>
          {showChoice && (
            <div className="flex flex-col gap-8">
              <p className="m-0 text-12-5 wrap-anywhere text-text-secondary">
                <WordsOf words={changedLine(offer.changed)} />
              </p>
              <fieldset
                aria-describedby={ids.description}
                className="m-0 min-w-0 border-0 p-0"
              >
                <legend className="mb-6 p-0 text-12 text-text-muted">
                  Run with
                </legend>
                <div className="flex w-fit gap-2 rounded-10 border border-border-default bg-bg-surface p-3">
                  {(
                    [
                      ["original", "As it ran"],
                      ["current", "Current rule"],
                    ] as const
                  ).map(([value, label]) => (
                    <Segment
                      key={value}
                      name={ids.name}
                      value={value}
                      label={label}
                      checked={chosen === value}
                      onChange={() => {
                        setChosen(value);
                      }}
                    />
                  ))}
                </div>
                <p
                  id={ids.description}
                  className="m-0 mt-6 text-12 text-text-subtle"
                >
                  {againstWords(chosen, detail.ruleSet, activeRevision)}
                </p>
              </fieldset>
            </div>
          )}
          <button
            type="button"
            aria-disabled={sending === MAIN ? true : undefined}
            onClick={() => {
              void send(MAIN, { select: { ids: [detail.id] }, against });
            }}
            className="focus-ring h-36 w-full rounded-9 bg-status-danger-fill text-13 font-semibold text-text-on-accent btn-lift"
          >
            {sending === MAIN ? (
              "Replaying…"
            ) : (
              <>
                <span aria-hidden="true">↻ </span>
                {offer.label}
              </>
            )}
          </button>
        </>
      )}
      {message?.kind === "rulesChanged" && (
        <p className="m-0 text-12-5 text-status-danger">
          The rules changed while this started, so nothing was replayed. Check
          the choice and replay again.
        </p>
      )}
      {message?.kind === "error" && (
        <div className="flex flex-col gap-2">
          {!message.forbidden && (
            <p className="m-0 text-12-5 font-semibold">
              Couldn't start the replay.
            </p>
          )}
          <p className="m-0 text-12-5 text-text-muted">{message.title}</p>
        </div>
      )}
    </div>
  );
}

/** One option of "Run with": a native radio drawn as a range button. */
function Segment({
  name,
  value,
  label,
  checked,
  onChange,
}: {
  name: string;
  value: ReplayAgainst;
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label
      className={`flex min-h-24 cursor-pointer items-center rounded-7 px-12 py-6 text-12-5 transition-colors duration-200 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent-fg ${checked ? "bg-text-primary text-bg-canvas" : "text-text-muted hover:text-text-primary"}`}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className="sr-only"
      />
      {label}
    </label>
  );
}

/** A text button, at least 24px tall (spec §12.9). */
function TextButton({
  busy,
  onClick,
  children,
}: {
  busy: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-disabled={busy ? true : undefined}
      onClick={() => {
        if (!busy) onClick();
      }}
      className="focus-ring min-h-24 rounded-4 p-0 text-12-5 text-text-secondary underline decoration-dotted underline-offset-2 hover:decoration-solid"
    >
      {children}
    </button>
  );
}

/** The button's place while the rules load, after 300 ms (§12.3). */
function WaitingBar() {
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
    <div aria-busy="true" role="status" aria-label="Checking the rules">
      {shown && (
        <span
          aria-hidden="true"
          className="block h-36 rounded-9 bg-bg-control"
        />
      )}
    </div>
  );
}
