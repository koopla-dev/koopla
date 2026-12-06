import { Icon } from "./Icon.js";
import { Kbd } from "./Kbd.js";
import { isMac, useOpenPalette } from "./palette.js";

/**
 * The Overview header's search field, as a button that opens the command
 * palette, where the typing happens (spec §4, deviation 2).
 */
export function SearchButton() {
  const open = useOpenPalette();
  return (
    <button
      type="button"
      onClick={open}
      aria-keyshortcuts={isMac() ? "Meta+K" : "Control+K"}
      className="focus-ring flex h-field items-center gap-8 rounded-10 border border-border-default bg-bg-surface px-10 text-text-subtle transition-colors duration-200 hover:border-border-hover"
    >
      <Icon name="search" size={15} stroke={2} />
      <span className="w-search text-left text-13">
        Search apps, rules, events
      </span>
      <Kbd>{isMac() ? "⌘K" : "Ctrl K"}</Kbd>
    </button>
  );
}
