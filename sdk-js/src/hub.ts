/**
 * The hub's API as the SDK uses it: publish the manifest, read the call keys,
 * send heartbeats, publish events (ADR-0011 §4, §6), and where a websocket
 * app opens its connection (ADR-0031 §2). The hub's problems become typed
 * errors by their code (§7).
 *
 * @module
 */
import type { EventReceipt, Problem as HubProblem } from "@koopla/spec/types";
import {
  ForbiddenError,
  HubError,
  HubUnreachableError,
  type KooplaError,
  ManifestInvalidError,
  PayloadInvalidError,
  type Problem,
  UnauthenticatedError,
  VersionConflictError,
} from "./errors.js";

/**
 * The hub's answer to a published event: the id it gave the event and when it
 * received it (ADR-0010 §2).
 */
export type { EventReceipt };

/** How long any request to the hub may take. */
export const requestTimeoutMs = 10_000;

export interface HubClientOptions {
  readonly hub: URL;
  readonly token: string;
  /** The hub is the default address, so errors name KOOPLA_HUB. */
  readonly hubFromDefault: boolean;
}

export class HubClient {
  private readonly name: string;

  constructor(private readonly options: HubClientOptions) {
    this.name = options.hub.href.replace(/\/$/, "");
  }

  /** The app's token, which a websocket app's handshake sends too. */
  get token(): string {
    return this.options.token;
  }

  /** POST /api/v1/manifests. 200 and 201 both succeed. */
  async publishManifest(doc: unknown): Promise<void> {
    await this.request("POST", "/api/v1/manifests", doc);
  }

  /** GET /api/v1/call-keys: the public keys the hub signs calls with. */
  async callKeys(): Promise<string[]> {
    const body = await this.request("GET", "/api/v1/call-keys");
    const keys = isObject(body) ? body["keys"] : undefined;
    if (
      !Array.isArray(keys) ||
      !keys.every((k) => isObject(k) && typeof k["publicKey"] === "string")
    ) {
      throw this.unreachable(200, "its call keys aren't the expected JSON");
    }
    return (keys as { publicKey: string }[]).map((k) => k.publicKey);
  }

  /** POST /api/v1/apps/{app}/heartbeat. */
  async heartbeat(app: string): Promise<void> {
    await this.request(
      "POST",
      `/api/v1/apps/${encodeURIComponent(app)}/heartbeat`,
      {},
    );
  }

  /**
   * Where a websocket app opens its connection: GET
   * /api/v1/apps/{app}/socket, ws: for an http: hub and wss: for https:.
   */
  socketURL(app: string): URL {
    const url = new URL(
      `/api/v1/apps/${encodeURIComponent(app)}/socket`,
      this.options.hub,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url;
  }

  /** POST /api/v1/apps/{app}/events. */
  async publishEvent(
    app: string,
    event: string,
    payload: unknown,
  ): Promise<EventReceipt> {
    const body = await this.request(
      "POST",
      `/api/v1/apps/${encodeURIComponent(app)}/events`,
      { event, payload },
      event,
    );
    if (
      !isObject(body) ||
      typeof body["id"] !== "string" ||
      typeof body["receivedAt"] !== "string"
    ) {
      throw this.unreachable(202, "its receipt isn't the expected JSON");
    }
    return { id: body["id"], receivedAt: body["receivedAt"] };
  }

  /**
   * Sends one request and returns its parsed JSON body, or undefined for an
   * empty one. Every failure is a KooplaError.
   */
  private async request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    event?: string,
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, requestTimeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await fetch(new URL(path, this.options.hub), {
        method,
        headers: {
          authorization: `Bearer ${this.options.token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
        redirect: "error",
      });
      text = await response.text();
    } catch (error) {
      throw controller.signal.aborted
        ? this.unreachable(
            undefined,
            `it didn't answer within ${String(requestTimeoutMs / 1000)} seconds`,
          )
        : this.unreachable(undefined, "the connection failed", error);
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 500) {
      throw this.unreachable(
        response.status,
        `it answered ${String(response.status)}`,
      );
    }
    const parsed = parseJSON(text);
    if (response.ok) {
      if (text !== "" && parsed === undefined) {
        throw this.unreachable(response.status, "its answer isn't JSON");
      }
      return parsed;
    }
    if (!isProblem(parsed)) {
      throw this.unreachable(
        response.status,
        `it answered ${String(response.status)} without a problem`,
      );
    }
    throw problemError(response.status, parsed, event);
  }

  /** The error for a hub that didn't answer as its API does. */
  unreachable(
    status: number | undefined,
    why: string,
    cause?: unknown,
  ): HubUnreachableError {
    const hint = this.options.hubFromDefault
      ? " Set KOOPLA_HUB to your hub's URL."
      : "";
    return new HubUnreachableError(
      this.name,
      status,
      `Can't reach the hub at ${this.name}: ${why}.${hint}`,
      cause === undefined ? undefined : { cause },
    );
  }
}

/** Maps a problem to its error by code, never by status (ADR-0011 §7). */
function problemError(
  status: number,
  problem: HubProblem,
  event: string | undefined,
): KooplaError {
  const problems = (problem.problems ?? []) as Problem[];
  switch (problem.code) {
    case "unauthenticated":
      return new UnauthenticatedError();
    case "forbidden":
      return new ForbiddenError(problem.scope, problem.detail);
    case "version_conflict":
      return new VersionConflictError(problem.app ?? "", problem.version ?? "");
    case "manifest_invalid":
      return new ManifestInvalidError(problems);
    case "event_invalid":
      if (event !== undefined) {
        return new PayloadInvalidError(event, problems, problem.id);
      }
      return new HubError(status, problem);
    default:
      return new HubError(status, problem);
  }
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProblem(value: unknown): value is HubProblem {
  return (
    isObject(value) &&
    typeof value["code"] === "string" &&
    typeof value["detail"] === "string"
  );
}
