import type { RuleDraft, RuleRevision } from "@koopla/spec/types";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ApiError } from "../../api/errors.js";
import {
  discardRuleDraft,
  queryKeys,
  saveRuleDraft,
} from "../../api/queries.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { useCan } from "../../features/roles/useYou.js";
import { ago } from "../../ui/format.js";
import { DANGER, reason, SECONDARY } from "./parts.js";

/** Which side of a rule with a draft shows (spec §4.2). */
export type Version = "deployed" | "draft";

/** How a draft stands against what git has now (spec §4.2, §4.3). */
export type DraftKind =
  | "current"
  | "new"
  /** The rule changed in git after the draft was saved. */
  | "changed"
  /** The rule was removed in git. */
  | "removed"
  /** A new rule whose id git now has. */
  | "taken";

export function draftKind(
  draft: RuleDraft,
  activeDigest: string | undefined,
): DraftKind {
  if (!draft.stale) return draft.base === null ? "new" : "current";
  if (draft.base === null) return "taken";
  return activeDigest === undefined ? "removed" : "changed";
}

const BAR =
  "mx-20 mt-16 flex flex-wrap items-center justify-between gap-10 rounded-12 border bg-bg-raised px-14 py-12";
const BUTTON = `${SECONDARY} h-control px-12`;

/**
 * The draft bar (spec §4.2): what the draft is, the version switch, and
 * Export, Keep my version, Save as a new rule, Rename… and Discard draft.
 * A viewer keeps the switch and Export: the buttons that change the draft
 * are not rendered for them (settings spec §6.2).
 */
export function DraftBar({
  draft,
  activeDigest,
  latest,
  version,
  onVersion,
  onExport,
  onRename,
  onDiscarded,
  textRef,
  now,
  announce,
}: {
  draft: RuleDraft;
  /** The active rule's digest; undefined when git has no rule by its id. */
  activeDigest: string | undefined;
  latest: RuleRevision | undefined;
  version: Version;
  onVersion: (v: Version) => void;
  onExport: () => void;
  onRename: () => void;
  onDiscarded: () => void;
  textRef: Ref<HTMLParagraphElement>;
  now: number;
  announce: Announce;
}) {
  const kind = draftKind(draft, activeDigest);
  const mayEdit = useCan()("editor");
  const guard = useGuard();
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.ruleDrafts });

  // Keep my version and Save as a new rule save it again on a new base.
  const resave = useMutation({
    mutationFn: (base: string | null) =>
      guard(() =>
        saveRuleDraft(draft.rule, {
          source: draft.source,
          base,
          rule: draft.definition,
        }),
      ),
    onSuccess: () => {
      announce("Draft saved");
      void refresh();
    },
    onError: (error) => {
      announceForbidden(error, announce);
    },
  });
  const [confirming, setConfirming] = useState(false);
  const discard = useMutation({
    mutationFn: () => guard(() => discardRuleDraft(draft.rule)),
    onSettled: (_, error) => {
      announceForbidden(error, announce);
      const done =
        error === null ||
        (error instanceof ApiError && error.code === "draft_not_found");
      if (!done) return;
      setConfirming(false);
      announce("Draft discarded");
      void refresh();
      onDiscarded();
    },
  });

  const stale = kind === "changed" || kind === "removed" || kind === "taken";
  const deployed =
    latest === undefined
      ? ""
      : `: deployed ${ago(now - Date.parse(latest.appliedAt))}${latest.commit === "" ? "" : ` from ${latest.commit}`}`;
  const text: ReactNode = stale ? (
    <>
      <b className="font-semibold text-status-warning">Draft out of date.</b>{" "}
      {kind === "changed" &&
        `${draft.rule} changed in git after you saved it${deployed}.`}
      {kind === "removed" &&
        `${draft.rule} was removed in git after you saved it.`}
      {kind === "taken" &&
        `A rule called ${draft.rule} arrived from git after you saved this one.`}
    </>
  ) : (
    <>
      <b className="font-semibold">Draft</b> saved{" "}
      {ago(now - Date.parse(draft.savedAt))}. It runs nothing until it's in git.
    </>
  );

  if (confirming && mayEdit)
    return (
      <Confirm
        onCancel={() => {
          setConfirming(false);
        }}
        onDiscard={() => {
          discard.mutate();
        }}
        pending={discard.isPending}
        error={discard.isError ? discard.error : undefined}
      />
    );

  return (
    <div
      className={`${BAR} ${stale ? "border-status-warning/55" : "border-border-control"}`}
    >
      <p
        ref={textRef}
        tabIndex={-1}
        className="m-0 min-w-0 text-13 text-text-secondary outline-none"
      >
        {text}
      </p>
      <div className="flex flex-wrap items-center gap-8">
        {(kind === "current" || kind === "changed" || kind === "taken") && (
          <VersionSwitch version={version} onVersion={onVersion} />
        )}
        {(kind === "current" || kind === "new") && (
          <button type="button" onClick={onExport} className={BUTTON}>
            Export
          </button>
        )}
        {mayEdit && kind === "changed" && (
          <button
            type="button"
            aria-disabled={resave.isPending || undefined}
            onClick={() => {
              if (!resave.isPending) resave.mutate(activeDigest ?? null);
            }}
            className={BUTTON}
          >
            Keep my version
          </button>
        )}
        {mayEdit && kind === "removed" && (
          <button
            type="button"
            aria-disabled={resave.isPending || undefined}
            onClick={() => {
              if (!resave.isPending) resave.mutate(null);
            }}
            className={BUTTON}
          >
            Save as a new rule
          </button>
        )}
        {mayEdit && kind === "taken" && (
          <button type="button" onClick={onRename} className={BUTTON}>
            Rename…
          </button>
        )}
        {mayEdit && (
          <button
            type="button"
            onClick={() => {
              setConfirming(true);
            }}
            className={BUTTON}
          >
            Discard draft
          </button>
        )}
      </div>
      {resave.isError && (
        <p className="m-0 w-full text-12-5 text-status-danger">
          {resave.error instanceof Forbidden
            ? resave.error.message
            : `Couldn't save the draft. ${reason(resave.error)}`}
        </p>
      )}
    </div>
  );
}

/** Deployed / Draft, the Events range style (spec §4.2). */
export function VersionSwitch({
  version,
  onVersion,
}: {
  version: Version;
  onVersion: (v: Version) => void;
}) {
  const options: readonly [Version, string][] = [
    ["deployed", "Deployed"],
    ["draft", "Draft"],
  ];
  return (
    <div
      role="group"
      aria-label="Version"
      className="flex gap-2 rounded-10 border border-border-default bg-bg-surface p-3"
    >
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === version}
          onClick={() => {
            onVersion(v);
          }}
          className={`focus-ring rounded-7 px-12 py-4 text-12-5 transition-colors duration-200 ${v === version ? "bg-text-primary text-bg-canvas" : "text-text-muted hover:text-text-primary"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** "Discard this draft?", the Settings ConfirmRow pattern (spec §4.2). */
function Confirm({
  onCancel,
  onDiscard,
  pending,
  error,
}: {
  onCancel: () => void;
  onDiscard: () => void;
  pending: boolean;
  error: Error | undefined;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape cancels, as Settings' ConfirmRow does
    <div
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
      className={`${BAR} border-status-danger/40 bg-bg-danger-subtle`}
    >
      <p className="m-0 text-13 text-text-primary">
        Discard this draft? It can't be brought back.
      </p>
      <div className="flex gap-8">
        <button
          ref={cancel}
          type="button"
          onClick={onCancel}
          className="focus-ring h-compact rounded-7 border border-border-tag px-12 text-12 text-text-primary hover:bg-bg-hover"
        >
          Cancel
        </button>
        <button
          type="button"
          aria-disabled={pending || undefined}
          onClick={() => {
            if (!pending) onDiscard();
          }}
          className={DANGER}
        >
          Discard
        </button>
      </div>
      {error !== undefined && (
        <p className="m-0 w-full text-12-5 text-status-danger">
          {error instanceof Forbidden
            ? error.message
            : `Couldn't discard the draft. ${reason(error)}`}
        </p>
      )}
    </div>
  );
}

/** "✓ Your draft is deployed" (spec §4.2), once, with a ×. */
export function LandedBar({
  commit,
  onClose,
}: {
  commit: string;
  onClose: () => void;
}) {
  return (
    <div className={`${BAR} border-border-control`}>
      <p className="m-0 text-13 text-text-secondary">
        <span aria-hidden="true" className="text-accent-fg">
          ✓{" "}
        </span>
        <b className="font-semibold">Your draft is deployed</b>
        {commit === "" ? "." : ` from ${commit}.`}
      </p>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="focus-ring inline-flex size-copy items-center justify-center rounded-6 text-14 text-text-muted hover:text-text-primary"
      >
        ×
      </button>
    </div>
  );
}
