import type {
  ReplayPlan,
  ReplaySelection,
  ReplayStarted,
} from "@koopla/spec/types";
import { Fragment, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/errors.js";
import { replayPlan } from "../../api/queries.js";
import { progressParts, running } from "../../features/events/replay.js";
import { useReplay } from "../../features/events/useReplay.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { ReplayDialog } from "./ReplayDialog.js";

type State =
  | { kind: "idle" }
  | { kind: "checking" }
  /** The plan took no call. */
  | { kind: "nothing" }
  | { kind: "tooLarge" }
  | { kind: "error"; title: string; forbidden: boolean }
  | { kind: "dialog"; plan: ReplayPlan }
  | { kind: "progress"; started: ReplayStarted; planned: number };

/**
 * The batch bar (spec §12.6): with the Failed chip on, it replays the failed
 * calls the list shows, by the list's own filter. It plans first, confirms in
 * a dialog, then follows the replay's progress. The page keys it by the
 * filter, so a new filter starts it afresh.
 */
export function ReplayBar({
  select,
  onRefetch,
  onBusy,
  announce,
}: {
  select: ReplaySelection;
  /** Refetches the list, when the plan found nothing it shows. */
  onRefetch: () => void;
  /** Whether the bar has more to say than its prompt, so it stays shown. */
  onBusy: (busy: boolean) => void;
  announce: Announce;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const guard = useGuard();
  const busy = state.kind !== "idle";
  useEffect(() => {
    onBusy(busy);
  }, [busy, onBusy]);
  useEffect(
    () => () => {
      onBusy(false);
    },
    [onBusy],
  );
  const buttonRef = useRef<HTMLButtonElement>(null);
  const lineRef = useRef<HTMLParagraphElement>(null);
  const focusLine = useRef(false);
  useEffect(() => {
    if (focusLine.current && lineRef.current) {
      focusLine.current = false;
      lineRef.current.focus();
    }
  });

  const check = async () => {
    if (state.kind === "checking") return;
    setState({ kind: "checking" });
    try {
      const plan = await guard(() =>
        replayPlan({ select, against: "original" }),
      );
      if (plan.calls.length === 0) {
        setState({ kind: "nothing" });
        onRefetch();
      } else setState({ kind: "dialog", plan });
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.problem?.code === "replay_too_large"
      )
        setState({ kind: "tooLarge" });
      else {
        announceForbidden(error, announce);
        setState({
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
    }
  };

  const checking = state.kind === "checking";
  return (
    <div className="flex min-h-44 flex-wrap items-center justify-between gap-x-12 gap-y-6 border-b border-border-divider px-12 py-8">
      <div className="min-w-0 flex-1 text-12-5 text-text-muted">
        {state.kind === "progress" ? (
          <Progress
            started={state.started}
            planned={state.planned}
            lineRef={lineRef}
            announce={announce}
            onDismiss={() => {
              setState({ kind: "idle" });
              buttonRef.current?.focus();
            }}
          />
        ) : state.kind === "nothing" ? (
          <p className="m-0">Nothing to replay: no failed calls match now.</p>
        ) : state.kind === "tooLarge" ? (
          <p className="m-0">
            <span className="text-status-danger">
              More than 1,000 failed calls match. Narrow the list by app, rule
              or search, then replay.
            </span>{" "}
            For a time window, use{" "}
            <code className="font-mono text-12">koopla replay --since</code>.
          </p>
        ) : state.kind === "error" ? (
          <p className="m-0">
            {!state.forbidden && (
              <span className="text-text-primary">
                Couldn't check what to replay.{" "}
              </span>
            )}
            {state.title}
          </p>
        ) : (
          <p className="m-0">
            Fixed the cause? Replay the failed calls in this list.
          </p>
        )}
      </div>
      <button
        ref={buttonRef}
        type="button"
        aria-disabled={checking ? true : undefined}
        onClick={() => void check()}
        className="focus-ring flex h-compact items-center gap-6 rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
      >
        {checking ? (
          "Checking…"
        ) : (
          <>
            <span aria-hidden="true">↻</span>
            Replay failed calls…
          </>
        )}
      </button>
      {state.kind === "dialog" && (
        <ReplayDialog
          select={select}
          announce={announce}
          plan={state.plan}
          onClose={() => {
            setState({ kind: "idle" });
            buttonRef.current?.focus();
          }}
          onStarted={(started, planned) => {
            focusLine.current = true;
            setState({ kind: "progress", started, planned });
          }}
        />
      )}
    </div>
  );
}

/**
 * The progress line (§12.6), read from GET /api/v1/replays/{id} on each
 * activity message, at most every 2 s, until nothing is pending or sending.
 */
function Progress({
  started,
  planned,
  lineRef,
  announce,
  onDismiss,
}: {
  started: ReplayStarted;
  planned: number;
  lineRef: React.RefObject<HTMLParagraphElement | null>;
  announce: Announce;
  onDismiss: () => void;
}) {
  const replay = useReplay(started.replay.id, started.replay);
  const now = replay.data ?? started.replay;
  const parts = progressParts(now, planned, replay.isRefetchError);
  const settled = running(now) === 0;
  const said = useRef(false);
  const text = parts.map((p) => p.text).join(" · ");
  useEffect(() => {
    if (settled && !said.current) {
      said.current = true;
      announce(text);
    }
  }, [settled, text, announce]);
  return (
    <div className="flex flex-wrap items-center gap-x-10">
      <p ref={lineRef} tabIndex={-1} className="m-0 outline-none">
        {parts.map((p, i) => (
          <Fragment key={i}>
            {i > 0 && " · "}
            <span className={p.danger ? "text-status-danger" : undefined}>
              {p.text}
            </span>
          </Fragment>
        ))}
      </p>
      {settled && (
        <button
          type="button"
          onClick={onDismiss}
          className="focus-ring min-h-24 rounded-4 p-0 text-12-5 text-text-secondary underline decoration-dotted underline-offset-2 hover:decoration-solid"
        >
          Dismiss
        </button>
      )}
    </div>
  );
}
