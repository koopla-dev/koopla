import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

/** The pairing code the card shows: the only copy of its text. */
export interface ShownCode {
  id: string;
  /** "KPL-7Q4-M2X". The hub shows it once, in the answer that created it. */
  code: string;
  /** When it expires on this browser's clock (format.ts localExpiry). */
  expiresAt: number;
  /** Its lifetime in ms, for the progress bar. */
  lifetime: number;
}

interface Store {
  get: () => ShownCode | undefined;
  set: (code: ShownCode) => void;
  subscribe: (listener: () => void) => () => void;
}

function newStore(): Store {
  let code: ShownCode | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => code,
    set: (next) => {
      code = next;
      for (const l of listeners) l();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * One shown code per query client, in memory only. It outlives the page, so
 * leaving for Apps and coming back still shows it, and dies with the tab:
 * never in localStorage or sessionStorage (spec §2).
 */
const stores = new WeakMap<QueryClient, Store>();

function storeFor(client: QueryClient): Store {
  let store = stores.get(client);
  if (store === undefined) {
    store = newStore();
    stores.set(client, store);
  }
  return store;
}

/** The shown code, and a setter that replaces it. */
export function useShownCode(): [
  ShownCode | undefined,
  (code: ShownCode) => void,
] {
  const store = storeFor(useQueryClient());
  return [useSyncExternalStore(store.subscribe, store.get), store.set];
}
