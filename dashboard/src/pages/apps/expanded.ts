import { useSyncExternalStore } from "react";

/**
 * The table rows whose scopes are expanded. It lasts for the session, row by
 * row (spec §3).
 */
const expanded = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function setScopesExpanded(app: string, open: boolean): void {
  if (open) expanded.add(app);
  else expanded.delete(app);
  version++;
  for (const l of listeners) l();
}

export function useScopesExpanded(app: string): boolean {
  useSyncExternalStore(subscribe, () => version);
  return expanded.has(app);
}
