// Generated from hub-api.schema.json by scripts/types.ts. Do not edit:
// change the schema and run `pnpm --filter @koopla/spec generate`.

/**
 * An RFC 3339 time in UTC with milliseconds.
 */
export type Timestamp = string;
/**
 * The scopes a token or pairing code grants, sorted and without duplicates. Each is area:verb, or area:verb:app for one that names another app.
 *
 * @minItems 1
 */
export type Scopes = string[];
/**
 * A collection whose list endpoint changed. It is the first segment of the matching client query keys. Clients ignore topics they don't know.
 */
export type Topic = "apps" | "rules" | "tokens" | "pairing-codes";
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
   * The id of the event the hub recorded, for event_invalid.
   */
  id?: string;
  /**
   * The active revision of the rule set, for rules_changed.
   */
  revision?: number;
  /**
   * The checker's problems, for manifest_invalid, event_invalid and rules_invalid. Each code is in README §9's table or ADR-0004 §1.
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
 * POST /api/v1/apps/{app}/events: the event is stored, with its deliveries.
 */
export interface EventReceipt {
  /**
   * evt_ and a ULID, which sorts by time.
   */
  id: string;
  receivedAt: Timestamp;
}
/**
 * The body of POST /api/v1/rules/plan and PUT /api/v1/rules: every rule in the repo. A rule the set leaves out is removed.
 */
export interface RuleSetRequest {
  /**
   * What the CLI applies from, such as main@4f2a91c.
   */
  commit?: string;
  /**
   * The revision the plan was made against: 0, or left out, when the hub has no rules. PUT applies only while it is still the active one, and plan ignores it.
   */
  basedOn?: number;
  rules: {
    /**
     * The rule file's path in the repo.
     */
    source: string;
    /**
     * The rule, which follows rule.schema.json. The hub checks it, and its problems point under /rules/<i>/rule.
     */
    rule: {
      [k: string]: unknown;
    };
  }[];
}
/**
 * POST /api/v1/rules/plan and PUT /api/v1/rules: how the set compares with the active one. A PUT adds revision and appliedAt.
 */
export interface RulePlan {
  /**
   * The active revision the plan was made against.
   */
  basedOn: number;
  /**
   * The active revision after the apply: basedOn when the set changed nothing.
   */
  revision?: number;
  /**
   * When the active revision was applied; null when the hub has no rules.
   */
  appliedAt?: Timestamp | null;
  /**
   * Ordered by id.
   */
  rules: PlannedRule[];
}
/**
 * One rule of a plan. A removed rule has only rule and change.
 */
export interface PlannedRule {
  rule: string;
  change: "added" | "changed" | "removed" | "unchanged";
  /**
   * The event's app and the manifest version checked against, such as shop@4.0.1.
   */
  from?: string;
  /**
   * The action's app and the manifest version checked against, such as invoicer@1.2.0.
   */
  to?: string;
  /**
   * The mapped fields, sorted.
   */
  fields?: string[];
  /**
   * The fields whose type couldn't be checked (README §9).
   */
  unchecked?: string[];
}
/**
 * GET /api/v1/rules: the active rule set. Revision 0, with appliedAt null and no rules, when nothing was applied.
 */
export interface RuleSet {
  revision: number;
  appliedAt: Timestamp | null;
  commit: string;
  /**
   * Ordered by id.
   */
  rules: ActiveRule[];
}
/**
 * One rule of the active set.
 */
export interface ActiveRule {
  rule: string;
  on: string;
  call: string;
  source: string;
  /**
   * The SHA-256 of the canonical rule.
   */
  digest: string;
  /**
   * The rule document, in canonical form.
   */
  definition: {
    [k: string]: unknown;
  };
}
/**
 * An app's token, as GET /api/v1/tokens lists it. The secret itself is never shown again after pairing: prefix is its kind and first 4 hex characters.
 */
export interface Token {
  id: string;
  /**
   * The app the token acts for.
   */
  app: string;
  /**
   * The secret's kind prefix and its first 4 hex characters, such as kpl_live_3f9a.
   */
  prefix: string;
  scopes: Scopes;
  createdAt: Timestamp;
  /**
   * When the token last authenticated a request, to the minute; null until it has.
   */
  lastUsedAt: Timestamp | null;
}
/**
 * GET /api/v1/tokens: the active app tokens, ordered by app id, newest first within an app. Revoked tokens are never listed.
 */
export interface TokenList {
  tokens: Token[];
}
/**
 * POST /api/v1/pairing-codes and GET /api/v1/pairing-codes/{id}: a one-time code an app exchanges for its token. It expires 10 minutes after createdAt and works once. code is set only in the response that creates it. A used code names the app it paired and the token it created.
 */
export interface PairingCode {
  id: string;
  /**
   * The code itself, such as KPL-7Q4-M2X.
   */
  code?: string;
  scopes: Scopes;
  createdAt: Timestamp;
  expiresAt: Timestamp;
  /**
   * On the hub's clock when it answered. A used code stays used after it expires.
   */
  status: "active" | "used" | "expired";
  usedAt?: Timestamp;
  app?: string;
  tokenId?: string;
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
