// A fake hub for the SDK's tests (ADR-0011 §10): an HTTP server on a free
// port with the four endpoints the SDK calls, a key that signs calls the way
// the hub does, and the socket route websocket apps open (ADR-0031 §2).
import { sign } from "@koopla/spec/callsig";
import type { CallKeyList, ManifestSummary, Problem } from "@koopla/spec/types";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

/** One request the fake hub received. */
export interface Received {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly contentType: string | undefined;
  readonly body: unknown;
}

/** How the fake hub answers one endpoint. */
export type Answer =
  | { readonly status: number; readonly body?: unknown; readonly raw?: string }
  | "hang";

export type Endpoint = "manifests" | "call-keys" | "heartbeat" | "events";

/** A key pair in Standard Webhooks' text form. */
export interface KeyPair {
  readonly secretKey: string;
  readonly publicKey: string;
}

export async function newKeyPair(): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as import("node:crypto").webcrypto.CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  );
  return {
    secretKey: `whsk_${Buffer.from(pkcs8.slice(-32)).toString("base64")}`,
    publicKey: `whpk_${Buffer.from(raw).toString("base64")}`,
  };
}

export interface CallOptions {
  readonly id?: string;
  readonly attempt?: number;
  readonly rule?: string;
  readonly event?: string;
  /** Seconds since the epoch. Default: now. */
  readonly timestamp?: number;
  /** The app id the call is signed for. Default: the request's app. */
  readonly endpoint?: string;
  /** Signs with this secret key instead of the hub's. */
  readonly secretKey?: string;
  readonly url?: string;
  readonly signal?: AbortSignal;
}

/** One handshake on the socket route, accepted or not. */
export interface Upgrade {
  readonly path: string;
  readonly authorization: string | undefined;
  readonly protocols: readonly string[];
}

/** How the hub closes a connection it accepted. */
export interface Close {
  readonly code: number;
  readonly reason: string;
}

/** An open connection from a websocket app, as the hub sees it. */
export class FakeSocket {
  /** Every frame the app sent, parsed, pings included. */
  readonly frames: unknown[] = [];
  /** Resolves when the connection closes, from either side. */
  readonly closed: Promise<Close>;
  private readonly waiting: ((frame: unknown) => void)[] = [];

  constructor(
    readonly path: string,
    private readonly ws: WebSocket,
    private readonly answerPings: () => boolean,
  ) {
    this.closed = new Promise((resolve) => {
      ws.on("close", (code, reason) => {
        resolve({ code, reason: reason.toString("utf8") });
      });
    });
    ws.on("message", (data) => {
      const frame = JSON.parse((data as Buffer).toString("utf8")) as unknown;
      this.frames.push(frame);
      const message = frame as { id?: unknown; method?: unknown };
      if (message.method === "ping") {
        if (this.answerPings()) {
          ws.send(
            JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }),
          );
        }
        return;
      }
      this.waiting.shift()?.(frame);
    });
  }

  /** The frames that aren't pings: the app's answers. */
  answers(): unknown[] {
    return this.frames.filter(
      (f) => (f as { method?: unknown }).method !== "ping",
    );
  }

  /** The app's pings. */
  pings(): unknown[] {
    return this.frames.filter(
      (f) => (f as { method?: unknown }).method === "ping",
    );
  }

  /** Sends a text frame, and resolves with the next answer that isn't a ping. */
  send(text: string): Promise<unknown> {
    const next = new Promise<unknown>((resolve) => {
      this.waiting.push(resolve);
    });
    this.ws.send(text);
    return next;
  }

  /** Sends a text frame and expects nothing back. */
  sendOnly(data: string | Buffer): void {
    this.ws.send(data);
  }

  /** Closes the connection as the hub would, with a code. */
  close(code: number, reason = ""): void {
    this.ws.close(code, reason);
  }

  /** Drops the connection without a close frame, as a lost network does. */
  drop(): void {
    this.ws.terminate();
  }
}

export class FakeHub {
  readonly received: Received[] = [];
  readonly answers = new Map<Endpoint, Answer>();
  /** The keys GET /api/v1/call-keys lists. */
  publicKeys: string[];
  /** Every handshake on the socket route, in order. */
  readonly upgrades: Upgrade[] = [];
  /** Every connection the hub accepted, in order. */
  readonly sockets: FakeSocket[] = [];
  /** The status a handshake is refused with, or undefined to accept it. */
  refuseUpgrades: number | undefined;
  /** Whether the hub answers the apps' pings. */
  answerPings = true;
  private readonly socketWaiters: ((socket: FakeSocket) => void)[] = [];

  private constructor(
    readonly url: string,
    readonly keys: KeyPair,
    private readonly server: ReturnType<typeof createServer>,
    private readonly wss: WebSocketServer,
  ) {
    this.publicKeys = [keys.publicKey];
  }

  static async start(): Promise<FakeHub> {
    const keys = await newKeyPair();
    // The server exists before the hub that answers its requests.
    const ref: { hub?: FakeHub } = {};
    const server = createServer((req, res) => {
      void ref.hub?.handle(req, res);
    });
    const wss = new WebSocketServer({ noServer: true });
    server.on("upgrade", (req, socket: Socket, head) => {
      ref.hub?.upgrade(req, socket, head);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    const hub = new FakeHub(
      `http://127.0.0.1:${String(port)}`,
      keys,
      server,
      wss,
    );
    ref.hub = hub;
    return hub;
  }

  /** Resolves with the next connection the hub accepts. */
  nextSocket(): Promise<FakeSocket> {
    return new Promise((resolve) => {
      this.socketWaiters.push(resolve);
    });
  }

  async stop(): Promise<void> {
    for (const client of this.wss.clients) {
      client.terminate();
    }
    this.wss.close();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  /** The requests to one endpoint, in order. */
  requests(endpoint: Endpoint): Received[] {
    return this.received.filter(
      (r) => endpointOf(r.method, r.path) === endpoint,
    );
  }

  /** The endpoints the SDK called, in order. */
  sequence(): (Endpoint | undefined)[] {
    return this.received.map((r) => endpointOf(r.method, r.path));
  }

  /** Signs a JSON-RPC body for app, as the hub sends a call. */
  async signedRequest(
    app: string,
    body: string | Uint8Array,
    options: CallOptions = {},
  ): Promise<Request> {
    const id = options.id ?? "call_8f2k1";
    const headers = await sign({
      secretKey: options.secretKey ?? this.keys.secretKey,
      endpoint: options.endpoint ?? app,
      id,
      timestamp: options.timestamp ?? Math.floor(Date.now() / 1000),
      body,
    });
    return new Request(options.url ?? "https://shop.example/koopla", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  }

  /** Builds and signs a call of action with params. */
  call(
    app: string,
    action: string,
    params: unknown,
    options: CallOptions = {},
  ): Promise<Request> {
    const meta: Record<string, unknown> = { attempt: options.attempt ?? 1 };
    if (options.rule !== undefined) meta["rule"] = options.rule;
    if (options.event !== undefined) meta["event"] = options.event;
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: options.id ?? "call_8f2k1",
      method: action,
      params,
      meta,
    });
    return this.signedRequest(app, body, options);
  }

  private upgrade(req: IncomingMessage, socket: Socket, head: Buffer): void {
    const path = req.url ?? "";
    const protocols = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p !== "");
    this.upgrades.push({
      path,
      authorization: req.headers.authorization,
      protocols,
    });
    if (
      this.refuseUpgrades !== undefined ||
      !/^\/api\/v1\/apps\/[^/]+\/socket$/.test(path)
    ) {
      const status = this.refuseUpgrades ?? 404;
      // A problem, as the hub refuses an upgrade before upgrading.
      const body = JSON.stringify(problem(status, "unauthenticated"));
      socket.end(
        `HTTP/1.1 ${String(status)} Refused\r\nConnection: close\r\n` +
          `Content-Type: application/problem+json\r\n` +
          `Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`,
        () => socket.destroy(),
      );
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const accepted = new FakeSocket(path, ws, () => this.answerPings);
      this.sockets.push(accepted);
      this.socketWaiters.shift()?.(accepted);
    });
  }

  private async handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    const method = req.method ?? "";
    const path = req.url ?? "";
    this.received.push({
      method,
      path,
      authorization: req.headers.authorization,
      contentType: req.headers["content-type"],
      body: text === "" ? undefined : (JSON.parse(text) as unknown),
    });

    const endpoint = endpointOf(method, path);
    const answer =
      (endpoint && this.answers.get(endpoint)) ?? this.defaultAnswer(endpoint);
    if (answer === "hang") {
      return; // never answers; stop() closes the connection
    }
    const raw =
      answer.raw ??
      (answer.body === undefined ? "" : JSON.stringify(answer.body));
    res.statusCode = answer.status;
    if (raw !== "") {
      res.setHeader(
        "content-type",
        answer.status >= 400 ? "application/problem+json" : "application/json",
      );
    }
    res.end(raw);
  }

  private defaultAnswer(endpoint: Endpoint | undefined): Answer {
    switch (endpoint) {
      case "manifests":
        return { status: 201, body: summary(this.lastManifest()) };
      case "call-keys":
        return {
          status: 200,
          body: {
            keys: this.publicKeys.map((publicKey) => ({
              publicKey,
              createdAt: "2026-12-06T12:00:00.000Z",
            })),
          } satisfies CallKeyList,
        };
      case "heartbeat":
        return { status: 204 };
      case "events":
        return {
          status: 202,
          body: {
            id: "evt_01M95W1M3YKGZ538QGFD6HHSN1",
            receivedAt: "2026-12-06T14:27:37.214Z",
          },
        };
      case undefined:
        return { status: 404, body: problem(404, "not_found") };
    }
  }

  private lastManifest(): Record<string, unknown> {
    const last = this.requests("manifests").at(-1);
    return (last?.body ?? {}) as Record<string, unknown>;
  }
}

function endpointOf(method: string, path: string): Endpoint | undefined {
  if (method === "POST" && path === "/api/v1/manifests") return "manifests";
  if (method === "GET" && path === "/api/v1/call-keys") return "call-keys";
  if (method === "POST" && /^\/api\/v1\/apps\/[^/]+\/heartbeat$/.test(path)) {
    return "heartbeat";
  }
  if (method === "POST" && /^\/api\/v1\/apps\/[^/]+\/events$/.test(path)) {
    return "events";
  }
  return undefined;
}

function summary(manifest: Record<string, unknown>): ManifestSummary {
  const count = (member: string): number =>
    Object.keys(manifest[member] ?? {}).length;
  return {
    app: String(manifest["app"]),
    version: String(manifest["version"]),
    digest: `sha256:${"0".repeat(64)}`,
    publishedAt: "2026-12-06T12:00:00.000Z",
    actions: count("actions"),
    events: count("events"),
  };
}

/** An RFC 9457 problem as the hub writes it. */
export function problem(
  status: number,
  code: string,
  extra: Partial<Problem> & Record<string, unknown> = {},
): Problem {
  return {
    type: `https://koopla.dev/docs/errors/${code.replaceAll("_", "-")}`,
    title: code,
    status,
    detail: `the hub says ${code}`,
    code,
    ...extra,
  };
}
