// A scripted hub for the hub commands' tests (ADR-0016 §9): a fetch that answers by
// URL, or fails as fetch fails. Every body it answers with is checked against
// hub-api.schema.json, so the script can't drift from the spec.
import type { McpSync, Pairing, PausedRule, Problem } from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import type { Unreachable } from "../../src/kit/index.js";
import type { Fetch } from "../../src/router/index.js";

/** An answer: a response, a network failure, or no answer until aborted. */
export type Answer =
  | {
      readonly status: number;
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | { readonly fail: Unreachable }
  | { readonly hang: true };

export interface Request {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
  readonly redirect: RequestInit["redirect"];
  /** The bearer token sent, if any. */
  readonly token: string | undefined;
}

export type Route = Answer | ((request: Request) => Answer);

/** The secret the scripted hub hands out: prefix kpl_live_3f9a. */
export const SECRET = `kpl_live_3f9a${"2c".repeat(30)}`;
export const OLD_SECRET = `kpl_live_9c1e${"7b".repeat(30)}`;
export const SCOPES = ["actions:serve", "contracts:publish", "events:publish"];

/** GET /api/v1/hub as a hub answers it without a credential. */
export const HUB: Answer = {
  status: 401,
  body: problem(401, "unauthenticated", "Send a token."),
};

export function problem(
  status: number,
  code: string,
  detail: string,
  more: Partial<Problem> = {},
): Problem {
  return {
    type: `https://koopla.dev/docs/errors/${code.replaceAll("_", "-")}`,
    title: code,
    status,
    detail,
    code,
    ...more,
  };
}

/** A 201 for the manifest sent, with the rules report given. */
export function paired(
  options: {
    readonly using?: number;
    readonly paused?: readonly PausedRule[];
    readonly name?: string;
    readonly scopes?: readonly string[];
  } = {},
): (request: Request) => Answer {
  return (request) => {
    const manifest = (request.body as { manifest: Record<string, unknown> })
      .manifest;
    const size = (key: string): number =>
      Object.keys(manifest[key] ?? {}).length;
    const body: Pairing = {
      secret: SECRET,
      token: {
        id: "tok_5d1c0b7e9a2f4c11",
        kind: "app",
        app: String(manifest["app"]),
        prefix: "kpl_live_3f9a",
        scopes: [...(options.scopes ?? SCOPES)],
        createdAt: "2026-12-06T15:21:40.502Z",
        lastUsedAt: null,
        serverCredential: null,
      },
      manifest: {
        app: String(manifest["app"]),
        version: String(manifest["version"]),
        digest: `sha256:${"0".repeat(64)}`,
        publishedAt: "2026-12-06T15:21:40.502Z",
        actions: size("actions"),
        events: size("events"),
      },
      hub: { name: options.name ?? "hub.local" },
      rules: {
        using: options.using ?? 0,
        paused: [...(options.paused ?? [])],
      },
    };
    return { status: 201, body };
  };
}

/**
 * A 201 for an MCP pairing (ADR-0025 §7): no secret, a token with only
 * actions:serve, and the sync that listed the server's tools. actions: the
 * tools kept; skipped and relaxed: what the hub's translation reported.
 */
export function pairedMcp(
  options: {
    readonly actions?: number;
    readonly outcome?: McpSync["outcome"];
    readonly version?: string;
    readonly previous?: string | null;
    readonly skipped?: McpSync["skipped"];
    readonly relaxed?: McpSync["relaxed"];
    readonly using?: number;
    readonly paused?: readonly PausedRule[];
    /** The issuer of the grant a sign-in left, when the request had oauth. */
    readonly issuer?: string;
  } = {},
): (request: Request) => Answer {
  return (request) => {
    const { app, url, bearer, oauth } = (
      request.body as {
        mcp: { app: string; url: string; bearer?: string; oauth?: object };
      }
    ).mcp;
    const actions = options.actions ?? 2;
    const skipped = [...(options.skipped ?? [])];
    const version = options.version ?? "1.0.0";
    const rules = {
      using: options.using ?? 0,
      paused: [...(options.paused ?? [])],
    };
    const body: Pairing = {
      token: {
        id: "tok_8e2a4c6f0b1d3e57",
        kind: "app",
        app,
        prefix: "kpl_live_c1a8",
        scopes: ["actions:serve"],
        createdAt: "2026-12-07T09:12:03.118Z",
        lastUsedAt: null,
        // The hub stores a bearer only when the pairing sent one (ADR-0030
        // §7), and a grant only when it signed in (ADR-0034 §6).
        serverCredential:
          bearer !== undefined
            ? {
                kind: "bearer",
                origin: new URL(url).origin,
                setAt: "2026-12-07T09:12:03.118Z",
                state: "ok",
              }
            : oauth !== undefined && options.issuer !== undefined
              ? {
                  kind: "oauth",
                  origin: new URL(url).origin,
                  setAt: "2026-12-07T09:12:03.118Z",
                  state: "ok",
                  issuer: options.issuer,
                  expiresAt: "2026-12-07T10:12:03.118Z",
                  refreshFailure: null,
                }
              : null,
      },
      manifest: {
        app,
        version,
        digest: `sha256:${"0".repeat(64)}`,
        publishedAt: "2026-12-07T09:12:03.118Z",
        actions,
        events: 0,
      },
      hub: { name: "hub.local" },
      rules,
      mcp: {
        app,
        outcome: options.outcome ?? "published",
        version,
        previous:
          options.previous === undefined
            ? options.outcome === "unchanged"
              ? version
              : null
            : options.previous,
        tools: actions + skipped.length,
        skipped,
        relaxed: [...(options.relaxed ?? [])],
        rules,
      },
    };
    return { status: 201, body };
  };
}

export interface ScriptedHub {
  readonly fetch: Fetch;
  readonly requests: Request[];
}

/** A fetch that answers each URL from routes; any other URL is refused. */
export function scriptedHub(
  routes: Readonly<Record<string, Route>>,
): ScriptedHub {
  const requests: Request[] = [];
  const fetch: Fetch = async (url, init) => {
    const request: Request = {
      url,
      method: init.method ?? "GET",
      body:
        typeof init.body === "string"
          ? (JSON.parse(init.body) as unknown)
          : undefined,
      redirect: init.redirect,
      token: bearerOf(init.headers),
    };
    requests.push(request);
    const route = routes[url] ?? { fail: "refused" };
    const answer = typeof route === "function" ? route(request) : route;
    if ("hang" in answer) {
      return new Promise((_, reject) => {
        const signal = init.signal;
        signal?.addEventListener("abort", () => {
          // fetch rejects with the signal's reason, whatever it is.
          reject(signal.reason as Error);
        });
      });
    }
    if ("fail" in answer) throw failure(answer.fail);
    checked(request, answer);
    const body =
      answer.body === undefined
        ? ""
        : typeof answer.body === "string"
          ? answer.body
          : JSON.stringify(answer.body);
    return new Response(answer.status === 204 ? null : body, {
      status: answer.status,
      headers: {
        "content-type":
          answer.status >= 400
            ? "application/problem+json"
            : "application/json",
        ...answer.headers,
      },
    });
  };
  return { fetch, requests };
}

function bearerOf(headers: RequestInit["headers"]): string | undefined {
  const value = new Headers(headers).get("authorization");
  return value?.startsWith("Bearer ") === true ? value.slice(7) : undefined;
}

/** Checks a scripted body against the schema, as the hub's tests do. */
function checked(
  request: Request,
  answer: { status: number; body?: unknown },
): void {
  if (typeof answer.body !== "object") return;
  const { url } = request;
  const def =
    answer.status >= 400 ? "Problem" : success(request, answer.status);
  if (def === undefined) return;
  const problems = checkHubAPI(def, answer.body);
  if (problems.length > 0)
    throw new Error(
      `scripted ${def} for ${url} breaks the schema: ${JSON.stringify(problems)}`,
    );
}

/** The definition a route's success answers with, if the script checks it. */
function success(request: Request, status: number): HubAPIDef | undefined {
  const path = new URL(request.url).pathname;
  if (path === "/api/v1/pairings")
    return status === 201
      ? "Pairing"
      : status === 202
        ? "PairingPending"
        : undefined;
  if (path === "/api/v1/replays")
    return status === 201 ? "ReplayStarted" : undefined;
  if (path === "/api/v1/pairing-codes")
    return status === 201 ? "PairingCode" : undefined;
  if (status !== 200) return undefined;
  if (path === "/api/v1/upstream")
    return request.method === "DELETE" ? "UpstreamUnlinked" : "Upstream";
  if (path === "/api/v1/links") return "LinkList";
  if (path === "/api/v1/apps") return "AppList";
  if (path === "/api/v1/replays/plan") return "ReplayPlan";
  if (path.startsWith("/api/v1/replays/")) return "Replay";
  if (/^\/api\/v1\/apps\/[^/]+$/u.test(path)) return "App";
  if (/^\/api\/v1\/events\/[^/]+$/u.test(path)) return "EventDetail";
  if (path === "/api/v1/hub") return "Hub";
  if (path === "/api/v1/rules/plan") return "RulePlan";
  if (path === "/api/v1/rules")
    return request.method === "PUT" ? "RulePlan" : "RuleSet";
  if (path.startsWith("/api/v1/rules/revisions/")) return "RuleSet";
  if (path === "/api/v1/rule-drafts") return "RuleDrafts";
  if (path === "/api/v1/audit/verify") return "AuditVerification";
  if (path === "/api/v1/manifests/check") return "ContractCheck";
  return undefined;
}

type HubAPIDef = Parameters<typeof checkHubAPI>[0];

/** What fetch rejects with when nothing answers. */
export function failure(reason: Unreachable): Error {
  if (reason === "timeout")
    return new DOMException("The operation timed out.", "TimeoutError");
  const code = {
    refused: "ECONNREFUSED",
    dns: "ENOTFOUND",
    tls: "ERR_TLS_CERT_ALTNAME_INVALID",
  }[reason];
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error(code), { code }),
  });
}
