// A koopla-hub process on a free port and a throwaway database, and the
// parts of its API the quickstart uses.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  App,
  AuditPage,
  Consent,
  EventDetail,
  EventPage,
  EventReceipt,
  InviteAccepted,
  InviteCreated,
  ManifestSummary,
  McpSync,
  PairingCode,
  Problem,
  Role,
  RuleStates,
  TokenList,
  Traffic,
} from "@koopla/spec/types";
import { Child } from "./child.ts";
import { childEnv } from "./env.ts";
import { hubBinary } from "./paths.ts";
import { freePort } from "./ports.ts";
import { until } from "./wait.ts";

/** How the hub prints its operator token on stderr (ADR-0007 §3). */
const operatorTokenLine = /^ {2}(kpl_op_[0-9a-f]{64})$/;

const startMs = 10_000;

export class Hub {
  private constructor(
    readonly child: Child,
    readonly url: string,
    readonly operatorToken: string,
  ) {}

  /**
   * Starts the hub, reads the operator token it prints at its first start,
   * and waits until it answers GET /api/v1/hub without a credential with
   * 401, the probe koopla pair uses. args are more flags, such as
   * --mcp-config.
   */
  static async start(dir: string, args: readonly string[] = []): Promise<Hub> {
    const port = await freePort();
    const url = `http://127.0.0.1:${String(port)}`;
    const child = Child.start(
      "hub",
      hubBinary,
      [
        "--listen",
        `127.0.0.1:${String(port)}`,
        "--db",
        join(dir, "hub.db"),
        "--name",
        "e2e",
        ...args,
      ],
      { cwd: dir, env: childEnv() },
    );
    let token: string | undefined;
    void child.firstMatch(operatorTokenLine).then((match) => {
      token = match[1];
    });
    await until(
      "run the hub",
      startMs,
      async () => {
        const res = await fetch(`${url}/api/v1/hub`);
        const body = (await res.json()) as Partial<Problem>;
        if (res.status !== 401 || body.code !== "unauthenticated") {
          return {
            done: false,
            seen: `GET /api/v1/hub: ${String(res.status)} ${String(body.code)}`,
          };
        }
        if (token === undefined) {
          return { done: false, seen: "no operator token on stderr" };
        }
        return { done: true, value: token };
      },
      [child],
    );
    return new Hub(child, url, token ?? "");
  }

  /**
   * Starts the hub as a local daemon, koopla-hub --home home on a free
   * loopback port (ADR-0032 §2), and waits until it answers. Its operator
   * token is the one it keeps in the home's file.
   */
  static async startHome(name: string, home: string): Promise<Hub> {
    const port = await freePort();
    const url = `http://127.0.0.1:${String(port)}`;
    const child = Child.start(
      name,
      hubBinary,
      ["--home", home, "--listen", `127.0.0.1:${String(port)}`],
      { cwd: join(home, ".."), env: childEnv() },
    );
    const token = await until(
      `run the local hub ${name}`,
      startMs,
      async () => {
        const res = await fetch(`${url}/api/v1/hub`);
        await res.body?.cancel();
        if (res.status !== 401) {
          return {
            done: false,
            seen: `GET /api/v1/hub: ${String(res.status)}`,
          };
        }
        const file = await readFile(join(home, "operator-token"), "utf8");
        return { done: true, value: file.trim() };
      },
      [child],
    );
    return new Hub(child, url, token);
  }

  /** POST /api/v1/pairing-codes {}: what the Settings button sends. */
  async createPairingCode(): Promise<string> {
    const created = await this.api<PairingCode>(
      "POST",
      "/api/v1/pairing-codes",
      {},
    );
    if (created.code === undefined) {
      throw new Error("The hub created a pairing code without its code.");
    }
    return created.code;
  }

  /** GET /api/v1/apps/{app}: the app, its current version and presence. */
  app(id: string): Promise<App> {
    return this.api<App>("GET", `/api/v1/apps/${encodeURIComponent(id)}`);
  }

  /** POST /api/v1/manifests as the operator. */
  publishManifest(manifest: unknown): Promise<ManifestSummary> {
    return this.api<ManifestSummary>("POST", "/api/v1/manifests", manifest);
  }

  /** POST /api/v1/apps/{app}/events as the operator. */
  publishEvent(
    app: string,
    event: string,
    payload: unknown,
  ): Promise<EventReceipt> {
    return this.api<EventReceipt>(
      "POST",
      `/api/v1/apps/${encodeURIComponent(app)}/events`,
      { event, payload },
    );
  }

  /** POST /api/v1/apps/{app}/sync: lists an MCP app's tools now (ADR-0025 §8). */
  sync(app: string): Promise<McpSync> {
    return this.api<McpSync>(
      "POST",
      `/api/v1/apps/${encodeURIComponent(app)}/sync`,
    );
  }

  /** GET /api/v1/events/{id}: the event, its deliveries and their attempts. */
  event(id: string): Promise<EventDetail> {
    return this.api<EventDetail>(
      "GET",
      `/api/v1/events/${encodeURIComponent(id)}`,
    );
  }

  /** GET /api/v1/events?<query>: a page of events, newest first. */
  events(query = ""): Promise<EventPage> {
    return this.api<EventPage>("GET", `/api/v1/events${query}`);
  }

  /** GET /api/v1/rules/state: each active rule, running or paused. */
  ruleStates(): Promise<RuleStates> {
    return this.api<RuleStates>("GET", "/api/v1/rules/state");
  }

  /** GET /api/v1/traffic: each app's and rule's calls and failing calls. */
  traffic(): Promise<Traffic> {
    return this.api<Traffic>("GET", "/api/v1/traffic");
  }

  /**
   * GET /api/v1/audit: the newest page of the audit log, oldest last
   * (ADR-0019 §6).
   */
  audit(query = ""): Promise<AuditPage> {
    return this.api<AuditPage>("GET", `/api/v1/audit${query}`);
  }

  /** GET /api/v1/tokens: every app and CI token, with its serverCredential. */
  tokens(): Promise<TokenList> {
    return this.api<TokenList>("GET", "/api/v1/tokens");
  }

  /**
   * PUT /api/v1/tokens/{id}/server-credential: the bearer token the hub
   * presents to the MCP server the token serves (ADR-0030 §7).
   */
  setServerCredential(id: string, bearer: string): Promise<McpSync> {
    return this.api<McpSync>(
      "PUT",
      `/api/v1/tokens/${encodeURIComponent(id)}/server-credential`,
      { bearer },
    );
  }

  /**
   * POST /api/v1/tokens/{id}/consents: an OAuth sign-in for the MCP server
   * the token serves (ADR-0034 §7).
   */
  startConsent(id: string): Promise<Consent> {
    return this.api<Consent>(
      "POST",
      `/api/v1/tokens/${encodeURIComponent(id)}/consents`,
    );
  }

  /** GET /api/v1/consents/{id}: how a sign-in stands. */
  consent(id: string): Promise<Consent> {
    return this.api<Consent>(
      "GET",
      `/api/v1/consents/${encodeURIComponent(id)}`,
    );
  }

  /**
   * Invites an address as the operator and accepts as that person, as the
   * invite's link does in a browser: the link's fragment is the bearer token
   * of POST /api/v1/invites/accept. It returns their member token, which
   * works wherever the operator token does, within their role.
   */
  async joinAs(email: string, role: Role, name: string): Promise<string> {
    const invite = await this.api<InviteCreated>("POST", "/api/v1/invites", {
      email,
      role,
    });
    const secret = invite.link.split("#")[1] ?? "";
    const res = await fetch(`${this.url}/api/v1/invites/accept`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      throw new Error(
        `accept ${email}: ${String(res.status)} ${await res.text()}`,
      );
    }
    return ((await res.json()) as InviteAccepted).secret;
  }

  /** DELETE /api/v1/tokens/{id}: revokes an app or CI token. */
  async revokeToken(id: string): Promise<void> {
    await this.raw("DELETE", `/api/v1/tokens/${encodeURIComponent(id)}`);
  }

  /** GET path as the operator, as text, such as the audit export's CSV. */
  async text(path: string): Promise<string> {
    return (await this.raw("GET", path)).text();
  }

  /**
   * Sends a request with token, or the operator's, whatever its answer:
   * for the routes a test expects to refuse it.
   */
  request(
    method: string,
    path: string,
    options: {
      readonly token?: string;
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
    } = {},
  ): Promise<Response> {
    const { token = this.operatorToken, body, headers = {} } = options;
    return fetch(`${this.url}${path}`, {
      method,
      headers: {
        ...(token === "" ? {} : { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { "Content-Type": "application/json" }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  /** Calls the API with the operator token, and fails unless it's a 2xx. */
  private async api<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    return (await (await this.raw(method, path, body)).json()) as T;
  }

  private async raw(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const res = await fetch(`${this.url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.operatorToken}`,
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      throw new Error(
        `${method} ${path}: ${String(res.status)} ${await res.text()}`,
      );
    }
    return res;
  }
}
