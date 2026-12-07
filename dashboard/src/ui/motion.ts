/** Whether the person asked for less motion. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * How long a dialog takes to fade out: duration.150, as
 * --animate-palette-out uses (shell spec §4).
 */
export const DIALOG_CLOSE_MS = 150;
