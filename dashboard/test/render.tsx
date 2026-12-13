// Renders the whole dashboard, routes and shell, on a memory history with a
// fake connection and a query cache the test fills.
import type {
  App,
  EventSummary,
  Hub,
  RuleDraft,
  RuleSet,
  RuleStates,
  Token,
  Traffic,
} from "@koopla/spec/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import type { AnyRouter } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { vi, type Mock } from "vitest";
import { newQueryClient, queryKeys } from "../src/api/queries.js";
import type { ActivityListener, HubStatus } from "../src/live/connection.js";
import { LiveProvider, type Live } from "../src/live/live.js";
import { newRouter } from "../src/routes.js";

export const hub: Hub = {
  name: "hub.local",
  version: "0.1.0",
  health: { status: "ok", checks: [{ name: "store", status: "ok" }] },
  you: { kind: "operator", role: "owner", member: null },
};

/**
 * The status of a connection signed in as someone: a member of a role, or,
 * with none, the operator. Pass it as renderDashboard's `status`.
 */
export function asRole(
  role?: "viewer" | "editor" | "owner",
  name = "Mira K.",
): Partial<HubStatus> {
  if (role === undefined) return { hub };
  return {
    hub: {
      ...hub,
      you: {
        kind: "member",
        role,
        member: {
          id: "mem_0123456789abcdef",
          email: "mira@acme.io",
          name,
          role,
          joinedAt: "2026-12-01T09:00:00.000Z",
          removedAt: null,
        },
      },
    },
  };
}

export const online: HubStatus = {
  phase: "online",
  hub,
  downSince: undefined,
  lastReceivedAt: Date.UTC(2026, 11, 6, 14, 27, 46),
  nextAttemptAt: undefined,
  attempting: false,
  browserOffline: false,
  restored: false,
  settled: true,
  sessionEnded: false,
  refusedLink: undefined,
};

/** A fresh browser: the hub refused the first attempt. */
export const signedOut: Partial<HubStatus> = {
  phase: "signedOut",
  hub: undefined,
  lastReceivedAt: undefined,
};

/** A connection whose status the test sets. */
export class FakeLive implements Live {
  private status: HubStatus;
  private readonly listeners = new Set<() => void>();
  private readonly activity = new Set<ActivityListener>();
  /** The shell opens the stream; /oauth/result never does. */
  readonly start: Mock<() => void> = vi.fn();
  readonly retryNow: Mock<() => void> = vi.fn();
  readonly recheck: Mock<() => void> = vi.fn();
  /** Signing in connects again, as the real connection does. */
  readonly signedIn: Mock<() => void> = vi.fn(() => {
    this.set({ phase: "connecting", sessionEnded: false });
  });

  /** Signing out on purpose shows sign-in without the ended notice. */
  readonly endSession: Mock<() => void> = vi.fn(() => {
    this.set({ phase: "signedOut", sessionEnded: false });
  });

  constructor(status: HubStatus) {
    this.status = status;
  }

  getStatus = (): HubStatus => this.status;

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  subscribeActivity = (l: ActivityListener): (() => void) => {
    this.activity.add(l);
    return () => this.activity.delete(l);
  };

  /** Sends an activity message, as the hub's stream would. */
  sendActivity(rows: readonly EventSummary[], gap = false): void {
    act(() => {
      for (const l of this.activity) l(rows, gap);
    });
  }

  set(patch: Partial<HubStatus>): void {
    act(() => {
      this.status = { ...this.status, ...patch };
      for (const l of this.listeners) l();
    });
  }
}

/** An app as GET /api/v1/apps lists it. */
export function app(
  id: string,
  kind: App["transport"]["kind"] = "http",
  status: "online" | "offline" = "online",
): App {
  return {
    app: id,
    firstSeenAt: "2026-12-01T09:00:00.000Z",
    transport: { kind },
    presence: { status, lastSeenAt: "2026-12-06T14:27:00.000Z" },
    current: {
      app: id,
      version: "1.0.0",
      digest: "sha256:0",
      publishedAt: "2026-12-06T14:00:00.000Z",
      actions: 1,
      events: 1,
    },
  };
}

interface Options {
  path?: string;
  status?: Partial<HubStatus>;
  /** The app list, or "loading" to leave it loading, or an Error to fail. */
  apps?: App[] | Error | "loading";
  /** How POST /api/v1/session answers. Unset, it never answers. */
  session?: () => Promise<Response>;
  /** Answers every other request; without it they never answer. */
  api?: (url: string, init?: RequestInit) => Promise<Response>;
  /** The traffic body, already in the cache; left out, it stays loading. */
  traffic?: Traffic;
  /** The active tokens, already in the cache; left out, they stay loading. */
  tokens?: Token[];
  /** The active rule set, already in the cache; left out, it stays loading. */
  rules?: RuleSet;
  /** Each rule's pauses and pins, already in the cache; left out, loading. */
  ruleStates?: RuleStates;
  /** The drafts, already in the cache; left out, they stay loading. */
  drafts?: RuleDraft[];
}

interface Rendered {
  container: HTMLElement;
  unmount: () => void;
  live: FakeLive;
  router: AnyRouter;
  queryClient: QueryClient;
  fetch: Mock<
    (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  >;
}

/** Renders the dashboard at path and waits for the page's heading, if any. */
export async function renderDashboard({
  path = "/",
  status,
  apps = [],
  session,
  api,
  traffic,
  tokens,
  rules,
  ruleStates,
  drafts,
}: Options = {}): Promise<Rendered> {
  const live = new FakeLive({ ...online, ...status });
  const queryClient = newQueryClient();
  // Nothing here talks to a hub: a list the test didn't fill stays loading,
  // or fails when asked to.
  const fetch = vi.fn(
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
      session && input === "/api/v1/session" && init?.method === "POST"
        ? session()
        : api && typeof input === "string" && input !== "/api/v1/apps"
          ? api(input, init)
          : apps instanceof Error
            ? Promise.resolve(
                new Response(
                  JSON.stringify({ code: "internal", title: "x", status: 500 }),
                  {
                    status: 500,
                    headers: { "Content-Type": "application/problem+json" },
                  },
                ),
              )
            : new Promise<Response>(() => undefined),
  );
  vi.stubGlobal("fetch", fetch);
  if (Array.isArray(apps)) queryClient.setQueryData(queryKeys.apps, apps);
  if (traffic) queryClient.setQueryData(queryKeys.traffic, traffic);
  if (tokens) queryClient.setQueryData(queryKeys.tokens, tokens);
  if (rules) queryClient.setQueryData(queryKeys.rules, rules);
  if (ruleStates)
    queryClient.setQueryData(queryKeys.ruleStates, ruleStates.rules);
  if (drafts) queryClient.setQueryData(queryKeys.ruleDrafts, drafts);
  const router = newRouter(createMemoryHistory({ initialEntries: [path] }));
  const view = render(
    <QueryClientProvider client={queryClient}>
      <LiveProvider live={live}>
        <RouterProvider router={router} />
      </LiveProvider>
    </QueryClientProvider>,
  );
  // Main stays empty until the first attempt settles.
  if (status?.settled !== false)
    await screen.findByRole("heading", { level: 1 });
  return {
    container: view.container,
    unmount: view.unmount,
    live,
    router,
    queryClient,
    fetch,
  };
}
