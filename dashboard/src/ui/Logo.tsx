/**
 * The two rings from the Overview artboard's brand row. A className sizes it
 * instead, as in the wiring's hub tile.
 */
export function Logo({ className }: { className?: string } = {}) {
  return (
    <svg
      {...(className === undefined
        ? { width: "26", height: "18" }
        : { className })}
      viewBox="0 0 28 20"
      aria-hidden="true"
      fill="none"
      strokeWidth="2.2"
    >
      <circle cx="10" cy="10" r="7" className="stroke-text-primary" />
      <circle cx="18" cy="10" r="7" className="stroke-accent-fg" />
    </svg>
  );
}
