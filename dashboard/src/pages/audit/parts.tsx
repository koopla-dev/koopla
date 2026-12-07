import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/errors.js";
import type { Announce } from "../../features/pairing/announce.js";
import { Icon } from "../../ui/Icon.js";

/** Retry, in the shell's style (spec §5, §6, §8). */
export function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="focus-ring flex h-compact items-center gap-6 rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
    >
      <Icon name="retry" size={13} stroke={2} />
      Retry
    </button>
  );
}

/** A text button that copies, as Events' Copy does (spec §3). */
export function CopyButton({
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
      className={`focus-ring h-24 rounded-4 px-4 font-mono text-12 ${copied ? "text-accent-fg" : "text-text-muted hover:text-text-primary"}`}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** A failed request's words: the problem's title, or the error's message. */
export function problemTitle(error: Error): string {
  return error instanceof ApiError
    ? (error.problem?.title ?? error.message)
    : error.message;
}

/** Nothing for the first 300 ms of a load (spec §8). */
export function useShownAfterDelay(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setShown(true);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, []);
  return shown;
}
