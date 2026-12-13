import type {
  ReplayAgainst,
  ReplayPlan,
  ReplaySelection,
  ReplayStarted,
} from "@koopla/spec/types";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "../../api/errors.js";
import {
  queryKeys,
  replayPlan,
  ruleRevisionQuery,
  rulesQuery,
  startReplay,
} from "../../api/queries.js";
import {
  byAction,
  calls,
  planCounts,
  ruleChange,
  skipGroups,
  takesWords,
} from "../../features/events/replay.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { DIALOG_CLOSE_MS, prefersReducedMotion } from "../../ui/motion.js";
import { WordsOf } from "./Words.js";

/** What shows above the buttons after the confirm's answer (spec §12.6). */
type Message =
  | { kind: "nothing" }
  | { kind: "tooLarge" }
  | { kind: "rulesChanged" }
  | { kind: "error"; title: string; forbidden: boolean };

const errorTitle = (error: unknown) =>
  error instanceof ApiError
    ? (error.problem?.title ?? error.message)
    : error instanceof Error
      ? error.message
      : "";

/**
 * The batch replay's confirmation (spec §12.6): the command palette's
 * dialog, with what the replay takes, "Run with" when a rule changed, the
 * calls by action, the skips, and Cancel focused first, as the CLI's (y/N)
 * defaults to No.
 */
export function ReplayDialog({
  select,
  plan: first,
  onClose,
  onStarted,
  announce,
}: {
  select: ReplaySelection;
  /** The plan with the rules as they ran, which opened the dialog. */
  plan: ReplayPlan;
  onClose: () => void;
  onStarted: (started: ReplayStarted, planned: number) => void;
  announce: Announce;
}) {
  const queryClient = useQueryClient();
  const guard = useGuard();
  const ids = { heading: useId(), description: useId(), name: useId() };
  const [against, setAgainst] = useState<ReplayAgainst>("original");
  const [plans, setPlans] = useState<
    Partial<Record<ReplayAgainst, ReplayPlan>>
  >({ original: first });
  const [planning, setPlanning] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<Message | undefined>(undefined);
  const [closing, setClosing] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    cancelRef.current?.focus();
    return () => {
      clearTimeout(closeTimer.current);
    };
  }, []);

  // "Run with" shows when any planned call's rule changed since the
  // revision it ran with (§12.3), compared per ruleSet.from.
  const active = useQuery(rulesQuery);
  const froms = [...new Set(first.calls.map((c) => c.ruleSet.from))].sort();
  const revisions = useQueries({
    queries: froms.map((n) => ruleRevisionQuery(n)),
  });
  const failed = active.isError || revisions.some((r) => r.isError);
  const changed = first.calls.some((c) => {
    const i = froms.indexOf(c.ruleSet.from);
    return (
      ruleChange(c.rule, revisions[i]?.data, active.data, failed) === "changed"
    );
  });

  const plan = plans[against];
  const counts = plan ? planCounts(plan.calls) : undefined;

  const close = () => {
    if (prefersReducedMotion()) {
      onClose();
      return;
    }
    setClosing(true);
    closeTimer.current = setTimeout(onClose, DIALOG_CLOSE_MS);
  };

  const planWith = async (choice: ReplayAgainst) => {
    setPlanning(true);
    try {
      const next = await guard(() => replayPlan({ select, against: choice }));
      setPlans((p) => ({ ...p, [choice]: next }));
    } catch (error) {
      announceForbidden(error, announce);
      setMessage({
        kind: "error",
        title: errorTitle(error),
        forbidden: error instanceof Forbidden,
      });
    } finally {
      setPlanning(false);
    }
  };

  const choose = (choice: ReplayAgainst) => {
    setAgainst(choice);
    setMessage(undefined);
    if (plans[choice] === undefined) void planWith(choice);
  };

  const confirm = async () => {
    if (sending || planning || !counts || counts.replayed === 0) return;
    setSending(true);
    setMessage(undefined);
    try {
      const started = await guard(() => startReplay({ select, against }));
      onStarted(started, counts.replayed);
    } catch (error) {
      const code = error instanceof ApiError ? error.problem?.code : undefined;
      if (code === "nothing_to_replay") setMessage({ kind: "nothing" });
      else if (code === "replay_too_large") setMessage({ kind: "tooLarge" });
      else if (code === "rules_changed") {
        setMessage({ kind: "rulesChanged" });
        setPlans({});
        void queryClient.invalidateQueries({ queryKey: queryKeys.rules });
        await planWith(against);
      } else {
        announceForbidden(error, announce);
        setMessage({
          kind: "error",
          title: errorTitle(error),
          forbidden: error instanceof Forbidden,
        });
      }
    } finally {
      setSending(false);
    }
  };

  // Focus stays in the dialog: Tab cycles through Run with's checked
  // option and the buttons, as the command palette's does (§12.8).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== "Tab") return;
    e.preventDefault();
    const focusable = [
      ...e.currentTarget.querySelectorAll<HTMLElement>(
        'input[type="radio"]:checked, button',
      ),
    ];
    const at = focusable.indexOf(document.activeElement as HTMLElement);
    const next =
      (at + (e.shiftKey ? focusable.length - 1 : 1)) % focusable.length;
    focusable[next]?.focus();
  };

  const nothing = message?.kind === "nothing";
  const actions = plan ? byAction(plan.calls) : [];
  const skips = plan ? skipGroups(plan.calls) : [];
  const title =
    counts === undefined || counts.replayed === 0
      ? "Nothing to replay"
      : `Replay ${String(counts.replayed)} failed ${counts.replayed === 1 ? "call" : "calls"}?`;
  const disabled = !counts || counts.replayed === 0 || planning || sending;

  return createPortal(
    // A click on the backdrop closes, as Escape does from the keyboard.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the backdrop is not a control; Escape is its keyboard equivalent
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-backdrop px-16 pt-palette-top ${closing ? "animate-palette-out" : ""}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the modal dialog traps Tab and closes on Escape, as the APG dialog pattern does */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={ids.heading}
        onKeyDown={onKeyDown}
        className="flex h-fit max-h-replay-dialog w-palette max-w-full animate-palette-in flex-col overflow-hidden rounded-16 border border-border-default bg-bg-surface shadow-popover motion-reduce:animate-none"
      >
        <div className="flex flex-col gap-14 overflow-y-auto p-20">
          <h2 id={ids.heading} className="m-0 text-17 font-semibold">
            {title}
          </h2>
          <p className="m-0 text-13 wrap-anywhere text-text-muted">
            <WordsOf words={takesWords(select)} />
          </p>
          {changed && (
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
                    ["original", "As they ran"],
                    ["current", "Current rules"],
                  ] as const
                ).map(([value, label]) => (
                  <label
                    key={value}
                    className={`flex min-h-24 cursor-pointer items-center rounded-7 px-12 py-6 text-12-5 transition-colors duration-200 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent-fg ${against === value ? "bg-text-primary text-bg-canvas" : "text-text-muted hover:text-text-primary"}`}
                  >
                    <input
                      type="radio"
                      name={ids.name}
                      value={value}
                      checked={against === value}
                      onChange={() => {
                        choose(value);
                      }}
                      className="sr-only"
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p
                id={ids.description}
                className="m-0 mt-6 text-12 text-text-subtle"
              >
                {against === "original" ? "As they ran" : "Current rules"}
                {counts &&
                  !planning &&
                  ` · ${calls(counts.replayed)}${counts.skipped > 0 ? `, ${String(counts.skipped)} skipped` : ""}`}
              </p>
            </fieldset>
          )}
          {planning || !plan ? (
            <div aria-busy="true" role="status" aria-label="Checking the calls">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className="mb-8 block h-12 rounded-4 bg-bg-control"
                />
              ))}
            </div>
          ) : (
            actions.length > 0 && (
              <ul className="m-0 flex list-none flex-col gap-8 p-0">
                {actions.map((a) => (
                  <li
                    key={a.action}
                    className="flex flex-wrap items-baseline gap-x-10 gap-y-2"
                  >
                    <span className="min-w-0 font-mono text-12-5 wrap-anywhere text-text-primary">
                      <bdi>{a.action}</bdi>
                    </span>
                    <span className="text-12-5 text-text-secondary tabular-nums">
                      {calls(a.count)}
                    </span>
                    <span className="min-w-0 text-12 wrap-anywhere text-text-subtle">
                      <bdi>{a.rules.join(", ")}</bdi>
                    </span>
                  </li>
                ))}
              </ul>
            )
          )}
          {!planning && skips.length > 0 && (
            <div className="flex flex-col gap-6">
              <h3 className="m-0 text-13 font-semibold">
                Won't be replayed ({String(counts?.skipped ?? 0)})
              </h3>
              <ul className="m-0 flex list-none flex-col gap-6 p-0">
                {skips.map((s) => (
                  <li key={s.key} className="flex flex-col gap-2">
                    <p className="m-0 text-12-5 wrap-anywhere text-text-secondary">
                      <WordsOf words={s.words} />
                    </p>
                    {s.problem !== undefined && (
                      <p className="m-0 font-mono text-12 wrap-anywhere text-status-danger">
                        {s.problem}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="m-0 text-12-5 text-text-subtle">
            Each call keeps its id, so an app that already ran it returns its
            first result instead of running it again.
          </p>
        </div>
        <div className="flex flex-col gap-10 px-20 pb-20">
          {message && <MessageLine message={message} />}
          <div className="flex justify-end gap-8">
            <button
              ref={cancelRef}
              type="button"
              onClick={close}
              className="focus-ring h-36 rounded-8 border border-border-control px-14 text-13 text-text-secondary hover:border-border-hover hover:text-text-primary"
            >
              {nothing ? "Close" : "Cancel"}
            </button>
            {!nothing && (
              <button
                type="button"
                aria-disabled={disabled ? true : undefined}
                onClick={() => void confirm()}
                className="focus-ring h-36 rounded-9 bg-status-danger-fill px-14 text-13 font-semibold text-text-on-accent btn-lift aria-disabled:opacity-55"
              >
                {sending
                  ? "Replaying…"
                  : counts === undefined || counts.replayed === 0
                    ? "Nothing to replay"
                    : `Replay ${calls(counts.replayed)}`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function MessageLine({ message }: { message: Message }) {
  switch (message.kind) {
    case "nothing":
      return (
        <p className="m-0 text-12-5 text-text-muted">
          Nothing to replay any more: these calls stopped failing.
        </p>
      );
    case "tooLarge":
      return (
        <p className="m-0 text-12-5 text-status-danger">
          More than 1,000 match now. Close this and narrow the list first.
        </p>
      );
    case "rulesChanged":
      return (
        <p className="m-0 text-12-5 text-text-muted">
          The rules changed. Here is the plan again.
        </p>
      );
    case "error":
      return message.forbidden ? (
        <p className="m-0 text-12-5 text-status-danger">{message.title}</p>
      ) : (
        <p className="m-0 text-12-5 text-status-danger">
          Couldn't start the replay.{" "}
          <span className="text-text-muted">{message.title}</span>
        </p>
      );
  }
}
