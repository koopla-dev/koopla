import { createContext, use } from "react";

/** Opens the command palette. The shell provides it; pages call it. */
export const OpenPaletteContext = createContext<(() => void) | undefined>(
  undefined,
);

export function useOpenPalette(): () => void {
  const open = use(OpenPaletteContext);
  if (!open) throw new Error("useOpenPalette needs the shell");
  return open;
}

/** ⌘ on macOS and Ctrl elsewhere, as the key hints show it. */
export const isMac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);

/** ⌘K on macOS, Ctrl+K elsewhere: the palette's shortcut (spec §4). */
export function isPaletteKey(e: KeyboardEvent): boolean {
  const mod = isMac() ? e.metaKey : e.ctrlKey;
  return mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k";
}
