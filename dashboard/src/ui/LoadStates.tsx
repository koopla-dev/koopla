import { useEffect, useState } from "react";
import { Icon } from "./Icon.js";

/**
 * Loading (spec §3): nothing for the first 300 ms, then still placeholder
 * rows. The region is busy until the data arrives.
 */
export function LoadingRows({
  label,
  rows = 6,
}: {
  label: string;
  rows?: number;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => {
      setShown(true);
    }, 300);
    return () => {
      clearTimeout(id);
    };
  }, []);
  return (
    <div
      aria-busy="true"
      aria-label={label}
      role="region"
      className="flex flex-col gap-12 rounded-16 border border-border-default bg-bg-surface p-18"
    >
      {shown &&
        Array.from({ length: rows }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className="block h-12 rounded-4 bg-bg-control"
          />
        ))}
    </div>
  );
}

/** A list that couldn't load and has nothing to show yet (spec §3). */
export function LoadError({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail: string;
  onRetry: () => void;
}) {
  return (
    <section className="flex flex-col items-start gap-8 rounded-16 border border-border-default bg-bg-surface p-18">
      <h2 className="m-0 text-15 font-semibold">{title}</h2>
      <p className="m-0 text-13 text-text-muted">{detail}</p>
      <button
        type="button"
        onClick={onRetry}
        className="focus-ring mt-4 flex h-control items-center gap-6 rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
      >
        <Icon name="retry" size={13} stroke={2} />
        Retry
      </button>
    </section>
  );
}

/** Retry, in the shell's style (BORG-403 spec §3). */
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

/** Nothing for the first 300 ms of a load (BORG-403 spec §3). */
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
