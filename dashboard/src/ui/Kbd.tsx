import type { ReactNode } from "react";

/** A key hint, as beside the Overview artboard's search field. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-5 border border-border-control px-6 py-2 font-mono text-11 text-text-subtle">
      {children}
    </kbd>
  );
}
