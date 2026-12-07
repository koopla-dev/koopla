// A fake hub for the Events screenshots and the smoothness check (ADR-0015
// §13): a node:http server that serves the dashboard's build, the fixture
// bodies and a stream whose messages the script sends. The real hub can't
// be told to publish 50 events a second, or to hold 37 rows for a paused tab.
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
  EventPage,
  EventStatus,
  EventSummary,
  Hub,
  Problem,
} from "@koopla/spec/types";
import { matches } from "../src/features/events/matches.ts";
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

const HUB: Hub = {
  name: "hub.local",
  version: "0.1.0",
  health: { status: "ok", checks: [{ name: "store", status: "ok" }] },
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
    if (path === "/api/v1/apps") json({ apps: this.apps.apps });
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
