/**
 * How a status mark draws an app's state (spec §1). Colour never says it
 * alone: the text or accessible name beside it does.
 */
export type MarkTone = "live" | "danger" | "offline" | "quiet";

const TONES: Record<MarkTone, string> = {
  live: "bg-accent-fg",
  danger: "bg-status-danger",
  offline: "mark-hollow",
  quiet: "bg-text-subtle",
};

interface StatusMarkProps {
  tone: MarkTone;
  /** Circles in lists and chips, squares in clusters (spec §1). */
  shape?: "circle" | "square";
  /** A size utility, such as size-mark. */
  size?: string;
  className?: string;
  /** For the mouse: the mark is hidden from screen readers. */
  title?: string;
}

export function StatusMark({
  tone,
  shape = "circle",
  size = "size-mark",
  className = "",
  title,
}: StatusMarkProps) {
  const round = shape === "circle" ? "rounded-circle" : "rounded-2";
  return (
    <span
      aria-hidden="true"
      title={title}
      className={`shrink-0 box-border ${size} ${round} ${TONES[tone]} ${className}`}
    />
  );
}
