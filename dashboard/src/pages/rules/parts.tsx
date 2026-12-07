// Small pieces the Rules page's parts share.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Announce } from "../../features/pairing/announce.js";
import {
  MARK_LOOK,
  MARK_TEXT,
  TAG,
  type RuleMark,
} from "../../features/rules/wording.js";
import { Icon } from "../../ui/Icon.js";
import { hoursMinutes } from "../../ui/time.js";

/** The board's secondary button (Rules.dc.html "Pause rule"). */
export const SECONDARY =
  "focus-ring inline-flex items-center gap-6 rounded-9 border border-border-tag bg-bg-hover text-13 text-text-primary transition-colors duration-200 hover:border-border-hover disabled:opacity-55 aria-disabled:opacity-55";

/** The board's accent button (Rules.dc.html "+ New rule"). */
export const ACCENT =
  "focus-ring btn-lift inline-flex items-center rounded-10 bg-accent-default font-semibold text-text-on-accent disabled:opacity-55 aria-disabled:opacity-55";

/** A danger button: Discard in a confirmation (Settings' ConfirmRow). */
export const DANGER =
  "focus-ring h-compact rounded-7 bg-status-danger-fill px-12 text-12 font-semibold text-text-on-accent transition duration-200 hover:brightness-110";

/** A small outlined button: Retry, Clear filters (Events' style). */
export const SMALL =
  "focus-ring inline-flex h-compact items-center gap-6 rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary";

/** A text button with a dotted underline: Change, Show older deploys. */
export const TEXT_BUTTON =
  "focus-ring rounded-4 text-text-secondary underline decoration-dotted underline-offset-3 hover:text-text-primary";

export function Mark({ mark, text }: { mark: RuleMark; text?: string }) {
  return (
    <span className={`${TAG} ${MARK_LOOK[mark]}`}>
      {text ?? MARK_TEXT[mark]}
    </span>
  );
}

/**
 * A 24px icon button that copies, and says "Copied" for 1.4 s, as Copy
 * does on Events (spec §4.1).
 */
export function CopyIcon({
  text,
  label,
  announce,
}: {
  text: string;
  label: string;
  announce: Announce;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          announce("Copied");
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            setCopied(false);
          }, 1_400);
        });
      }}
      className="focus-ring inline-flex h-24 min-w-24 shrink-0 items-center justify-center rounded-6 text-text-muted transition-colors duration-200 hover:text-text-primary"
    >
      {copied ? (
        <span className="px-4 font-mono text-12 text-accent-fg">Copied</span>
      ) : (
        <Icon name="copy" size={14} />
      )}
    </button>
  );
}

export function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={SMALL}>
      <Icon name="retry" size={13} stroke={2} />
      Retry
    </button>
  );
}

/** Shows its children only after 300 ms, as every loading state does. */
export function Delayed({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setShown(true);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, []);
  return shown ? children : null;
}

const monthDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

const sameDay = (a: number, b: number) =>
  new Date(a).toDateString() === new Date(b).toDateString();

/** "at 19:02" today, "on Dec 6 at 19:02" before (spec §10.1). */
export function atTime(ms: number, now: number): string {
  return sameDay(ms, now)
    ? `at ${hoursMinutes(ms)}`
    : `on ${monthDay.format(ms)} at ${hoursMinutes(ms)}`;
}

/** "Dec 1", a version's publish date. */
export function dayOf(ms: number): string {
  return monthDay.format(ms);
}

/** The full local date and time, for a title. */
export function fullTime(ms: number): string {
  return new Date(ms).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "medium",
  });
}

/** "evt_01M9…HSN1": an event id cut to its ends (spec §5.2). */
export function shortEvent(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

/** The problem's title or the error's message, for "Couldn't …" lines. */
export function reason(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const p = (error as { problem?: { title?: string } }).problem;
    if (p?.title !== undefined) return p.title;
    if (error instanceof Error) return error.message;
  }
  return "Something went wrong.";
}
