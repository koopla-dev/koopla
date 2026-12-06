// Generated from hub-api.schema.json by scripts/types.ts. Do not edit:
// change the schema and run `pnpm --filter @koopla/spec generate`.

/**
 * An RFC 3339 time in UTC with milliseconds.
 */
export type Timestamp = string;
/**
 * A collection whose list endpoint changed. It is the first segment of the matching client query keys. Clients ignore topics they don't know.
 */
export type Topic = "apps";
/**
 * The JSON object in one data: line of GET /api/v1/stream. Clients ignore types they don't know.
 */
export type StreamMessage = HubMessage | InvalidateMessage;

/**
 * One published version of an app's manifest, without the document.
 */
export interface ManifestSummary {
  app: string;
  version: string;
  /**
   * The SHA-256 of the canonical manifest.
   */
  digest: string;
  publishedAt: Timestamp;
  /**
   * How many actions the manifest declares.
   */
  actions: number;
  /**
   * How many events the manifest declares.
   */
  events: number;
}
/**
 * One published version of an app's manifest, with the document as it is stored.
 */
export interface ManifestDetail {
  app: string;
  version: string;
  /**
   * The SHA-256 of the canonical manifest.
   */
  digest: string;
  publishedAt: Timestamp;
  /**
   * How many actions the manifest declares.
   */
  actions: number;
  /**
   * How many events the manifest declares.
   */
  events: number;
  /**
   * The canonical manifest, which passed manifest.schema.json when it was published.
   */
  manifest: {
    [k: string]: unknown;
  };
}
/**
 * GET /api/v1/apps/{app}/manifests: every version, highest precedence first, then newest first.
 */
export interface ManifestList {
  manifests: ManifestSummary[];
}
/**
 * An app the hub has seen publish a manifest. current is the version it published last.
 */
export interface App {
  app: string;
  /**
   * How the hub reaches the app, from its current manifest.
   */
  transport: {
    kind: "http" | "websocket" | "mcp";
    url?: string;
  };
  /**
   * Whether the app is reachable: online until 90 seconds after its lastSeenAt, its last publish or heartbeat.
   */
  presence: {
    status: "online" | "offline";
    lastSeenAt: Timestamp;
  };
  current: ManifestSummary;
}
/**
 * GET /api/v1/apps: every app, ordered by id.
 */
export interface AppList {
  apps: App[];
}
/**
 * An RFC 9457 problem details object. Clients branch on code, never on the text.
 */
export interface Problem {
  type: string;
  title: string;
  status: number;
  detail: string;
  /**
   * The stable error code, such as app_not_found.
   */
  code: string;
  app?: string;
  version?: string;
  /**
   * The checker's problems, for manifest_invalid.
   *
   * @minItems 1
   */
  problems?: {
    code: string;
    at: string;
    message: string;
  }[];
}
/**
 * One of the hub's health checks. A failing check has a detail for people (the full error is in the hub's log) and the since time of its first failure in this run of failures.
 */
export interface HealthCheck {
  /**
   * The check, such as store.
   */
  name: string;
  status: "ok" | "failing";
  detail?: string;
  since?: Timestamp;
}
/**
 * GET /api/v1/hub: the hub's name, version and health.
 */
export interface Hub {
  /**
   * The hub's name: its --name flag, or the machine's host name.
   */
  name: string;
  /**
   * The hub binary's version, dev in local builds.
   */
  version: string;
  health: {
    /**
     * ok when every check passes, degraded when any fails.
     */
    status: "ok" | "degraded";
    checks: HealthCheck[];
  };
}
/**
 * One public key the hub signs its calls to apps with (README §7).
 */
export interface CallKey {
  /**
   * whpk_ and the base64 of the 32-byte Ed25519 public key, as Standard Webhooks writes it.
   */
  publicKey: string;
  createdAt: Timestamp;
}
/**
 * GET /api/v1/call-keys: the keys the hub signs its calls with, newest first. Any app token or the operator may read them. A call verifies with any of them.
 */
export interface CallKeyList {
  /**
   * @minItems 1
   */
  keys: CallKey[];
}
/**
 * Sent first on every connection, and again whenever the hub's health changes. A client refetches everything it shows when it arrives.
 */
export interface HubMessage {
  type: "hub";
  hub: Hub;
}
/**
 * Sent after a change commits that alters what a list endpoint returns.
 */
export interface InvalidateMessage {
  type: "invalidate";
  /**
   * @minItems 1
   */
  topics: Topic[];
}
