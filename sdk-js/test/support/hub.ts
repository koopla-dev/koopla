// A fake hub for the SDK's tests (ADR-0011 §10): an HTTP server on a free
// port with the four endpoints the SDK calls, and a key that signs calls the
// way the hub does.
import { sign } from "@koopla/spec/callsig";
import type { CallKeyList, ManifestSummary, Problem } from "@koopla/spec/types";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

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

export class FakeHub {
  readonly received: Received[] = [];
  readonly answers = new Map<Endpoint, Answer>();
  /** The keys GET /api/v1/call-keys lists. */
  publicKeys: string[];

  private constructor(
    readonly url: string,
    readonly keys: KeyPair,
    private readonly server: ReturnType<typeof createServer>,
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
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    const hub = new FakeHub(`http://127.0.0.1:${String(port)}`, keys, server);
    ref.hub = hub;
    return hub;
  }

  async stop(): Promise<void> {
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
