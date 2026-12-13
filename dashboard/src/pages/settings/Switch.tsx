import type { Ref } from "react";

/**
 * The off track: bg.toggle-off is 1.68:1 on bg.surface in the light theme,
 * under 1.4.11's 3:1, so it gets the audit webhook's fallback, a 1px
 * border.hover edge. An inset ring, so the knob doesn't move.
 */
const OFF_TRACK = "bg-bg-toggle-off ring-1 ring-border-hover ring-inset";

interface SwitchProps {
  /** The accessible name: "Send notifications by email". */
  label: string;
  checked: boolean;
  /** A save is in flight: the switch keeps its new look but ignores presses. */
  busy?: boolean;
  onToggle: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}

/** The audit webhook's switch (Audit.dc.html; audit spec §6), as a role="switch". */
export function Switch({
  label,
  checked,
  busy = false,
  onToggle,
  buttonRef,
}: SwitchProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={busy || undefined}
      aria-label={label}
      onClick={() => {
        if (!busy) onToggle();
      }}
      className={`focus-ring relative h-switch w-switch shrink-0 rounded-pill transition-colors duration-250 motion-reduce:transition-none aria-disabled:cursor-default ${checked ? "bg-accent-default" : OFF_TRACK}`}
    >
      <span
        aria-hidden="true"
        className={`switch-ease absolute top-3 left-3 size-16 rounded-circle ${checked ? "translate-x-16 bg-text-on-accent" : "bg-text-subtle"}`}
      />
    </button>
  );
}
