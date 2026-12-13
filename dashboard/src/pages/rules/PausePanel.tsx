import type { CheckProblem, RulePause, RuleState } from "@koopla/spec/types";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../../api/errors.js";
import {
  manifestsQuery,
  pinRule,
  queryKeys,
  unpinRule,
} from "../../api/queries.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { useCan } from "../../features/roles/useYou.js";
import { count } from "../../ui/format.js";
import {
  ACCENT,
  atTime,
  dayOf,
  DANGER,
  fullTime,
  reason,
  SECONDARY,
} from "./parts.js";

/** Says something in the page's polite live region. */
type Announce = (text: string) => void;

const FINDINGS = 5;

/** The resume the header and the panel share (spec §10.2). */
export interface ResumeControl {
  run: () => void;
  pending: boolean;
  /** 422 rule_incompatible: the version it still breaks against. */
  incompatible: string | undefined;
  /** Another failure, as the sentence to show. */
  error: string | undefined;
}

/**
 * The pause panel (spec §10.1): one block per pause, contract pauses first,
 * then the held events. The pin picker opens from a contract pause.
 */
export function PausePanel({
  rule,
  state,
  apps,
  current,
  resume,
  now,
  announce,
  onOpenMapping,
  onPinned,
}: {
  rule: string;
  state: RuleState;
  /** The rule's on and call apps. */
  apps: readonly string[];
  /** Each app's current version. */
  current: ReadonlyMap<string, string>;
  resume: ResumeControl;
  now: number;
  announce: Announce;
  onOpenMapping: () => void;
  /**
   * A pin landed: focus goes to the header's Pause or Resume, which says
   * whether the pin resumed the rule (the panel may be gone).
   */
  onPinned: () => void;
}) {
  const mayEdit = useCan()("editor");
  const [picking, setPicking] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const contract = state.pauses.filter((p) => p.cause === "contract");
  const manual = state.pauses.find((p) => p.cause === "manual");
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (resume.incompatible !== undefined) message.current?.focus();
  }, [resume.incompatible]);
  const otherPin = state.pins[0];
  // Once, at the end of the panel's first block (spec §10.1).
  const held = (
    <p className="m-0 mt-10 text-12-5 text-text-muted">
      {state.held === 0 ? (
        "No events are waiting."
      ) : (
        <>
          <span className="text-text-primary">{count(state.held)}</span>{" "}
          <Link
            to="/events"
            search={{ rule, status: "paused" }}
            className="focus-ring rounded-4 text-text-muted underline underline-offset-3 hover:text-text-primary"
          >
            {state.held === 1 ? "event is waiting" : "events are waiting"}
          </Link>
          . Each is dropped 72 hours after it arrived. Resume sends them.
        </>
      )}
    </p>
  );
  return (
    <div className="mx-20 mt-16 flex flex-col gap-10">
      {contract.map((p, i) => (
        <div
          key={p.app}
          className="rounded-12 border border-status-danger/40 bg-bg-danger-subtle px-16 py-14"
        >
          <ContractPause pause={p} now={now} />
          {i === 0 && held}
          {resume.incompatible !== undefined && (
            <p
              ref={message}
              tabIndex={-1}
              className="m-0 mt-10 text-13 text-status-danger outline-none"
            >
              It still breaks against {p.app} v{resume.incompatible}. The rows
              marked in{" "}
              <button
                type="button"
                onClick={onOpenMapping}
                className="focus-ring rounded-4 underline underline-offset-3"
              >
                Mapping
              </button>{" "}
              need fixing, or pin it.
            </p>
          )}
          {resume.error !== undefined && (
            <p className="m-0 mt-10 text-12-5 text-status-danger">
              {resume.error}
            </p>
          )}
          {mayEdit && (
            <div className="mt-12 flex flex-wrap gap-8">
              {p.good !== undefined && (
                <button
                  ref={toggle}
                  type="button"
                  aria-expanded={picking}
                  onClick={() => {
                    setPicking((x) => !x);
                  }}
                  className={`${ACCENT} h-control rounded-9 px-12 text-13`}
                >
                  Pin to v{p.good}…
                </button>
              )}
              <button
                type="button"
                aria-disabled={resume.pending || undefined}
                onClick={() => {
                  if (!resume.pending) resume.run();
                }}
                className={`${SECONDARY} h-control px-12`}
              >
                {resume.pending ? "Resuming…" : "Resume rule"}
              </button>
            </div>
          )}
          {mayEdit && picking && p.app !== undefined && (
            <PinPicker
              rule={rule}
              apps={apps.filter((a, i) => apps.indexOf(a) === i)}
              broke={p.app}
              good={p.good}
              current={current}
              announce={announce}
              onCancel={() => {
                setPicking(false);
                toggle.current?.focus();
              }}
              onPinned={() => {
                setPicking(false);
                onPinned();
              }}
            />
          )}
        </div>
      ))}
      {manual && (
        <div className="rounded-12 border border-border-control bg-bg-raised px-16 py-14">
          <p className="m-0 text-13 text-text-primary">
            <b className="font-semibold">Paused by the operator</b>{" "}
            <span title={fullTime(Date.parse(manual.at))}>
              {atTime(Date.parse(manual.at), now)}
            </span>
            .
          </p>
          {contract.length === 0 && held}
          {contract.length === 0 && resume.error !== undefined && (
            <p className="m-0 mt-8 text-12-5 text-status-danger">
              {resume.error}
            </p>
          )}
        </div>
      )}
      {otherPin && (
        <p className="m-0 text-12-5 text-text-muted">
          Pinned to {otherPin.app} v{otherPin.version} since{" "}
          {atTime(Date.parse(otherPin.at), now).replace(/^(at|on) /, "")}.
        </p>
      )}
    </div>
  );
}

function ContractPause({ pause, now }: { pause: RulePause; now: number }) {
  const [all, setAll] = useState(false);
  const id = useId();
  const findings = pause.findings ?? [];
  const shown = all ? findings : findings.slice(0, FINDINGS);
  const at = Date.parse(pause.at);
  return (
    <>
      <p className="m-0 text-14 font-semibold text-text-primary">
        Paused automatically
      </p>
      <p className="m-0 mt-6 text-13 text-text-secondary">
        <b className="font-semibold">
          {pause.app} v{pause.broken}
        </b>{" "}
        breaks this rule, so the hub paused it{" "}
        <span title={fullTime(at)}>{atTime(at, now)}</span>.
        {pause.good !== undefined && (
          <>
            {" "}
            It last worked with <b className="font-semibold">v{pause.good}</b>.
          </>
        )}
      </p>
      {findings.length > 0 && (
        <>
          <p className="m-0 mt-10 text-12 text-text-subtle">What broke</p>
          <ul id={id} className="m-0 mt-4 flex list-none flex-col gap-3 p-0">
            {shown.map((f) => (
              <li key={`${f.at} ${f.path.join(".")}`} className="text-12-5">
                <span className="font-mono text-status-danger">
                  {f.path.length > 0 ? f.path.join(".") : f.at}
                </span>{" "}
                <span className="text-text-secondary">{f.reason}</span>
              </li>
            ))}
          </ul>
          {findings.length > FINDINGS && (
            <button
              type="button"
              aria-expanded={all}
              aria-controls={id}
              onClick={() => {
                setAll((x) => !x);
              }}
              className="focus-ring mt-4 rounded-4 text-12-5 text-text-muted underline underline-offset-3 hover:text-text-primary"
            >
              {all
                ? "Show fewer"
                : `and ${String(findings.length - FINDINGS)} more`}
            </button>
          )}
        </>
      )}
      <p className="m-0 mt-10 text-12-5 text-text-muted">
        It resumes on its own when {pause.app} restores what it uses, or when a
        fix in git is applied.
      </p>
    </>
  );
}

/** The pin picker (spec §10.3): a disclosure under the panel's buttons. */
function PinPicker({
  rule,
  apps,
  broke,
  good,
  current,
  announce,
  onCancel,
  onPinned,
}: {
  rule: string;
  apps: readonly string[];
  broke: string;
  good: string | undefined;
  current: ReadonlyMap<string, string>;
  announce: Announce;
  onCancel: () => void;
  onPinned: () => void;
}) {
  const [app, setApp] = useState(broke);
  // Each app's stored versions, in the hub's order (newest first), without
  // the current one (ADR-0026 §7).
  const lists = useQueries({ queries: apps.map((a) => manifestsQuery(a)) });
  const listOf = (a: string) =>
    lists[apps.indexOf(a)]?.data?.filter((m) => m.version !== current.get(a)) ??
    [];
  const versions = lists[apps.indexOf(app)] ?? lists[0];
  const list = listOf(app);
  // The app choice shows when both apps have an earlier version (§10.3).
  const pinnable = apps.filter((a) => listOf(a).length > 0);
  const [chosen, setChosen] = useState<string | undefined>(
    app === broke ? good : undefined,
  );
  const picked = chosen ?? list[0]?.version;
  const message = useRef<HTMLDivElement>(null);
  const guard = useGuard();
  const queryClient = useQueryClient();
  const pin = useMutation({
    mutationFn: (v: string) => guard(() => pinRule(rule, app, v)),
    onSuccess: (_, v) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.ruleStates });
      announce(`Pinned to ${app} v${v}`);
      onPinned();
    },
    onError: (e) => {
      announceForbidden(e, announce);
    },
  });
  useEffect(() => {
    if (pin.isError) message.current?.focus();
  }, [pin.isError]);
  const error = pin.error;
  const problems: readonly CheckProblem[] =
    error instanceof ApiError && error.code === "rule_incompatible"
      ? (error.problem?.problems ?? [])
      : [];
  const legend = useId();
  return (
    <div className="mt-12 border-t border-border-row pt-12">
      {pinnable.length > 1 ? (
        <div
          role="group"
          aria-label="App to pin"
          className="mb-10 inline-flex gap-2 rounded-10 border border-border-default bg-bg-surface p-3"
        >
          {pinnable.map((a) => (
            <button
              key={a}
              type="button"
              aria-pressed={a === app}
              onClick={() => {
                setApp(a);
                setChosen(a === broke ? good : undefined);
                pin.reset();
              }}
              className={`focus-ring rounded-7 px-12 py-6 text-12-5 ${a === app ? "bg-text-primary text-bg-canvas" : "text-text-muted hover:text-text-primary"}`}
            >
              Pin {a}
            </button>
          ))}
        </div>
      ) : (
        <p className="m-0 mb-8 text-13 text-text-primary">Pin {app} to</p>
      )}
      {versions === undefined || versions.isPending ? (
        <p className="m-0 text-12-5 text-text-muted">
          Loading {app}'s versions…
        </p>
      ) : versions.isError ? (
        <p className="m-0 text-12-5 text-status-danger">
          Couldn't load {app}'s versions. {reason(versions.error)}
        </p>
      ) : list.length === 0 ? (
        <p className="m-0 text-12-5 text-text-muted">
          {app} has no earlier version on this hub to pin to.
        </p>
      ) : (
        <fieldset className="m-0 border-none p-0">
          <legend id={legend} className="mb-6 p-0 text-12 text-text-subtle">
            Version
          </legend>
          <div className="flex max-h-pin-versions flex-col gap-2 overflow-y-auto">
            {list.map((m) => (
              <label
                key={m.version}
                className="flex cursor-pointer items-center gap-8 rounded-6 px-4 py-4 text-13 text-text-secondary hover:bg-bg-hover"
              >
                <input
                  type="radio"
                  name={`${rule}-${app}-pin`}
                  value={m.version}
                  checked={m.version === picked}
                  onChange={() => {
                    setChosen(m.version);
                    pin.reset();
                  }}
                  className="accent-accent-fg"
                />
                <span className="font-mono">v{m.version}</span>
                <span className="text-text-subtle">
                  · published {dayOf(Date.parse(m.publishedAt))}
                  {app === broke &&
                    m.version === good &&
                    " · last worked with this rule"}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {picked !== undefined && list.length > 0 && (
        <p className="m-0 mt-8 text-12-5 text-text-muted">
          The rule runs against v{picked} while {app} stays on v
          {current.get(app) ?? "?"}. Unpin it once the rule works with the
          current version.
        </p>
      )}
      <div ref={message} tabIndex={-1} className="outline-none">
        {error instanceof ApiError && error.code === "pin_current" && (
          <p className="m-0 mt-8 text-12-5 text-status-danger">
            v{picked} is {app}'s current version, so there's nothing to pin.
          </p>
        )}
        {error instanceof ApiError && error.code === "pin_app_unused" && (
          <p className="m-0 mt-8 text-12-5 text-status-danger">
            This rule doesn't use {app}.
          </p>
        )}
        {problems.length > 0 && (
          <div className="mt-8 text-12-5 text-status-danger">
            It doesn't work with v{picked} either:
            {problems.map((p) => (
              <span
                key={`${p.code} ${p.at}`}
                className="block font-mono text-12"
              >
                {p.at}: {p.message}
              </span>
            ))}
          </div>
        )}
        {error !== null &&
          !(
            error instanceof ApiError &&
            ["pin_current", "pin_app_unused", "rule_incompatible"].includes(
              error.code,
            )
          ) && (
            <p className="m-0 mt-8 text-12-5 text-status-danger">
              {error instanceof Forbidden
                ? error.message
                : `Couldn't pin the rule. ${reason(error)}`}
            </p>
          )}
      </div>
      <div className="mt-10 flex gap-8">
        {picked !== undefined && list.length > 0 && (
          <button
            type="button"
            aria-disabled={pin.isPending || undefined}
            onClick={() => {
              if (!pin.isPending) pin.mutate(picked);
            }}
            className={`${ACCENT} h-control rounded-9 px-12 text-13`}
          >
            Pin to v{picked}
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className={`${SECONDARY} h-control px-12`}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/** A running pinned rule (spec §10.4), with Unpin behind a confirmation. */
export function PinnedPanel({
  rule,
  state,
  current,
  now,
  announce,
}: {
  rule: string;
  state: RuleState;
  current: ReadonlyMap<string, string>;
  now: number;
  announce: Announce;
}) {
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming !== undefined) cancel.current?.focus();
  }, [confirming]);
  const mayEdit = useCan()("editor");
  const guard = useGuard();
  const queryClient = useQueryClient();
  const unpin = useMutation({
    mutationFn: (app: string) => guard(() => unpinRule(rule, app)),
    onSuccess: (_, app) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.ruleStates });
      setConfirming(undefined);
      announce(`Unpinned from ${app}`);
    },
    onError: (e) => {
      announceForbidden(e, announce);
    },
  });
  return (
    <div className="mx-20 mt-16 flex flex-col gap-10 rounded-12 border border-border-control bg-bg-raised px-16 py-14">
      {state.pins.map((pin) => (
        <div key={pin.app}>
          <div className="flex flex-wrap items-center justify-between gap-10">
            <p className="m-0 text-13 text-text-primary">
              <b className="font-semibold">
                Pinned to {pin.app} v{pin.version}
              </b>{" "}
              since{" "}
              <span title={fullTime(Date.parse(pin.at))}>
                {atTime(Date.parse(pin.at), now).replace(/^(at|on) /, "")}
              </span>
              . {pin.app} is on v{current.get(pin.app) ?? "?"}.
            </p>
            {mayEdit && confirming !== pin.app && (
              <button
                type="button"
                onClick={() => {
                  setConfirming(pin.app);
                }}
                className={`${SECONDARY} h-control px-12`}
              >
                Unpin
              </button>
            )}
          </div>
          {mayEdit && confirming === pin.app && (
            // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape cancels, as Settings' ConfirmRow does
            <div
              onKeyDown={(e) => {
                if (e.key === "Escape") setConfirming(undefined);
              }}
              className="mt-10 flex flex-wrap items-center justify-between gap-10 rounded-10 bg-bg-danger-subtle px-12 py-10"
            >
              <p className="m-0 text-13 text-text-primary">
                Unpin? If {pin.app} v{current.get(pin.app) ?? "?"} still breaks
                this rule, it pauses again.
              </p>
              <div className="flex gap-8">
                <button
                  ref={cancel}
                  type="button"
                  onClick={() => {
                    setConfirming(undefined);
                  }}
                  className="focus-ring h-compact rounded-7 border border-border-tag px-12 text-12 text-text-primary hover:bg-bg-hover"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  aria-disabled={unpin.isPending || undefined}
                  onClick={() => {
                    if (!unpin.isPending) unpin.mutate(pin.app);
                  }}
                  className={DANGER}
                >
                  Unpin
                </button>
              </div>
              {unpin.isError && (
                <p className="m-0 w-full text-12-5 text-status-danger">
                  {unpin.error instanceof Forbidden
                    ? unpin.error.message
                    : `Couldn't unpin the rule. ${reason(unpin.error)}`}
                </p>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
