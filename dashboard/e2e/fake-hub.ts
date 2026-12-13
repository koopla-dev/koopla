// A fake hub for the Events and Audit screenshots and the smoothness check
// (ADR-0015 §13, ADR-0019 §13): a node:http server that serves the
// dashboard's build, the fixture bodies and a stream whose messages the
// script sends. The real hub can't be told to publish 50 events a second, to
// hold 37 rows for a paused tab, or to fail its audit webhook on cue.
import { readFileSync, existsSync, statSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import type {
  AuditEntry,
  AuditPage,
  AuditWebhookRequest,
  CallAttempt,
  DeliverySummary,
  EventPage,
  EventStatus,
  EventSummary,
  Hub,
  Problem,
  Replay,
  ReplayFailure,
  ReplayItem,
  ReplayPlan,
  ReplayRequest,
  ReplaySkip,
  ReplayStarted,
  RuleSet,
} from "@koopla/spec/types";
import { matches } from "../src/features/events/matches.ts";
import {
  auditMatches,
  emptyAudit,
  type AuditFixture,
} from "./audit-fixtures.ts";
import type { EventsFixture, FixtureHub, FixtureRange } from "./fixtures.ts";

const dist = join(import.meta.dirname, "../dist");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

/** How an endpoint answers: from the fixture, never, or with a 500. */
export type Answer = "fixture" | "loading" | "error";

/** How POST /api/v1/replays and /plan answer: as the hub would, never, or a problem. */
export type ReplayAnswer =
  "fixture" | "loading" | { status: number; code: string; title: string };

/** The replay endpoints (ADR-0024 §9), for the replay screenshots. */
export interface ReplayState {
  /** GET /api/v1/rules/revisions/{n}; a revision left out is the active set. */
  revisions: Record<number, RuleSet>;
  /** GET /api/v1/replays/{id}. */
  replays: Record<string, Replay>;
  plan: ReplayAnswer;
  start: ReplayAnswer;
  /** GET /api/v1/replays/{id}. */
  read: Answer;
  /** Skips the next start makes, by call id, as the hub selects again. */
  skips: Record<string, ReplaySkip>;
  /** The bodies the dashboard sent, for the report. */
  sent: string[];
}

export const noReplays = (): ReplayState => ({
  revisions: {},
  replays: {},
  plan: "fixture",
  start: "fixture",
  read: "fixture",
  skips: {},
  sent: [],
});

/** How a replayed call's run moves on, for settle(). */
export type Settle = "sending" | "retrying" | "delivered" | "failed";

const HUB: Hub = {
  name: "hub.local",
  version: "0.1.0",
  health: { status: "ok", checks: [{ name: "store", status: "ok" }] },
  you: { kind: "operator", role: "owner", member: null },
};

/** The most events one page reads, as the hub's 5,000-candidate cap. */
const SCAN = 5_000;

export class FakeHub {
  base = "";
  apps: FixtureHub;
  events: EventsFixture;
  answers: { list: Answer; detail: Answer; stats: Answer } = {
    list: "fixture",
    detail: "fixture",
    stats: "fixture",
  };
  audit: AuditFixture = emptyAudit();
  auditAnswers: { list: Answer; stats: Answer; webhook: Answer } = {
    list: "fixture",
    stats: "fixture",
    webhook: "fixture",
  };
  replay: ReplayState = noReplays();
  private server: Server | undefined;
  private readonly streams = new Set<ServerResponse>();

  constructor(apps: FixtureHub, events: EventsFixture) {
    if (!existsSync(join(dist, "index.html")))
      throw new Error(
        "dashboard/dist is missing: run pnpm --filter @koopla/dashboard build",
      );
    this.apps = apps;
    this.events = events;
  }

  start(): Promise<void> {
    const server = createServer((req, res) => {
      this.handle(req, res);
    });
    this.server = server;
    return new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo;
        this.base = `http://127.0.0.1:${String(port)}`;
        resolve();
      });
    });
  }

  stop(): Promise<void> {
    for (const s of this.streams) s.end();
    this.streams.clear();
    return new Promise((resolve) => {
      if (this.server)
        this.server.close(() => {
          resolve();
        });
      else resolve();
    });
  }

  /** Sends one stream message to every open tab. */
  send(message: unknown): void {
    const data = `data: ${JSON.stringify(message)}\n\n`;
    for (const s of this.streams) s.write(data);
  }

  /** The open streams: one per tab. */
  get tabs(): number {
    return this.streams.size;
  }

  /** Sends rows as the hub does: in activity messages of at most 200. */
  activity(rows: readonly EventSummary[]): void {
    for (let i = 0; i < rows.length; i += 200)
      this.send({ type: "activity", events: rows.slice(i, i + 200) });
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", "http://hub");
    const path = url.pathname;
    if (path === "/api/v1/stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
      });
      res.write(`data: ${JSON.stringify({ type: "hub", hub: HUB })}\n\n`);
      this.streams.add(res);
      req.on("close", () => this.streams.delete(res));
      return;
    }
    if (path === "/api/v1/session" && req.method === "POST") {
      res.writeHead(204).end();
      return;
    }
    if (path === "/api/v1/audit/webhook" && req.method === "PUT") {
      this.saveWebhook(req, res);
      return;
    }
    if (
      (path === "/api/v1/replays" || path === "/api/v1/replays/plan") &&
      req.method === "POST"
    ) {
      this.replayPost(path, req, res);
      return;
    }
    if (path.startsWith("/api/")) {
      this.api(url, res);
      return;
    }
    this.file(path, res);
  }

  private api(url: URL, res: ServerResponse): void {
    const path = url.pathname;
    const json = (body: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const fail = (status: number, code: string, detail: string) => {
      const body: Problem = {
        type: `https://koopla.dev/docs/errors/${code}`,
        title: status === 404 ? "Not found." : "The store is not answering.",
        status,
        detail,
        code,
      };
      res.writeHead(status, { "Content-Type": "application/problem+json" });
      res.end(JSON.stringify(body));
    };
    const answer = (how: Answer, body: () => unknown) => {
      if (how === "loading") return;
      if (how === "error") {
        fail(503, "unavailable", "database is locked");
        return;
      }
      json(body());
    };

    const manifest = /^\/api\/v1\/apps\/([^/]+)\/manifests\/[^/]+$/.exec(path);
    const id = /^\/api\/v1\/events\/([^/]+)$/.exec(path)?.[1];
    const revision = /^\/api\/v1\/rules\/revisions\/(\d+)$/.exec(path)?.[1];
    const replay = /^\/api\/v1\/replays\/([^/]+)$/.exec(path)?.[1];
    if (revision !== undefined) {
      const n = Number(revision);
      json(this.replay.revisions[n] ?? { ...this.apps.rules, revision: n });
    } else if (replay !== undefined) {
      const r = this.replay.replays[decodeURIComponent(replay)];
      if (this.replay.read !== "fixture") answer(this.replay.read, () => r);
      else if (r === undefined)
        fail(404, "replay_not_found", "No such replay.");
      else json(r);
    } else if (path === "/api/v1/apps") json({ apps: this.apps.apps });
    else if (path === "/api/v1/traffic") json(this.apps.traffic);
    else if (path === "/api/v1/tokens") json({ tokens: this.apps.tokens });
    else if (path === "/api/v1/rules") json(this.apps.rules);
    else if (manifest?.[1] !== undefined) {
      const body = this.apps.manifests[decodeURIComponent(manifest[1])];
      if (body === undefined) fail(404, "not_found", "No manifest.");
      else json(body);
    } else if (path === "/api/v1/event-stats") {
      const range = (url.searchParams.get("range") ?? "1h") as FixtureRange;
      answer(this.answers.stats, () => this.events.stats[range]);
    } else if (path === "/api/v1/audit") {
      answer(this.auditAnswers.list, () => this.auditPage(url.searchParams));
    } else if (path === "/api/v1/audit/stats") {
      answer(this.auditAnswers.stats, () => this.audit.stats);
    } else if (path === "/api/v1/audit/webhook") {
      answer(this.auditAnswers.webhook, () => this.audit.webhook);
    } else if (path === "/api/v1/audit/export") {
      const rows = this.audit.entries.filter((e) =>
        auditMatches(e, url.searchParams),
      );
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="audit.csv"',
      });
      res.end(
        ["seq,id,at,actor,action", ...rows.map(csvRow)].join("\r\n") + "\r\n",
      );
    } else if (path === "/api/v1/events") {
      answer(this.answers.list, () => this.page(url.searchParams));
    } else if (id !== undefined) {
      const detail = this.events.details[decodeURIComponent(id)];
      if (this.answers.detail !== "fixture")
        answer(this.answers.detail, () => undefined);
      else if (detail === undefined)
        fail(404, "event_not_found", "No such event.");
      else json(detail);
    } else {
      fail(404, "not_found", `No ${path}.`);
    }
  }

  /** GET /api/v1/events: filtered as the hub does, paged by id. */
  private page(p: URLSearchParams): EventPage {
    const status = p.get("status");
    const app = p.get("app");
    const rule = p.get("rule");
    const q = p.get("q");
    const filter = {
      ...(app !== null && { app }),
      ...(rule !== null && { rule }),
      ...(status !== null && { status: status.split(",") as EventStatus[] }),
      ...(q !== null && { q }),
    };
    const before = p.get("before");
    const limit = Number(p.get("limit") ?? 50);
    const older = this.events.events.filter(
      (e) => before === null || e.id < before,
    );
    const out: EventSummary[] = [];
    let read = 0;
    for (const e of older) {
      if (read >= SCAN || out.length >= limit) break;
      read += 1;
      if (matches(e, filter)) out.push(e);
    }
    const last = older[read - 1];
    return {
      events: out,
      next: read < older.length && last !== undefined ? last.id : null,
    };
  }

  /** GET /api/v1/audit: filtered as the hub does, paged by seq. */
  private auditPage(p: URLSearchParams): AuditPage {
    const before = p.get("before");
    const limit = Number(p.get("limit") ?? 50);
    const older = this.audit.entries.filter(
      (e) => before === null || e.seq < Number(before),
    );
    const out: AuditEntry[] = [];
    let read = 0;
    for (const e of older) {
      if (read >= SCAN || out.length >= limit) break;
      read += 1;
      if (auditMatches(e, p)) out.push(e);
    }
    const last = older[read - 1];
    return {
      entries: out,
      next: read < older.length && last !== undefined ? last.seq : null,
    };
  }

  /** POST /api/v1/replays/plan and POST /api/v1/replays. */
  private replayPost(
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): void {
    let text = "";
    req.on("data", (chunk: Buffer) => {
      text += chunk.toString();
    });
    req.on("end", () => {
      const request = JSON.parse(text) as ReplayRequest;
      const starting = path === "/api/v1/replays";
      this.replay.sent.push(`POST ${path} ${text}`);
      const how = starting ? this.replay.start : this.replay.plan;
      const send = (status: number, body: unknown) => {
        res.writeHead(status, {
          "Content-Type":
            status >= 400 ? "application/problem+json" : "application/json",
        });
        res.end(JSON.stringify(body));
      };
      if (how === "loading") return;
      if (how !== "fixture") {
        send(how.status, {
          type: `https://koopla.dev/docs/errors/${how.code}`,
          title: how.title,
          status: how.status,
          code: how.code,
          detail: how.title,
        } satisfies Problem);
        return;
      }
      if (!starting) {
        send(200, this.plan(request));
        return;
      }
      const started = this.startReplay(request);
      if (started === undefined)
        send(409, {
          type: "https://koopla.dev/docs/errors/nothing_to_replay",
          title: "Nothing to replay.",
          status: 409,
          code: "nothing_to_replay",
          detail: "Every call it selects was replayed or delivered since.",
        } satisfies Problem);
      else send(201, started);
    });
  }

  /**
   * The failed calls a selection takes, oldest event first, as the hub
   * plans them: as they ran, a call whose map failed is skipped; with the
   * current rules, it runs with the active revision.
   */
  plan(request: ReplayRequest): ReplayPlan {
    const { ids, app, rule, q } = request.select;
    const filter = {
      ...(app !== undefined && { app }),
      ...(rule !== undefined && { rule }),
      ...(q !== undefined && { q }),
    };
    const calls: ReplayItem[] = [];
    const oldest = [...this.events.events].reverse();
    for (const e of oldest) {
      if (!matches(e, filter)) continue;
      const from = this.events.details[e.id]?.ruleSet ?? 0;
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
          ruleSet: { from, to: original ? from : this.apps.rules.revision },
          reason: d.reason,
          attempts: d.attempts,
          last: d.last,
          skip:
            this.replay.skips[d.call] ??
            (original && d.reason === "mapping_error"
              ? { code: "no_input" }
              : null),
        });
      }
    }
    return {
      at: new Date().toISOString(),
      against: request.against,
      calls,
      missing: (ids ?? []).filter(
        (id) => !calls.some((c) => c.event === id || c.call === id),
      ),
    };
  }

  /**
   * Starts a replay: each call it takes waits again with a fresh run, and
   * the stream says so. Undefined when it takes nothing.
   */
  private startReplay(request: ReplayRequest): ReplayStarted | undefined {
    const { calls } = this.plan(request);
    const taken = calls.filter((c) => c.skip === null);
    if (taken.length === 0) return undefined;
    const n = Object.keys(this.replay.replays).length + 1;
    const replay: Replay = {
      id: `rpl_01KC2D4F6H8J0K2M4N6P8Q${String(n).padStart(4, "0")}`,
      at: new Date().toISOString(),
      actor: "operator",
      token: "tok_9c1e4be27a10c9d3",
      against: request.against,
      select: request.select,
      count: taken.length,
      progress: {
        pending: taken.length,
        sending: 0,
        delivered: 0,
        failed: 0,
        untracked: 0,
      },
      failures: [],
    };
    this.replay.replays[replay.id] = replay;
    const moved = new Set(taken.map((c) => c.call));
    this.change(moved, (d) => {
      const next: DeliverySummary = {
        ...d,
        state: "pending",
        replay: {
          id: replay.id,
          at: replay.at,
          actor: "operator",
          against: request.against,
          base: d.attempts,
        },
      };
      delete next.reason;
      return next;
    });
    return { replay, calls };
  }

  /** Moves a replayed call's run on, as the hub's delivery would. */
  settle(call: string, how: Settle): void {
    const at = new Date().toISOString();
    let added: CallAttempt[] = [];
    this.change(
      new Set([call]),
      (d) => {
        const settled = settleDelivery(d, how, at);
        added = settled.added;
        return settled.delivery;
      },
      () => added,
    );
    this.recount();
  }

  /**
   * Replaces the deliveries of calls in both the rows and the details, and
   * sends the rows that changed. added gives the attempts to record.
   */
  private change(
    calls: ReadonlySet<string>,
    next: (d: DeliverySummary) => DeliverySummary,
    added: (d: DeliverySummary) => CallAttempt[] = () => [],
  ): void {
    const changed: EventSummary[] = [];
    this.events.events = this.events.events.map((e) => {
      if (!e.deliveries.some((d) => calls.has(d.call))) return e;
      const deliveries = e.deliveries.map((d) =>
        calls.has(d.call) ? next(d) : d,
      );
      const row: EventSummary = {
        ...e,
        deliveries,
        status: statusOf(deliveries),
        changes: e.changes + 1,
      };
      const detail = this.events.details[e.id];
      if (detail)
        this.events.details[e.id] = {
          ...detail,
          ...row,
          deliveries: detail.deliveries.map((d) => {
            const s = deliveries.find((x) => x.call === d.call);
            if (s === undefined || !calls.has(d.call)) return d;
            const out = { ...d, ...s, calls: [...d.calls, ...added(s)] };
            if (s.reason === undefined) delete out.reason;
            if (s.dueAt === undefined) delete out.dueAt;
            return out;
          }),
        };
      changed.push(row);
      return row;
    });
    this.activity(changed);
  }

  /** Each replay's progress, from the deliveries that show it. */
  private recount(): void {
    for (const r of Object.values(this.replay.replays)) {
      const p = { pending: 0, sending: 0, delivered: 0, failed: 0 };
      const failures: ReplayFailure[] = [];
      for (const e of this.events.events)
        for (const d of e.deliveries) {
          if (d.replay?.id !== r.id) continue;
          // A paused call waits, as the hub counts it.
          p[d.state === "paused" ? "pending" : d.state] += 1;
          if (d.state === "failed" && d.reason !== undefined)
            failures.push({
              call: d.call,
              event: e.id,
              app: d.app,
              action: d.action,
              reason: d.reason,
              last: d.last,
            });
        }
      const seen = p.pending + p.sending + p.delivered + p.failed;
      r.progress = { ...p, untracked: Math.max(0, r.count - seen) };
      r.failures = failures.slice(0, 10);
    }
  }

  /** PUT /api/v1/audit/webhook: kept, and live from the head when on. */
  private saveWebhook(req: IncomingMessage, res: ServerResponse): void {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      const r = JSON.parse(body) as AuditWebhookRequest;
      const head = this.audit.entries[0]?.seq ?? 0;
      this.audit.webhook = {
        ...this.audit.webhook,
        url: r.url ?? this.audit.webhook.url,
        enabled: r.enabled,
        state: r.enabled ? "live" : "off",
        sentSeq: head,
        behind: 0,
        failingSince: null,
        lastError: null,
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(this.audit.webhook));
    });
  }

  /** The build's files; every other path is the app's index.html. */
  private file(path: string, res: ServerResponse): void {
    const file = normalize(join(dist, path));
    const found =
      file.startsWith(dist) && existsSync(file) && statSync(file).isFile();
    const served = found ? file : join(dist, "index.html");
    res.writeHead(200, {
      "Content-Type": TYPES[extname(served)] ?? "application/octet-stream",
    });
    res.end(readFileSync(served));
  }
}

/**
 * A replayed call's delivery moved on by settle(), with the attempt it
 * records (none while sending). Sending starts the run's next attempt, and
 * the outcome that follows ends that same attempt; an outcome with no
 * sending before it is a whole attempt of its own.
 */
export function settleDelivery(
  d: DeliverySummary,
  how: Settle,
  at: string,
): { delivery: DeliverySummary; added: CallAttempt[] } {
  const base = d.replay?.base ?? 0;
  const attempts =
    d.state === "sending" ? d.attempts : Math.max(d.attempts, base) + 1;
  const next: DeliverySummary = { ...d, attempts };
  delete next.reason;
  delete next.dueAt;
  if (how === "sending")
    return { delivery: { ...next, state: "sending" }, added: [] };
  const a = attemptOf(next, how, at);
  const last = {
    attempt: a.attempt,
    outcome: a.outcome,
    startedAt: a.startedAt,
    durationMs: a.durationMs,
  };
  const delivery: DeliverySummary =
    how === "retrying"
      ? {
          ...next,
          state: "pending",
          dueAt: new Date(Date.parse(at) + 30_000).toISOString(),
          last,
        }
      : how === "delivered"
        ? { ...next, state: "delivered", last }
        : { ...next, state: "failed", reason: "not_retryable", last };
  return { delivery, added: [a] };
}

/** The attempt an outcome records, numbered as the delivery's newest. */
function attemptOf(
  d: DeliverySummary,
  how: Exclude<Settle, "sending">,
  startedAt: string,
): CallAttempt {
  return {
    attempt: d.attempts,
    startedAt,
    durationMs: how === "delivered" ? 64 : how === "failed" ? 38 : 0,
    outcome:
      how === "delivered"
        ? "ok"
        : how === "failed"
          ? "output_invalid"
          : "unreachable",
    ...(how === "delivered" && {
      httpStatus: 200,
      version: "3.1.1",
      response: { jsonrpc: "2.0", id: d.call, result: { row: 41 } },
    }),
    ...(how === "failed" && {
      httpStatus: 200,
      version: "3.1.0",
      problems: [
        {
          code: "type",
          at: "/result/row",
          message: "row must be an integer",
        },
      ],
    }),
    ...(how === "retrying" && {
      detail: "dial tcp 10.0.4.7:443: connect: connection refused",
    }),
  };
}

/** An event's status from its deliveries (ADR-0015 §2). */
function statusOf(deliveries: readonly DeliverySummary[]): EventStatus {
  if (deliveries.some((d) => d.state === "failed")) return "failed";
  if (
    deliveries.some(
      (d) =>
        (d.state === "pending" || d.state === "sending") &&
        d.attempts - (d.replay?.base ?? 0) > 0,
    )
  )
    return "retrying";
  if (deliveries.some((d) => d.state === "pending" || d.state === "sending"))
    return "pending";
  return deliveries.length === 0 ? "unmatched" : "delivered";
}

/** One CSV row of an entry, enough for the download to be a real file. */
function csvRow(e: AuditEntry): string {
  return [String(e.seq), e.id, e.at, e.actor, e.action].join(",");
}
