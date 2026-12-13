// Fakes of the hub's pairing and token endpoints (ADR-0007 §9), for the
// Settings tests, and of the Events endpoints. Each test sets its state, and
// reads the requests it got.
import type {
  AuditEntry,
  AuditPage,
  AuditStats,
  AuditWebhook,
  Consent,
  ContractComparison,
  CreatedToken,
  EventDetail,
  EventPage,
  EventStats,
  EventStatus,
  EventSummary,
  ManifestDetail,
  McpSync,
  PairingCode,
  PinRequest,
  Problem,
  Replay,
  ReplayItem,
  ReplayPlan,
  ReplayRequest,
  ReplayStarted,
  RulePause,
  RuleSet,
  RuleState,
  Token,
} from "@koopla/spec/types";
import type { EventsQuery } from "../src/api/queries.js";
import { matches } from "../src/features/events/matches.js";
import { auditMatches } from "../e2e/audit-fixtures.ts";

export function token(
  app: string,
  patch: Partial<Token> = {},
  n = app.length,
): Token {
  const hex = n.toString(16).padStart(4, "0");
  return {
    id: `tok_${hex}${"0".repeat(12)}`,
    kind: "app",
    app,
    prefix: `kpl_live_${hex}`,
    scopes: ["actions:serve", "contracts:publish", "events:publish"],
    createdAt: "2026-11-12T09:00:00.000Z",
    lastUsedAt: null,
    serverCredential: null,
    ...patch,
  };
}

/** A CI token and its secret, as POST /api/v1/tokens answers (ADR-0021 §3). */
export function ciToken(app: string, n = 0x55f1): CreatedToken {
  const hex = n.toString(16).padStart(4, "0");
  return {
    secret: `kpl_ci_${hex}${"c0e9a4".repeat(10)}`,
    token: {
      id: `tok_ci${hex}${"0".repeat(10)}`,
      kind: "ci",
      app,
      prefix: `kpl_ci_${hex}`,
      scopes: ["contracts:check"],
      createdAt: "2026-12-07T09:00:00.000Z",
      lastUsedAt: null,
      serverCredential: null,
    },
  };
}

/** An McpSync, as PUT /api/v1/tokens/{id}/server-credential answers it. */
export function mcpSync(app: string, patch: Partial<McpSync> = {}): McpSync {
  return {
    app,
    outcome: "unchanged",
    version: "1.0.0",
    previous: "1.0.0",
    tools: 2,
    skipped: [],
    relaxed: [],
    rules: { using: 0, paused: [] },
    ...patch,
  };
}

/** The authorization URL's state: tests look for it where it mustn't be. */
export const STATE_SENTINEL = `st_sentinel_${"beef".repeat(8)}`;

/**
 * A pending sign-in, as POST /api/v1/tokens/{id}/consents answers it, for
 * a hub on the dashboard's own address (jsdom's).
 */
export function consent(app: string, patch: Partial<Consent> = {}): Consent {
  return {
    id: "cs_4f1c09a2e7b3d815",
    app,
    token: null,
    issuer: "https://auth.acme.internal",
    authorizationUrl: `https://auth.acme.internal/authorize?response_type=code&client_id=c1&state=${STATE_SENTINEL}&code_challenge=x&code_challenge_method=S256`,
    redirectUri: `${window.location.origin}/api/v1/oauth/callback`,
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    state: "pending",
    reason: null,
    error: null,
    ...patch,
  };
}

const problem = (
  status: number,
  code: string,
  detail: string,
  extra: Partial<Problem> = {},
) =>
  new Response(
    JSON.stringify({
      type: `https://koopla.dev/docs/errors/${code}`,
      title: code,
      status,
      detail,
      code,
      ...extra,
    } satisfies Problem),
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

type Answer = Response | Error | "never";

export class FakeHubApi {
  tokens: Token[] = [];
  /** Overrides GET /api/v1/tokens. */
  tokensAnswer: Answer | undefined;
  /** What POST /api/v1/pairing-codes answers next. */
  createAnswer: Answer | undefined;
  /** What DELETE /api/v1/tokens/{id} answers next. */
  revokeAnswer: Answer | undefined;
  /** What POST /api/v1/tokens answers next. */
  createTokenAnswer: Answer | undefined;
  /** The apps POST /api/v1/tokens knows; others get 404 app_not_found. */
  apps: readonly string[] = [];
  /** The bodies POST /api/v1/tokens got. */
  readonly tokenRequests: unknown[] = [];
  /** What PUT /api/v1/tokens/{id}/server-credential answers next. */
  credentialAnswer: Answer | undefined;
  /** The sync a PUT that works answers with. */
  credentialSync: McpSync | undefined;
  /** The origin a stored credential gets, as the app's current url's. */
  credentialOrigin = "https://mailer.acme.internal";
  /** The ids and bodies PUT /api/v1/tokens/{id}/server-credential got. */
  readonly credentialRequests: { id: string; body: unknown }[] = [];
  /** What POST /api/v1/tokens/{id}/consents answers next. */
  consentAnswer: Answer | undefined;
  /** What GET /api/v1/consents/{id} answers, every time, when set. */
  consentReadAnswer: Answer | undefined;
  /** The sign-ins the hub knows, by id. */
  readonly consents = new Map<string, Consent>();
  /** The token ids POST /api/v1/tokens/{id}/consents got. */
  readonly consentRequests: string[] = [];
  /** What a new sign-in's consent holds, over the defaults. */
  consentPatch: Partial<Consent> = {};
  /** Each code's status, as GET /api/v1/pairing-codes/{id} returns it. */
  readonly codes = new Map<string, PairingCode>();
  readonly requests: string[] = [];
  private created = 0;

  readonly handle = (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url}`);
    const answer = (a: Answer | undefined, fallback: () => Response) => {
      if (a === "never") return new Promise<Response>(() => undefined);
      if (a instanceof Error) return Promise.reject(a);
      // A clone, so a retry can read the body again.
      return Promise.resolve(a?.clone() ?? fallback());
    };

    if (method === "GET" && url === "/api/v1/tokens")
      return answer(this.tokensAnswer, () =>
        Response.json({ tokens: this.tokens }),
      );

    if (method === "POST" && url === "/api/v1/tokens") {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as { app: string };
      this.tokenRequests.push(body);
      const next = this.createTokenAnswer;
      this.createTokenAnswer = undefined;
      return answer(next, () => {
        if (!this.apps.includes(body.app))
          return problem(404, "app_not_found", "No app has the id.");
        const created = ciToken(body.app, this.tokens.length + 0x55f1);
        this.tokens = [...this.tokens, created.token];
        return Response.json(created, { status: 201 });
      });
    }

    if (method === "POST" && url === "/api/v1/pairing-codes") {
      const next = this.createAnswer;
      this.createAnswer = undefined;
      return answer(next, () => {
        this.created++;
        const body = this.newCode(this.created);
        const status: PairingCode = { ...body };
        delete status.code;
        this.codes.set(body.id, status);
        return Response.json(body, { status: 201 });
      });
    }

    const code = /^\/api\/v1\/pairing-codes\/(.+)$/.exec(url)?.[1];
    if (method === "GET" && code !== undefined) {
      const status = this.codes.get(code);
      return Promise.resolve(
        status
          ? Response.json(status)
          : problem(404, "pairing_code_not_found", "No such code."),
      );
    }

    const credential = /^\/api\/v1\/tokens\/([^/]+)\/server-credential$/.exec(
      url,
    )?.[1];
    if (method === "PUT" && credential !== undefined) {
      const id = decodeURIComponent(credential);
      this.credentialRequests.push({
        id,
        body: JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      });
      const next = this.credentialAnswer;
      this.credentialAnswer = undefined;
      return answer(next, () => {
        const found = this.tokens.find((t) => t.id === id);
        if (found === undefined)
          return problem(404, "token_not_found", "No active token has the id.");
        if (found.kind !== "app")
          return problem(409, "not_serving_token", "It serves no MCP server.");
        this.tokens = this.tokens.map((t) =>
          t.id === id
            ? {
                ...t,
                serverCredential: {
                  kind: "bearer",
                  origin: this.credentialOrigin,
                  setAt: new Date().toISOString(),
                  state: "ok",
                },
              }
            : t,
        );
        return Response.json(this.credentialSync ?? mcpSync(found.app));
      });
    }

    const signIn = /^\/api\/v1\/tokens\/([^/]+)\/consents$/.exec(url)?.[1];
    if (method === "POST" && signIn !== undefined) {
      const id = decodeURIComponent(signIn);
      this.consentRequests.push(id);
      const next = this.consentAnswer;
      this.consentAnswer = undefined;
      return answer(next, () => {
        const found = this.tokens.find((t) => t.id === id);
        if (found === undefined)
          return problem(404, "token_not_found", "No active token has the id.");
        const started = consent(found.app, {
          id: `cs_${this.consentRequests.length.toString(16).padStart(16, "0")}`,
          token: id,
          ...this.consentPatch,
        });
        this.consents.set(started.id, started);
        return Response.json(started, {
          status: 201,
          headers: { Location: `/api/v1/consents/${started.id}` },
        });
      });
    }

    const read = /^\/api\/v1\/consents\/([^/]+)$/.exec(url)?.[1];
    if (method === "GET" && read !== undefined)
      return answer(this.consentReadAnswer, () => {
        const found = this.consents.get(decodeURIComponent(read));
        return found === undefined
          ? problem(404, "consent_not_found", "No such sign-in.")
          : Response.json(found);
      });

    const id = /^\/api\/v1\/tokens\/(.+)$/.exec(url)?.[1];
    if (method === "DELETE" && id !== undefined) {
      const next = this.revokeAnswer;
      this.revokeAnswer = undefined;
      return answer(next, () => {
        this.tokens = this.tokens.filter((t) => t.id !== id);
        return new Response(null, { status: 204 });
      });
    }

    return Promise.resolve(problem(404, "not_found", `No ${method} ${url}.`));
  };

  /**
   * The callback came: the sign-in is done and the token holds the grant, or
   * it failed with a reason. The test then sends the consents topic.
   */
  finish(
    id: string,
    outcome: Pick<Consent, "state" | "reason" | "error">,
  ): void {
    const found = this.consents.get(id);
    if (found === undefined) throw new Error(`no consent ${id}`);
    this.consents.set(id, { ...found, ...outcome });
    if (outcome.state !== "done") return;
    this.tokens = this.tokens.map((t) =>
      t.id === found.token
        ? {
            ...t,
            serverCredential: {
              kind: "oauth",
              origin: this.credentialOrigin,
              setAt: new Date().toISOString(),
              state: "ok",
              issuer: found.issuer,
              expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              refreshFailure: null,
            },
          }
        : t,
    );
  }

  /** A code created now, on the hub's clock, with 10 minutes to live. */
  private newCode(n: number): PairingCode & { code: string } {
    const created = Date.now();
    return {
      id: `pc_${n.toString(16).padStart(16, "0")}`,
      code:
        n === 1
          ? "KPL-7Q4-M2X"
          : `KPL-${"ABC".charAt(n % 3)}2${"DEF".charAt(n % 3)}-HJK`,
      scopes: ["actions:serve", "contracts:publish", "events:publish"],
      createdAt: new Date(created).toISOString(),
      expiresAt: new Date(created + 600_000).toISOString(),
      status: "active",
    };
  }

  /** Marks a code used by app, as a pairing does. */
  use(id: string, app: string, usedAt: string): void {
    const code = this.codes.get(id);
    if (!code) throw new Error(`no code ${id}`);
    this.codes.set(id, {
      ...code,
      status: "used",
      usedAt,
      app,
      tokenId: token(app).id,
    });
  }
}

export { problem };

/**
 * A fake of the Events endpoints (ADR-0015 §3, §5, §6). It filters its
 * events as the hub does, through the dashboard's own matches(), and pages
 * them by id.
 */
export class FakeEventsApi {
  events: EventSummary[] = [];
  details = new Map<string, EventDetail>();
  stats: EventStats | undefined;
  /** Overrides GET /api/v1/events. */
  listAnswer: Answer | undefined;
  /** Overrides GET /api/v1/event-stats. */
  statsAnswer: Answer | undefined;
  /** Overrides GET /api/v1/events/{id}. */
  detailAnswer: Answer | undefined;
  /** The most rows a page reads, like the hub's 5,000-candidate cap. */
  scan = Infinity;
  /** GET /api/v1/rules: the active set; undefined answers 500. */
  rules: RuleSet | undefined;
  /** GET /api/v1/rules/revisions/{n}. */
  readonly revisions = new Map<number, RuleSet>();
  /** What POST /api/v1/replays/plan answers next, once. */
  planAnswer: Answer | undefined;
  /** What POST /api/v1/replays answers next, once. */
  startAnswer: Answer | undefined;
  /** Overrides GET /api/v1/replays/{id}. */
  replayAnswer: Answer | undefined;
  /** The replays started, by id, as GET /api/v1/replays/{id} answers them. */
  readonly replays = new Map<string, Replay>();
  /** The bodies of POST /api/v1/replays/plan, in order. */
  readonly plans: ReplayRequest[] = [];
  /** The bodies of POST /api/v1/replays, in order. */
  readonly starts: ReplayRequest[] = [];
  readonly requests: string[] = [];

  readonly handle = (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url}`);
    const u = new URL(url, "http://hub");
    const answer = (a: Answer | undefined, fallback: () => Response) => {
      if (a === "never") return new Promise<Response>(() => undefined);
      if (a instanceof Error) return Promise.reject(a);
      return Promise.resolve(a?.clone() ?? fallback());
    };
    const once = (key: "planAnswer" | "startAnswer") => {
      const next = this[key];
      this[key] = undefined;
      return next;
    };
    const body = () =>
      JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as ReplayRequest;
    if (u.pathname === "/api/v1/rules")
      return answer(undefined, () =>
        this.rules
          ? Response.json(this.rules)
          : problem(500, "internal", "No rules."),
      );
    const revision = /^\/api\/v1\/rules\/revisions\/(\d+)$/.exec(
      u.pathname,
    )?.[1];
    if (revision !== undefined)
      return answer(undefined, () => {
        const r = this.revisions.get(Number(revision));
        return r
          ? Response.json(r)
          : problem(404, "revision_not_found", "No such revision.");
      });
    if (u.pathname === "/api/v1/replays/plan" && method === "POST") {
      const request = body();
      this.plans.push(request);
      return answer(once("planAnswer"), () =>
        Response.json(this.plan(request)),
      );
    }
    if (u.pathname === "/api/v1/replays" && method === "POST") {
      const request = body();
      this.starts.push(request);
      return answer(once("startAnswer"), () => this.start(request));
    }
    const replay = /^\/api\/v1\/replays\/(.+)$/.exec(u.pathname)?.[1];
    if (replay !== undefined && method === "GET")
      return answer(this.replayAnswer, () => {
        const r = this.replays.get(decodeURIComponent(replay));
        return r
          ? Response.json(r)
          : problem(404, "replay_not_found", "No such replay.");
      });
    if (u.pathname === "/api/v1/event-stats")
      return answer(this.statsAnswer, () =>
        this.stats
          ? Response.json(this.stats)
          : problem(500, "internal", "No stats."),
      );
    if (u.pathname === "/api/v1/events")
      return answer(this.listAnswer, () => Response.json(this.page(u)));
    const id = /^\/api\/v1\/events\/(.+)$/.exec(u.pathname)?.[1];
    if (id !== undefined)
      return answer(this.detailAnswer, () => {
        const d = this.details.get(decodeURIComponent(id));
        return d
          ? Response.json(d)
          : problem(404, "event_not_found", "No such event.");
      });
    return Promise.resolve(problem(404, "not_found", `No ${method} ${url}.`));
  };

  /**
   * The failed calls a selection takes, oldest event first, as the hub
   * plans them: original skips a call whose map failed, and current runs
   * with the active revision.
   */
  plan(request: ReplayRequest): ReplayPlan {
    const { ids, app, rule, q } = request.select;
    const filter: EventsQuery = {
      ...(app !== undefined && { app }),
      ...(rule !== undefined && { rule }),
      ...(q !== undefined && { q }),
    };
    const calls: ReplayItem[] = [];
    for (const e of [...this.events].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      if (!matches(e, filter)) continue;
      const from = this.details.get(e.id)?.ruleSet ?? 1;
      for (const d of e.deliveries) {
        if (d.state !== "failed" || d.reason === undefined) continue;
        if (ids && !ids.includes(e.id) && !ids.includes(d.call)) continue;
        if (rule !== undefined && d.rule !== rule) continue;
        const original = request.against === "original";
        calls.push({
          call: d.call,
          event: e.id,
          receivedAt: e.receivedAt,
          rule: d.rule,
          app: d.app,
          action: d.action,
          ruleSet: {
            from,
            to: original ? from : (this.rules?.revision ?? from),
          },
          reason: d.reason,
          attempts: d.attempts,
          last: d.last,
          skip:
            original && d.reason === "mapping_error"
              ? { code: "no_input" }
              : null,
        });
      }
    }
    const missing = (ids ?? []).filter(
      (id) => !calls.some((c) => c.event === id || c.call === id),
    );
    return {
      at: new Date().toISOString(),
      against: request.against,
      calls,
      missing,
    };
  }

  private start(request: ReplayRequest): Response {
    const { calls } = this.plan(request);
    const count = calls.filter((c) => c.skip === null).length;
    if (count === 0)
      return problem(409, "nothing_to_replay", "Nothing to replay.");
    const replay: Replay = {
      id: `rpl_${String(this.replays.size + 1).padStart(26, "0")}`,
      at: new Date().toISOString(),
      actor: "operator",
      token: "tok_9c1e4be27a10c9d3",
      against: request.against,
      select: request.select,
      count,
      progress: {
        pending: count,
        sending: 0,
        delivered: 0,
        failed: 0,
        untracked: 0,
      },
      failures: [],
    };
    this.replays.set(replay.id, replay);
    return Response.json({ replay, calls } satisfies ReplayStarted, {
      status: 201,
    });
  }

  private page(u: URL): EventPage {
    const p = u.searchParams;
    const status = p.get("status");
    const filter: EventsQuery = {
      ...(p.has("app") && { app: p.get("app") ?? "" }),
      ...(p.has("rule") && { rule: p.get("rule") ?? "" }),
      ...(status !== null && { status: status.split(",") as EventStatus[] }),
      ...(p.has("q") && { q: p.get("q") ?? "" }),
    };
    const before = p.get("before");
    const limit = Number(p.get("limit") ?? 50);
    const older = [...this.events]
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .filter((e) => before === null || e.id < before);
    const out: EventSummary[] = [];
    let read = 0;
    for (const e of older) {
      if (read >= this.scan || out.length >= limit) break;
      read += 1;
      if (matches(e, filter)) out.push(e);
    }
    const last = older[read - 1];
    return {
      events: out,
      next: read < older.length && last !== undefined ? last.id : null,
    };
  }
}

/**
 * A fake of the audit endpoints (ADR-0019 §6, §8). It filters entries as
 * the hub does, pages them by seq, and keeps the webhook's settings.
 */
export class FakeAuditApi {
  entries: AuditEntry[] = [];
  stats: AuditStats = {
    since: "2026-12-07T00:00:00.000Z",
    total: 41,
    byActor: { operator: 23, member: 0, app: 11, hub: 7, link: 0 },
  };
  webhook: AuditWebhook = {
    url: null,
    enabled: false,
    state: "off",
    sentSeq: 0,
    behind: 0,
    lastSentAt: null,
    failingSince: null,
    lastError: null,
  };
  /** Overrides GET /api/v1/audit for the first page. */
  listAnswer: Answer | undefined;
  /** Overrides GET /api/v1/audit with a before, for older pages. */
  olderAnswer: Answer | undefined;
  statsAnswer: Answer | undefined;
  webhookAnswer: Answer | undefined;
  /** What PUT /api/v1/audit/webhook answers next. */
  saveAnswer: Answer | undefined;
  /** GET /api/v1/replays/{id}, for a replay.started entry's result. */
  readonly replays = new Map<string, Replay>();
  /** Overrides GET /api/v1/replays/{id}. */
  replayAnswer: Answer | undefined;
  /** The most entries a page reads, like the hub's 5,000-candidate cap. */
  scan = Infinity;
  limit = 50;
  readonly requests: string[] = [];
  readonly saved: unknown[] = [];

  readonly handle = (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url}`);
    const u = new URL(url, "http://hub");
    const answer = (a: Answer | undefined, fallback: () => Response) => {
      if (a === "never") return new Promise<Response>(() => undefined);
      if (a instanceof Error) return Promise.reject(a);
      return Promise.resolve(a?.clone() ?? fallback());
    };
    const replay = /^\/api\/v1\/replays\/(.+)$/.exec(u.pathname)?.[1];
    if (replay !== undefined)
      return answer(this.replayAnswer, () => {
        const r = this.replays.get(decodeURIComponent(replay));
        return r
          ? Response.json(r)
          : problem(404, "replay_not_found", "No such replay.");
      });
    if (u.pathname === "/api/v1/audit/stats")
      return answer(this.statsAnswer, () => Response.json(this.stats));
    if (u.pathname === "/api/v1/audit/webhook" && method === "GET")
      return answer(this.webhookAnswer, () => Response.json(this.webhook));
    if (u.pathname === "/api/v1/audit/webhook" && method === "PUT") {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as {
        url?: string;
        enabled: boolean;
      };
      this.saved.push(body);
      const next = this.saveAnswer;
      this.saveAnswer = undefined;
      return answer(next, () => {
        this.webhook = {
          ...this.webhook,
          url: body.url ?? this.webhook.url,
          enabled: body.enabled,
          state: body.enabled ? "live" : "off",
        };
        return Response.json(this.webhook);
      });
    }
    if (u.pathname === "/api/v1/audit") {
      const older = u.searchParams.has("before");
      return answer(older ? this.olderAnswer : this.listAnswer, () =>
        Response.json(this.page(u.searchParams)),
      );
    }
    return Promise.resolve(problem(404, "not_found", `No ${method} ${url}.`));
  };

  private page(p: URLSearchParams): AuditPage {
    const before = p.get("before");
    const candidates = [...this.entries]
      .sort((a, b) => b.seq - a.seq)
      .filter((e) => before === null || e.seq < Number(before));
    const out: AuditEntry[] = [];
    let read = 0;
    for (const e of candidates) {
      if (read >= this.scan || out.length >= this.limit) break;
      read += 1;
      if (auditMatches(e, p)) out.push(e);
    }
    const last = candidates[read - 1];
    return {
      entries: out,
      next: read < candidates.length && last !== undefined ? last.seq : null,
    };
  }
}

/**
 * A fake of the endpoints the Contracts page reads and writes (ADR-0023
 * §2, ADR-0022 §5, §9): each app's stored manifests, their comparison, the
 * rules' states, and pins. A pin holds the rule at the version and lifts
 * the app's pause; removing it puts the pause back.
 */
export class FakeContractsApi {
  /** Each app's stored manifests, newest first, with their documents. */
  readonly manifests = new Map<string, ManifestDetail[]>();
  /** The comparison of from and to at an app; unset answers 404. */
  compare: (
    app: string,
    from: string,
    to: string,
  ) => ContractComparison | undefined = () => undefined;
  /** The active rule set, as GET /api/v1/rules answers it. */
  ruleSet: RuleSet = {
    revision: 0,
    appliedAt: null,
    commit: "main@4f2a91c",
    rules: [],
  };
  states: RuleState[] = [];
  /** Overrides GET /api/v1/rules/state. */
  statesAnswer: Answer | undefined;
  /** Overrides GET …/compare. */
  compareAnswer: Answer | undefined;
  /** Overrides GET …/manifests/{version}. */
  manifestAnswer: Answer | undefined;
  /** What PUT …/pins/{app} answers for a rule, every time. */
  readonly pinAnswers = new Map<string, Answer>();
  /** What DELETE …/pins/{app} answers for a rule, every time. */
  readonly unpinAnswers = new Map<string, Answer>();
  readonly requests: string[] = [];
  private readonly lifted = new Map<string, RulePause>();

  readonly handle = (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url}`);
    const u = new URL(url, "http://hub");
    const answer = (a: Answer | undefined, fallback: () => Response) => {
      if (a === "never") return new Promise<Response>(() => undefined);
      if (a instanceof Error) return Promise.reject(a);
      return Promise.resolve(a?.clone() ?? fallback());
    };
    const path = u.pathname.split("/").slice(3).map(decodeURIComponent);

    if (u.pathname === "/api/v1/rules")
      return Promise.resolve(Response.json(this.ruleSet));
    if (u.pathname === "/api/v1/rules/state")
      return answer(this.statesAnswer, () =>
        Response.json({ rules: this.states }),
      );
    if (path[0] === "apps" && path[2] === "manifests" && path.length === 3) {
      const list = this.manifests.get(path[1] ?? "") ?? [];
      return Promise.resolve(
        Response.json({
          manifests: list.map((m) => {
            const s: Partial<ManifestDetail> = { ...m };
            delete s.manifest;
            return s;
          }),
        }),
      );
    }
    if (path[0] === "apps" && path[2] === "manifests" && path.length === 4)
      return answer(this.manifestAnswer, () => {
        const m = this.manifests
          .get(path[1] ?? "")
          ?.find((d) => d.version === path[3]);
        return m
          ? Response.json(m)
          : problem(404, "manifest_not_found", "No such version.");
      });
    if (path[0] === "apps" && path[2] === "compare")
      return answer(this.compareAnswer, () => {
        const c = this.compare(
          path[1] ?? "",
          u.searchParams.get("from") ?? "",
          u.searchParams.get("to") ?? "",
        );
        return c
          ? Response.json(c)
          : problem(404, "manifest_not_found", "No such version.");
      });
    if (path[0] === "rules" && path[2] === "pins") {
      const [rule = "", app = ""] = [path[1], path[3]];
      if (method === "PUT") {
        const body = JSON.parse(
          typeof init?.body === "string" ? init.body : "{}",
        ) as PinRequest;
        return answer(this.pinAnswers.get(rule), () =>
          Response.json(this.pin(rule, app, body.version)),
        );
      }
      if (method === "DELETE")
        return answer(this.unpinAnswers.get(rule), () =>
          Response.json(this.unpin(rule, app)),
        );
    }
    return Promise.resolve(problem(404, "not_found", `No ${method} ${url}.`));
  };

  private update(rule: string, f: (s: RuleState) => RuleState): RuleState {
    const at = this.states.findIndex((s) => s.rule === rule);
    const old = this.states[at];
    if (old === undefined) throw new Error(`no rule ${rule}`);
    const next = f(old);
    const pauses = next.pauses;
    this.states = this.states.with(at, {
      ...next,
      state: pauses.length > 0 ? "paused" : "running",
    });
    return this.states[at] ?? next;
  }

  private pin(rule: string, app: string, version: string): RuleState {
    return this.update(rule, (s) => {
      const pause = s.pauses.find(
        (p) => p.cause === "contract" && p.app === app,
      );
      if (pause) this.lifted.set(`${rule}\u0000${app}`, pause);
      return {
        ...s,
        pauses: s.pauses.filter((p) => p !== pause),
        pins: [
          ...s.pins.filter((p) => p.app !== app),
          { app, version, at: "2026-12-06T15:20:00.000Z", by: "tok_0" },
        ],
      };
    });
  }

  private unpin(rule: string, app: string): RuleState {
    return this.update(rule, (s) => {
      const key = `${rule}\u0000${app}`;
      const pause = this.lifted.get(key);
      this.lifted.delete(key);
      return {
        ...s,
        pauses: pause ? [pause, ...s.pauses] : s.pauses,
        pins: s.pins.filter((p) => p.app !== app),
      };
    });
  }
}
