import type { ContractStatus } from "./status.js";

/**
 * How each status draws (spec §1): the list's 22px mark, the card's pill
 * and the current version's dot. paused is the board's coral ✕, breaking
 * an amber !, so colour never says it alone.
 */
const BADGE: Record<ContractStatus, { glyph: string; className: string }> = {
  paused: { glyph: "✕", className: "bg-status-danger/26 text-status-danger" },
  breaking: {
    glyph: "!",
    className: "bg-status-warning/26 text-status-warning",
  },
  passing: { glyph: "✓", className: "bg-accent-default/1F text-accent-fg" },
  first: { glyph: "✓", className: "bg-accent-default/1F text-accent-fg" },
};

export const PILL: Record<ContractStatus, string> = {
  paused: "border-status-danger/66 text-status-danger",
  breaking: "border-status-warning/66 text-status-warning",
  passing: "border-accent-fg/55 text-accent-fg",
  first: "border-border-tag text-text-muted",
};

/** The current version's dot: ring and fill in the status colour (spec §3.2). */
export const DOT: Record<ContractStatus, string> = {
  paused: "border-status-danger bg-status-danger",
  breaking: "border-status-warning bg-status-warning",
  passing: "border-accent-fg bg-accent-fg",
  first: "border-accent-fg bg-accent-fg",
};

/** The list's mark. Its glyph is hidden: the row's name says the status. */
export function StatusBadge({ status }: { status: ContractStatus }) {
  const b = BADGE[status];
  return (
    <span
      aria-hidden="true"
      className={`flex size-contract-mark shrink-0 items-center justify-center rounded-6 text-12 ${b.className}`}
    >
      {b.glyph}
    </span>
  );
}
