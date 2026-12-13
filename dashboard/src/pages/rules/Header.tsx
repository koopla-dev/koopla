import type { RuleRevision, RuleState } from "@koopla/spec/types";
import type { Ref } from "react";
import type { Announce } from "../../features/pairing/announce.js";
import type { RuleStatus } from "../../features/rules/status.js";
import {
  pillText,
  STATUS_LOOK,
  type RuleMark,
  type RuleRuns,
} from "../../features/rules/wording.js";
import { ago } from "../../ui/format.js";
import { CopyIcon, fullTime, Mark, SECONDARY } from "./parts.js";

/** Pause or Resume in the header (spec §10.2). */
export interface PauseControl {
  paused: boolean;
  run: () => void;
  pending: boolean;
}

/** The text button the board's "Open in git →" was (spec §4.1). */
const TEXT =
  "focus-ring flex h-34 items-center rounded-9 px-12 text-13 text-text-muted transition-colors duration-200 hover:text-text-primary";

/**
 * The detail's header (Rules.dc.html, spec §4.1): the h2, the pill, the
 * marks, the sub line, and Pause or Resume and Edit.
 */
export function Header({
  headingId,
  title,
  status,
  runs,
  state,
  marks,
  source,
  isNew,
  latest,
  editing,
  hasDraft,
  mayEdit,
  pause,
  gone,
  editRef,
  pauseRef,
  onEdit,
  now,
  announce,
}: {
  headingId: string;
  title: string;
  status: RuleStatus | undefined;
  runs: RuleRuns;
  state: RuleState | undefined;
  marks: readonly RuleMark[];
  source: string;
  /** Not in git yet: a new rule, unsaved or a draft. */
  isNew: boolean;
  /** The rule's newest revision, once loaded. */
  latest: RuleRevision | undefined;
  editing: boolean;
  hasDraft: boolean;
  /** An editor or owner: Pause, Resume and Edit are not rendered otherwise. */
  mayEdit: boolean;
  /** Undefined for a rule the hub doesn't run. */
  pause: PauseControl | undefined;
  /** 404 rule_not_found from Pause or Resume. */
  gone: boolean;
  editRef: Ref<HTMLButtonElement>;
  /** Pause or Resume, which takes focus after a pin (spec §10.3). */
  pauseRef: Ref<HTMLButtonElement>;
  onEdit: () => void;
  now: number;
  announce: Announce;
}) {
  const pins = state?.pins ?? [];
  return (
    <div className="flex flex-wrap items-start justify-between gap-16 border-b border-border-row px-20 py-18">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-10">
          <h2
            id={headingId}
            className="m-0 font-mono text-18 font-medium wrap-anywhere text-text-primary"
          >
            {title}
          </h2>
          {status !== undefined && (
            <span
              className={`flex items-center gap-6 rounded-pill border px-10 py-3 text-12 ${STATUS_LOOK[status].pill}`}
            >
              <span
                aria-hidden="true"
                className="size-7 rounded-circle bg-current"
              />
              {pillText(status, runs, state, now)}
            </span>
          )}
          {marks.map((m) =>
            m === "pinned" ? (
              pins.map((p) => (
                <Mark
                  key={`pin ${p.app}`}
                  mark="pinned"
                  text={`pinned to ${p.app} v${p.version}`}
                />
              ))
            ) : (
              <Mark key={m} mark={m} />
            ),
          )}
        </div>
        <p className="m-0 mt-6 flex flex-wrap items-center gap-x-4 text-12-5 text-text-subtle">
          {isNew ? (
            <>
              Not in git yet · will be{" "}
              <span className="font-mono text-text-muted">{source}</span>
            </>
          ) : (
            <>
              Defined in{" "}
              <span className="font-mono wrap-anywhere text-text-muted">
                {source}
              </span>
              <CopyIcon
                text={source}
                label="Copy file path"
                announce={announce}
              />
              {latest !== undefined && (
                <span>
                  ·{" "}
                  <span title={fullTime(Date.parse(latest.appliedAt))}>
                    deployed {ago(now - Date.parse(latest.appliedAt))}
                  </span>
                  {latest.commit !== "" && ` from ${latest.commit}`}
                </span>
              )}
            </>
          )}
        </p>
        {gone && (
          <p className="m-0 mt-6 text-12-5 text-status-danger">
            This rule is no longer on the hub.
          </p>
        )}
      </div>
      <div className="flex gap-8">
        {mayEdit && pause !== undefined && (
          <button
            ref={pauseRef}
            type="button"
            aria-disabled={pause.pending || undefined}
            onClick={() => {
              if (!pause.pending) pause.run();
            }}
            className={`${SECONDARY} h-34 px-14`}
          >
            {pause.pending ? (
              pause.paused ? (
                "Resuming…"
              ) : (
                "Pausing…"
              )
            ) : (
              <>
                <span aria-hidden="true">{pause.paused ? "▶" : "❚❚"}</span>
                {pause.paused ? "Resume rule" : "Pause rule"}
              </>
            )}
          </button>
        )}
        {mayEdit && !editing && (
          <button ref={editRef} type="button" onClick={onEdit} className={TEXT}>
            <span aria-hidden="true" className="mr-6">
              ✎
            </span>
            {hasDraft ? "Edit draft" : "Edit rule"}
          </button>
        )}
      </div>
    </div>
  );
}
