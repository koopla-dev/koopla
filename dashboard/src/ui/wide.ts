import { useSyncExternalStore } from "react";

/** The wide breakpoint, as theme.css's wide variant (BORG-403 spec §1). */
const WIDE = "(width >= 780px)";

const query = () =>
  typeof window.matchMedia === "function" ? window.matchMedia(WIDE) : undefined;

function subscribe(onChange: () => void): () => void {
  const q = query();
  q?.addEventListener("change", onChange);
  return () => q?.removeEventListener("change", onChange);
}

/**
 * Whether the window is at the wide breakpoint or above, for layouts CSS
 * alone can't switch. Wide where matchMedia is missing, as in tests.
 */
export function useWide(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? true,
    () => true,
  );
}
