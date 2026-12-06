/** What a status dot means. Colour never says it alone: callers write it out. */
export type DotTone = "live" | "neutral" | "warning" | "danger" | "offline";

const TONES: Record<DotTone, string> = {
  live: "bg-accent-fg",
  neutral: "bg-text-subtle",
  warning: "bg-status-warning",
  danger: "bg-status-danger",
  offline: "border border-dashed border-text-hint",
};

interface DotProps {
  tone: DotTone;
  /** The canvas's beat, off under reduced motion. */
  pulse?: boolean;
  className?: string;
}

export function Dot({ tone, pulse = false, className = "" }: DotProps) {
  const beat = pulse ? "animate-beat motion-reduce:animate-none" : "";
  return (
    <span
      aria-hidden="true"
      className={`size-dot shrink-0 rounded-circle ${TONES[tone]} ${beat} ${className}`}
    />
  );
}
