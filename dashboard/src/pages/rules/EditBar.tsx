import type { RuleRevision } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { Forbidden } from "../../features/roles/guard.js";
import { ago } from "../../ui/format.js";
import type { SaveAnswer } from "./edit.js";
import { ACCENT, reason, SECONDARY } from "./parts.js";
import { problemCount } from "./problems.js";

const BUTTON = `${SECONDARY} h-control px-12`;
const LINK =
  "focus-ring rounded-4 underline underline-offset-3 hover:text-text-primary";

/**
 * The edit bar (spec §6.3, §6.4): what the edit is, or what Save answered,
 * then Cancel and Save draft. It stays put at the bottom of the detail.
 */
export function EditBar({
  rule,
  answer,
  problems,
  dirty,
  saving,
  blocked,
  showDeployed,
  latest,
  now,
  onCancel,
  onSave,
  onKeep,
  onShowDeployed,
  onDiscard,
  onFirstProblem,
}: {
  rule: string;
  answer: SaveAnswer | undefined;
  /** The problems the form shows now. */
  problems: number;
  dirty: boolean;
  saving: boolean;
  /** A target field is mapped twice: Save waits until it's fixed. */
  blocked: boolean;
  showDeployed: boolean;
  latest: RuleRevision | undefined;
  now: number;
  onCancel: () => void;
  onSave: () => void;
  onKeep: () => void;
  onShowDeployed: () => void;
  onDiscard: () => void;
  onFirstProblem: () => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  const conflict = answer?.kind === "stale" ? answer : undefined;
  useEffect(() => {
    if (conflict !== undefined) keep.current?.focus();
  }, [conflict]);
  const disabled = saving || !dirty || blocked;

  let left;
  if (conflict !== undefined) {
    const removed = conflict.digest === null;
    const deployed =
      latest === undefined
        ? ""
        : `: deployed ${ago(now - Date.parse(latest.appliedAt))}${latest.commit === "" ? "" : ` from ${latest.commit}`}`;
    left = (
      <div className="flex flex-col gap-8">
        <p className="m-0 text-12-5 text-status-warning">
          <b className="font-semibold">
            {rule} {removed ? "was removed in git" : "changed in git"}
          </b>{" "}
          while you were editing{removed ? "" : deployed}. Your edit is still
          here.
        </p>
        <div className="flex flex-wrap gap-8">
          <button ref={keep} type="button" onClick={onKeep} className={BUTTON}>
            Keep my version
          </button>
          {!removed && (
            <button
              type="button"
              aria-pressed={showDeployed}
              onClick={onShowDeployed}
              className={BUTTON}
            >
              Show what's deployed
            </button>
          )}
          <button type="button" onClick={onDiscard} className={BUTTON}>
            Discard my edit
          </button>
        </div>
      </div>
    );
  } else if (saving) {
    left = <p className="m-0 text-12-5 text-text-muted">Saving…</p>;
  } else if (answer?.kind === "unchanged") {
    left = (
      <div className="flex flex-wrap items-center gap-8">
        <p className="m-0 text-12-5 text-text-muted">
          This is the same as the deployed rule, so there's nothing to save.
        </p>
        <button type="button" onClick={onDiscard} className={BUTTON}>
          Discard changes
        </button>
      </div>
    );
  } else if (answer?.kind === "tooMany") {
    left = (
      <p className="m-0 text-12-5 text-status-danger">
        This hub already holds 1,000 drafts. Discard some, then save.{" "}
        <Link to="/rules" search={{ filter: "drafts" }} className={LINK}>
          Show drafts
        </Link>
      </p>
    );
  } else if (answer?.kind === "failed" && answer.error instanceof Forbidden) {
    left = (
      <p className="m-0 text-12-5 text-status-danger">{answer.error.message}</p>
    );
  } else if (answer?.kind === "failed") {
    left = (
      <p className="m-0 text-12-5 text-status-danger">
        Couldn't save the draft. {reason(answer.error)}{" "}
        <button type="button" onClick={onSave} className={LINK}>
          Try again
        </button>
      </p>
    );
  } else if (problems > 0) {
    left = (
      <button
        type="button"
        onClick={onFirstProblem}
        className={`${LINK} text-12-5 text-status-danger`}
      >
        {problemCount(problems)}
      </button>
    );
  } else {
    left = (
      <p className="m-0 text-12-5 text-text-muted">
        {dirty ? "Not saved" : "No changes"}
      </p>
    );
  }

  return (
    <div className="sticky bottom-0 flex flex-wrap items-start justify-between gap-12 border-t border-border-row bg-bg-surface px-20 py-12">
      <div className="min-w-0 flex-1">{left}</div>
      <div className="flex flex-col items-end gap-6">
        <div className="flex gap-8">
          <button type="button" onClick={onCancel} className={BUTTON}>
            Cancel
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onSave}
            className={`${ACCENT} h-34 px-14 text-13`}
          >
            Save draft
          </button>
        </div>
        <p className="m-0 text-12 text-text-subtle">
          Saving keeps a draft on this hub. It runs nothing until it's in git.
        </p>
      </div>
    </div>
  );
}
