import type { ManifestDetail } from "@koopla/spec/types";
import type { UseQueryResult } from "@tanstack/react-query";
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { problemTitle } from "../../api/errors.js";
import type { Announce } from "../../features/pairing/announce.js";
import { CopyButton } from "../../ui/CopyButton.js";
import { RetryButton, useShownAfterDelay } from "../../ui/LoadStates.js";
import { versionText } from "../../ui/version.js";

/** Skeleton lines while the document loads (spec §8). */
const SKELETON_LINES = 12;

/** "sha256:9f2c…41ab": the digest with its middle elided (spec §8). */
export function shortDigest(digest: string): string {
  const [algo, hex] = digest.includes(":")
    ? [
        digest.slice(0, digest.indexOf(":") + 1),
        digest.slice(digest.indexOf(":") + 1),
      ]
    : ["", digest];
  return hex.length <= 10
    ? digest
    : `${algo}${hex.slice(0, 4)}…${hex.slice(-4)}`;
}

/**
 * The current version's canonical manifest (spec §8), in a modal dialog
 * that traps Tab as the command palette does. Escape, the backdrop and
 * the close button close it; the caller returns focus to its opener.
 */
export function ManifestDialog({
  app,
  version,
  doc,
  announce,
  onClose,
}: {
  app: string;
  version: string;
  doc: UseQueryResult<ManifestDetail>;
  announce: Announce;
  onClose: () => void;
}) {
  const heading = useId();
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    e.preventDefault();
    const focusable = [
      ...e.currentTarget.querySelectorAll<HTMLElement>(
        "button:not(:disabled), [tabindex='0']",
      ),
    ];
    const at = focusable.indexOf(document.activeElement as HTMLElement);
    const next =
      (at + (e.shiftKey ? focusable.length - 1 : 1)) % focusable.length;
    focusable[next]?.focus();
  };

  const json =
    doc.data === undefined
      ? undefined
      : JSON.stringify(doc.data.manifest, null, 2);

  return createPortal(
    // A click on the backdrop closes, as Escape does from the keyboard.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the backdrop is not a control; Escape is its keyboard equivalent
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the modal dialog traps Tab and closes on Escape, as the APG dialog pattern does */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        onKeyDown={onKeyDown}
        className="flex max-h-manifest-dialog w-manifest-dialog flex-col overflow-hidden rounded-16 border border-border-default bg-bg-surface shadow-popover"
      >
        <div className="flex flex-wrap items-center gap-12 border-b border-border-row px-20 py-16">
          <div className="min-w-0 flex-1">
            <h2
              id={heading}
              className="m-0 text-16 font-semibold wrap-anywhere"
            >
              {app} {versionText(version)}
            </h2>
            {doc.data && (
              <p
                title={doc.data.digest}
                className="m-0 mt-2 font-mono text-12 text-text-subtle"
              >
                {shortDigest(doc.data.digest)}
              </p>
            )}
          </div>
          {json !== undefined && (
            <CopyButton text={json} label="Copy JSON" announce={announce} />
          )}
          <button
            ref={close}
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="focus-ring flex size-28 items-center justify-center rounded-6 text-text-muted hover:bg-bg-hover hover:text-text-primary"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>
        <Body doc={doc} json={json} />
      </div>
    </div>,
    document.body,
  );
}

function Body({
  doc,
  json,
}: {
  doc: UseQueryResult<ManifestDetail>;
  json: string | undefined;
}) {
  const shown = useShownAfterDelay();
  if (json !== undefined)
    return (
      <pre
        // A region that scrolls takes focus, so the keyboard can scroll it.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
        tabIndex={0}
        aria-label="Manifest JSON"
        className="focus-inset m-0 min-h-0 flex-1 overflow-auto px-20 py-16 font-mono text-12-5 leading-170 text-text-secondary"
      >
        {json}
      </pre>
    );
  if (doc.isError)
    return (
      <div className="flex flex-wrap items-center gap-12 px-20 py-16">
        <p className="m-0 text-13 text-text-muted">
          Couldn&apos;t load the manifest. {problemTitle(doc.error)}
        </p>
        <RetryButton
          onClick={() => {
            void doc.refetch();
          }}
        />
      </div>
    );
  return (
    <div aria-busy="true" className="flex flex-col gap-8 px-20 py-16">
      {shown &&
        Array.from({ length: SKELETON_LINES }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className={`block h-10 rounded-4 bg-bg-control ${i % 3 === 2 ? "w-skeleton-long" : "w-full"}`}
          />
        ))}
    </div>
  );
}
