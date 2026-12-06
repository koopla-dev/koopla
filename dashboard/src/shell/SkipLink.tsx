/** The first focusable element: hidden until focused (spec §6). */
export function SkipLink() {
  return (
    <a
      href="#main"
      className="focus-ring sr-only rounded-8 bg-bg-surface px-12 py-8 text-14 text-text-primary focus:not-sr-only focus:fixed focus:top-8 focus:left-8 focus:z-50"
    >
      Skip to content
    </a>
  );
}
