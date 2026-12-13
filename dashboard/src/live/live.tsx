import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/errors.js";
import {
  createContext,
  use,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Connection,
  type ActivityListener,
  type HubStatus,
  type Network,
} from "./connection.js";

/** What the UI needs from the connection. Tests pass a fake. */
export type Live = Pick<
  Connection,
  | "start"
  | "getStatus"
  | "subscribe"
  | "subscribeActivity"
  | "retryNow"
  | "signedIn"
  | "endSession"
  | "recheck"
>;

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

/**
 * Calls listener with every activity message while the caller is mounted.
 * The latest listener is used, so it needn't be stable.
 */
export function useActivity(listener: ActivityListener): void {
  const live = useLive();
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(
    () =>
      live.subscribeActivity((rows, gap) => {
        latest.current(rows, gap);
      }),
    [live],
  );
}

/**
 * Opens the hub's stream once the shell renders, so a page outside it, such
 * as /oauth/result, makes no request (dashboard-oauth-result.md §1).
 */
export function useStartLive(): void {
  const { start } = useLive();
  useEffect(() => {
    start();
  }, [start]);
}

/** Tries to reconnect at once. */
export function useRetryNow(): () => void {
  return useLive().retryNow;
}

/** Tells the connection that sign-in created a session. */
export function useSignedIn(): () => void {
  return useLive().signedIn;
}

/** Tells the connection that the person signed out on purpose. */
export function useEndSession(): () => void {
  return useLive().endSession;
}

/** While signed out, tries the stream once, silently. */
export function useRecheck(): () => void {
  return useLive().recheck;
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

/** The hub refused the request's credential: the session is gone. */
const isUnauthenticated = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 401;

/**
 * The connection to the hub's stream, wired to the query cache: every
 * connection's first hub message refetches everything on screen, and an
 * invalidate message refetches its topics (ADR-0008 §6). A 401 on any query
 * or mutation signs the dashboard out, as one on the stream does; a 403 is
 * the page's own error (BORG-445 sign-in spec §2).
 */
export function connectToHub(queryClient: QueryClient): Connection {
  const connection = new Connection({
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
  queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "error" &&
      isUnauthenticated(event.action.error)
    )
      connection.signOut();
  });
  queryClient.getMutationCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "error" &&
      isUnauthenticated(event.action.error)
    )
      connection.signOut();
  });
  return connection;
}

/** The hub's name once the stream has said it, and "this hub" until then. */
export function useHubName(): string {
  return useHubStatus().hub?.name ?? "this hub";
}
