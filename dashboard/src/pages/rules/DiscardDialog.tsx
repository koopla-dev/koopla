import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { DANGER, SECONDARY } from "./parts.js";

/**
 * "Discard your changes?" (spec §6.6): a modal alertdialog. Keep editing is
 * focused and is what Escape does; focus stays inside until it closes, and
 * then goes back to where it was.
 */
export function DiscardDialog({
  rule,
  onKeep,
  onDiscard,
}: {
  /** The rule's id, or undefined for a new rule without one yet. */
  rule: string | undefined;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const id = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    keep.current?.focus();
    return () => {
      if (back?.isConnected) back.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onKeep();
      return;
    }
    if (e.key !== "Tab") return;
    e.preventDefault();
    const focusable = [...e.currentTarget.querySelectorAll("button")];
    const at = focusable.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      (at + (e.shiftKey ? focusable.length - 1 : 1)) % focusable.length;
    focusable[next]?.focus();
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-backdrop px-16 pt-palette-top">
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the modal dialog traps Tab and Escape is Keep editing, as the APG alertdialog pattern does */}
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        onKeyDown={onKeyDown}
        className="w-discard-dialog max-w-full animate-palette-in rounded-16 border border-border-default bg-bg-surface p-20 shadow-popover motion-reduce:animate-none"
      >
        <h2
          id={`${id}-title`}
          className="m-0 text-16 font-semibold wrap-anywhere text-text-primary"
        >
          {rule === undefined || rule === ""
            ? "Discard this new rule?"
            : `Discard your changes to ${rule}?`}
        </h2>
        <p id={`${id}-body`} className="m-0 mt-8 text-13 text-text-muted">
          They aren't saved as a draft yet.
        </p>
        <div className="mt-18 flex justify-end gap-8">
          <button
            ref={keep}
            type="button"
            onClick={onKeep}
            className={`${SECONDARY} h-control px-12`}
          >
            Keep editing
          </button>
          <button type="button" onClick={onDiscard} className={DANGER}>
            Discard changes
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
