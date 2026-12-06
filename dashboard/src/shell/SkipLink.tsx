/**
 * The first focusable element: hidden until focused (spec §6). not-sr-only
 * resets padding, so focus: sets it again.
 */
export function SkipLink() {
  return (
    <a
      href="#main"
      className="focus-ring sr-only rounded-8 bg-bg-surface text-14 text-text-primary focus:not-sr-only focus:fixed focus:px-12 focus:py-8 focus:top-8 focus:left-8 focus:z-50"
    >
      Skip to content
    </a>
  );
}
