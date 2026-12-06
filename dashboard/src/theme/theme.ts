import { useCallback, useEffect, useState } from "react";

/** The theme a person chose. `system` follows prefers-color-scheme. */
export type ThemeChoice = "light" | "dark" | "system";

/** Where the choice is kept. public/theme.js reads the same key. */
export const THEME_KEY = "koopla.theme";

/** The saved choice, or system. */
export function readTheme(storage: Storage): ThemeChoice {
  const saved = storage.getItem(THEME_KEY);
  return saved === "light" || saved === "dark" ? saved : "system";
}

/** Sets or removes data-theme, which theme.css turns into color-scheme. */
export function applyTheme(choice: ThemeChoice, root: HTMLElement): void {
  if (choice === "system") delete root.dataset["theme"];
  else root.dataset["theme"] = choice;
}

/** Saves and applies a choice. System removes the saved one. */
export function saveTheme(
  choice: ThemeChoice,
  storage: Storage,
  root: HTMLElement,
): void {
  if (choice === "system") storage.removeItem(THEME_KEY);
  else storage.setItem(THEME_KEY, choice);
  applyTheme(choice, root);
}

/** The current choice and a setter. Other tabs' changes apply here too. */
export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const [choice, setChoice] = useState(() => readTheme(localStorage));

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== THEME_KEY && e.key !== null) return;
      const next = readTheme(localStorage);
      applyTheme(next, document.documentElement);
      setChoice(next);
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const set = useCallback((next: ThemeChoice) => {
    saveTheme(next, localStorage, document.documentElement);
    setChoice(next);
  }, []);
  return [choice, set];
}
