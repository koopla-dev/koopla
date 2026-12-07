// Fakes of the hub's pairing and token endpoints (ADR-0007 §9), for the
// Settings tests, and of the Events endpoints. Each test sets its state, and
// reads the requests it got.
import type {
  AuditEntry,
  AuditPage,
  AuditStats,
  AuditWebhook,
  EventDetail,
  EventPage,
  EventStats,
  EventStatus,
  EventSummary,
  PairingCode,
  Problem,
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
    ...patch,
  };
}

const problem = (status: number, code: string, detail: string) =>
  new Response(
    JSON.stringify({
      type: `https://koopla.dev/docs/errors/${code}`,
      title: code,
      status,
      detail,
      code,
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
    byActor: { operator: 23, app: 11, hub: 7 },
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
