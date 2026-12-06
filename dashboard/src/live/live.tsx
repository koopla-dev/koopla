import type { QueryClient } from "@tanstack/react-query";
import {
  createContext,
  use,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Connection, type HubStatus, type Network } from "./connection.js";

/** What the UI needs from the connection. Tests pass a fake. */
export type Live = Pick<Connection, "getStatus" | "subscribe" | "retryNow">;

const LiveContext = createContext<Live | undefined>(undefined);

export function LiveProvider({
  live,
  children,
}: {
  live: Live;
  children: ReactNode;
}) {
  return <LiveContext value={live}>{children}</LiveContext>;
}

function useLive(): Live {
  const live = use(LiveContext);
  if (!live) throw new Error("useHubStatus needs a LiveProvider");
  return live;
}

/** The hub's status: the hub card, the banner and Overview's pill read it. */
export function useHubStatus(): HubStatus {
  const live = useLive();
  return useSyncExternalStore(live.subscribe, live.getStatus);
}

/** Tries to reconnect at once. */
export function useRetryNow(): () => void {
  return useLive().retryNow;
}

const browserNetwork: Network = {
  isOnline: () => navigator.onLine,
  subscribe(fn) {
    const online = () => {
      fn(true);
    };
    const offline = () => {
      fn(false);
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  },
};

/**
 * The connection to the hub's stream, wired to the query cache: every
 * connection's first hub message refetches everything on screen, and an
 * invalidate message refetches its topics (ADR-0008 §6).
 */
export function connectToHub(queryClient: QueryClient): Connection {
  return new Connection({
    url: "/api/v1/stream",
    fetch: (input, init) => fetch(input, init),
    network: browserNetwork,
    onHub: (_hub, first) => {
      if (first) void queryClient.invalidateQueries();
    },
    onInvalidate: (topics) => {
      for (const topic of topics) {
        void queryClient.invalidateQueries({ queryKey: [topic] });
      }
    },
  });
}

/** The hub's name once the stream has said it, and "this hub" until then. */
export function useHubName(): string {
  return useHubStatus().hub?.name ?? "this hub";
}
