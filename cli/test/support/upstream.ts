// The local hub's link to a team hub, scripted for koopla daemon link,
// unlink and status (ADR-0035 §8, spec cli-link §11), and a team hub's
// links for koopla links. Every body is checked against hub-api.schema.json
// by the scripted hub.
import type {
  App,
  Link,
  PairingCode,
  Upstream,
  UpstreamApp,
} from "@koopla/spec/types";
import type { Request, Route } from "./hub.js";

/** Where the daemon's hub.json says the local hub listens. */
export const LOCAL_HUB = "http://127.0.0.1:7400";
export const TEAM = "https://hub.team.dev";
export const TEAM_NAME = "hub.team.dev";
export const CODE = "KPL-7Q4-M2X";

/** The clock every link test reads: 2026-12-12 11:14:03 UTC. */
export const NOW = Date.parse("2026-12-12T11:14:03.000Z");
export const at = (msAgo: number): string =>
  new Date(NOW - msAgo).toISOString();
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** A local app as GET /api/v1/apps lists it. */
export function localApp(
  id: string,
  options: { readonly online?: boolean; readonly version?: string } = {},
): App {
  const { online = true, version = "1.2.0" } = options;
  return {
    app: id,
    firstSeenAt: "2026-12-01T09:00:00.000Z",
    transport: { kind: "websocket" },
    presence: {
      status: online ? "online" : "offline",
      lastSeenAt: at(4 * MINUTE),
    },
    current: {
      app: id,
      version,
      digest: `sha256:${"ab".repeat(32)}`,
      publishedAt: "2026-12-01T09:00:00.000Z",
      actions: 2,
      events: 1,
    },
  };
}

/** A shared app in Upstream: open here with its session, unless said. */
export function sharedApp(
  id: string,
  options: {
    readonly online?: boolean;
    readonly session?: boolean;
    readonly link?: string;
  } = {},
): UpstreamApp {
  const { online = true, link = "ada" } = options;
  const session = options.session ?? online;
  return { app: id, as: `${link}-${id}`, online, session };
}

export const UNLINKED: Upstream = {
  state: "unlinked",
  since: null,
  hub: null,
  link: null,
  apps: [],
  outbox: { waiting: 0, failed: 0 },
  reason: null,
  error: null,
  retryAt: null,
};

/** Linked to hub.team.dev as ada for 2 hours, sharing notes and budget-sync. */
export function linked(more: Partial<Upstream> = {}): Upstream {
  return {
    state: "linked",
    since: at(2 * HOUR),
    hub: TEAM,
    link: "ada",
    apps: [sharedApp("budget-sync", { online: false }), sharedApp("notes")],
    outbox: { waiting: 0, failed: 0 },
    reason: null,
    error: null,
    retryAt: null,
    ...more,
  };
}

export const UNREACHABLE = {
  code: "unreachable",
  detail: "hub.team.dev isn't answering: connection refused",
} as const;

export function reconnecting(more: Partial<Upstream> = {}): Upstream {
  return linked({
    state: "reconnecting",
    since: at(4 * MINUTE),
    error: UNREACHABLE,
    retryAt: new Date(NOW + 8_000).toISOString(),
    ...more,
  });
}

export const REVOKED: Upstream = {
  ...UNLINKED,
  since: at(3 * HOUR),
  hub: TEAM,
  link: "ada",
  reason: "revoked",
};

/** The local hub's /api/v1/upstream and /api/v1/apps. */
export interface LocalScript {
  /** What GET answers, in turn; the last one again after that. */
  readonly get?: readonly (Upstream | Route)[];
  readonly put?: Route;
  readonly delete?: Route;
  readonly apps?: readonly App[];
}

export const DEFAULT_APPS = [
  localApp("budget-sync", { online: false, version: "2.0.1" }),
  localApp("notes"),
  localApp("time-tracker"),
];

/**
 * The routes of one run: fresh each mode, since GET answers in turn. Every
 * request lands in sent, so a test can check what was asked.
 */
export function localRoutes(
  script: LocalScript,
  sent: Request[] = [],
): Record<string, Route> {
  const gets = [...(script.get ?? [UNLINKED])];
  const ok = (body: Upstream) => ({ status: 200, body });
  return {
    [`${LOCAL_HUB}/api/v1/upstream`]: (request) => {
      sent.push(request);
      if (request.method === "PUT") return answer(script.put, request);
      if (request.method === "DELETE") return answer(script.delete, request);
      const next = gets.length > 1 ? gets.shift() : gets[0];
      if (next === undefined) return ok(UNLINKED);
      return "state" in next ? ok(next) : answer(next, request);
    },
    [`${LOCAL_HUB}/api/v1/upstream?force=true`]: (request) => {
      sent.push(request);
      return answer(script.delete, request);
    },
    [`${LOCAL_HUB}/api/v1/apps`]: {
      status: 200,
      body: { apps: script.apps ?? DEFAULT_APPS },
    },
  };
}

function answer(route: Route | undefined, request: Request) {
  if (route === undefined) return { fail: "refused" as const };
  return typeof route === "function" ? route(request) : route;
}

/** A link on the team hub, as GET /api/v1/links lists it. */
export function teamLink(name: string, more: Partial<Link> = {}): Link {
  return {
    name,
    tokenId: `tok_${"3f9a".repeat(4)}`,
    prefix: "kpl_hub_3f9a",
    createdAt: at(5 * HOUR),
    lastUsedAt: at(20_000),
    apps: [`${name}-budget-sync`, `${name}-notes`],
    connected: 1,
    ...more,
  };
}

/** POST /api/v1/pairing-codes' 201 for a link code. */
export function linkCode(link: string): PairingCode {
  return {
    id: "pc_7f3c9a1e5b2d4c60",
    code: CODE,
    link,
    createdAt: at(0),
    expiresAt: new Date(NOW + 10 * MINUTE).toISOString(),
    status: "active",
  };
}
