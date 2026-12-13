// The dev hub's API for koopla dev's tests (ADR-0036 §4, §5), on top of a
// DevMachine: while the machine serves the port, http://localhost:<port>
// answers pairing, the rules (a rulesHub), the reads the view makes, the
// event stats and GET /api/v1/stream, an SSE body that stays open until the
// client aborts it, and that a test writes messages into. Once the hub
// stops, every request is refused, as a dead port is.
import type {
  AppList,
  EventPage,
  EventStats,
  Hub,
  PairingCode,
  RuleStates,
  SignInLink,
  StreamMessage,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import type { Fetch } from "../../src/router/index.js";
import type { DevMachine } from "./dev-hub.js";
import {
  paired,
  scriptedHub,
  type Answer,
  type Request,
  type Route,
} from "./hub.js";
import { rulesHub, type RulesHubOptions } from "./rules-hub.js";

export const DEV_URL = "http://localhost:7400";
export const DEV_PORT = 7400;

/** The code POST /api/v1/pairing-codes makes. */
export const DEV_CODE = "KPL-D3V-7Q4";

/** The secret GET /api/v1/sign-in-links hands out. */
export const SIGN_IN_SECRET = `kpl_link_${"5b".repeat(32)}`;

export const DEV_HUB_INFO: Hub = {
  name: "koopla dev",
  version: "0.2.0",
  health: { status: "ok", checks: [] },
  you: { kind: "operator", role: "owner", member: null },
};

export interface DevApiOptions {
  readonly rules?: RulesHubOptions;
  /** GET /api/v1/event-stats: the counts, or a failure. */
  readonly stats?: { readonly events: number; readonly failed: number } | null;
  /** More routes, by path: /api/v1/apps, /api/v1/replays … */
  readonly routes?: Readonly<Record<string, Route>>;
}

/** One open GET /api/v1/stream. */
interface Open {
  readonly push: (message: StreamMessage) => void;
  readonly close: () => void;
}

export class DevApi {
  readonly #machine: DevMachine;
  readonly #options: DevApiOptions;
  readonly #hub: ReturnType<typeof scriptedHub>;
  #streams: Open[] = [];
  /** How many times the stream was opened. */
  connections = 0;

  constructor(machine: DevMachine, options: DevApiOptions = {}) {
    this.#machine = machine;
    this.#options = options;
    this.#hub = scriptedHub(this.#routes());
  }

  /** Every request the dev hub received, the stream's included. */
  get requests(): readonly Request[] {
    return this.#hub.requests;
  }

  readonly fetch: Fetch = async (url, init) => {
    if (!url.startsWith(`${DEV_URL}/`) || !this.#machine.serving(DEV_PORT))
      return this.#machine.fetch(url, init);
    if (url === `${DEV_URL}/api/v1/stream`) {
      this.connections++;
      return this.#stream(init.signal ?? undefined);
    }
    return this.#hub.fetch(url, init);
  };

  /** Writes a message into every open stream. */
  send(message: StreamMessage): void {
    const problems = checkHubAPI(defOf(message), message);
    if (problems.length > 0)
      throw new Error(
        `scripted ${message.type} message breaks the schema: ${JSON.stringify(problems)}`,
      );
    for (const open of this.#streams) open.push(message);
  }

  /** Ends every open stream, as a hub that drops its clients. */
  drop(): void {
    for (const open of this.#streams.splice(0)) open.close();
  }

  #stream(signal: AbortSignal | undefined): Response {
    const encoder = new TextEncoder();
    let open: Open | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let closed = false;
        const close = (): void => {
          if (closed) return;
          closed = true;
          this.#streams = this.#streams.filter((o) => o !== open);
          controller.close();
        };
        open = {
          push: (message) => {
            if (!closed)
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify(message)}\n\n`),
              );
          },
          close,
        };
        this.#streams.push(open);
        open.push({ type: "hub", hub: DEV_HUB_INFO });
        signal?.addEventListener("abort", close, { once: true });
      },
      cancel: () => {
        this.#streams = this.#streams.filter((o) => o !== open);
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }

  #routes(): Record<string, Route> {
    const rules = rulesHub({ ...this.#options.rules, url: DEV_URL });
    const at = "2026-12-12T14:28:00.000Z";
    const ok = (body: unknown, status = 200): Answer => ({ status, body });
    const code: PairingCode = {
      id: "pc_4d2a9c7e1b3f5a60",
      code: DEV_CODE,
      scopes: ["actions:serve", "contracts:publish", "events:publish"],
      createdAt: at,
      expiresAt: "2026-12-12T14:38:00.000Z",
      status: "active",
    };
    const apps: AppList = { apps: [] };
    const events: EventPage = { events: [], next: null };
    const states: RuleStates = { rules: [] };
    const link: SignInLink = {
      secret: SIGN_IN_SECRET,
      expiresAt: "2026-12-12T14:29:00.000Z",
    };
    const stats = this.#options.stats;
    const counted = (request: Request): Answer => {
      if (stats === null) return { fail: "refused" };
      const range = new URL(request.url).searchParams.get("range") ?? "15m";
      const body: EventStats = {
        at,
        range: range as EventStats["range"],
        bucketSeconds: 15,
        buckets: [],
        events: stats?.events ?? 0,
        failed: stats?.failed ?? 0,
        deliveredFirstTry: null,
      };
      return ok(body);
    };
    const routes: Record<string, Route> = {
      ...rules.routes,
      [`${DEV_URL}/api/v1/hub`]: ok(DEV_HUB_INFO),
      [`${DEV_URL}/api/v1/pairing-codes`]: ok(code, 201),
      [`${DEV_URL}/api/v1/pairings`]: paired(),
      [`${DEV_URL}/api/v1/apps`]: ok(apps),
      [`${DEV_URL}/api/v1/events?limit=200`]: ok(events),
      [`${DEV_URL}/api/v1/rules/state`]: ok(states),
      [`${DEV_URL}/api/v1/sign-in-links`]: ok(link, 201),
    };
    for (const range of ["15m", "1h", "24h", "7d"])
      routes[`${DEV_URL}/api/v1/event-stats?range=${range}`] = counted;
    for (const [path, route] of Object.entries(this.#options.routes ?? {}))
      routes[`${DEV_URL}${path}`] = route;
    return routes;
  }
}

function defOf(message: StreamMessage): Parameters<typeof checkHubAPI>[0] {
  switch (message.type) {
    case "hub":
      return "HubMessage";
    case "invalidate":
      return "InvalidateMessage";
    case "activity":
      return "ActivityMessage";
  }
}
