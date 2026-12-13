// Generated from hub-api.schema.json by scripts/types.ts. Do not edit:
// change the schema and run `pnpm --filter @koopla/spec generate`.

/**
 * An RFC 3339 time in UTC with milliseconds.
 */
export type Timestamp = string;
/**
 * The checker's problems, for manifest_invalid, event_invalid, rules_invalid, rule_incompatible, query_invalid, webhook_invalid, token_request_invalid, replay_invalid, pairing_request_invalid, server_credential_invalid, members_invalid, settings_invalid and notifications_invalid. Each code is in README §9's table or ADR-0004 §1, or is one of the hub's own: rule_duplicate, rule_mismatch and draft_unchanged.
 *
 * @minItems 1
 */
export type Problems = CheckProblem[];
/**
 * What a person may do on the hub, lowest first: viewer reads; editor changes how apps work together; owner runs the hub (ADR-0038 §4).
 */
export type Role = "viewer" | "editor" | "owner";
/**
 * An event's status, derived from whether it broke its contract and from its deliveries; the worst delivery decides. failed: it broke its contract or a delivery failed. paused: a delivery waits for its rule to resume (ADR-0022 §6). retrying: a delivery waits for or is making a second or later attempt. pending: a delivery waits for or is making its first. unmatched: it matched no rule. delivered: every delivery was delivered.
 */
export type EventStatus =
  "failed" | "paused" | "retrying" | "pending" | "unmatched" | "delivered";
/**
 * How an attempt ended (README §7).
 */
export type CallOutcome =
  | "ok"
  | "app_error"
  | "output_invalid"
  | "bad_response"
  | "timeout"
  | "interrupted"
  | "unreachable"
  | "input_invalid"
  | "refused";
/**
 * One rule an event matched: the call the rule makes for it, with its attempts.
 */
export type DeliverySummary = {
  rule: string;
  /**
   * The call's id, the same on every attempt.
   */
  call: string;
  /**
   * The called app.
   */
  app: string;
  action: string;
  /**
   * The stored state. Retrying is pending or sending past the first attempt (EventStatus). paused waits for its rule to resume, and spends no attempts.
   */
  state: "pending" | "paused" | "sending" | "delivered" | "failed";
  /**
   * How many attempts have been claimed: 0 before the first. While sending, the number of the attempt in flight. After a replay it keeps counting, and the attempts of the replay's run are attempts − replay.base.
   */
  attempts: number;
  /**
   * The retry.attempts of the rule revision it came from, 5 when the rule leaves it out.
   */
  maxAttempts: number;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  dueAt?: string;
  /**
   * Why the delivery failed. Set exactly when the state is failed. rule_removed: its rule was removed while it was paused.
   */
  reason?:
    | "mapping_error"
    | "not_retryable"
    | "attempts_exhausted"
    | "outcome_unknown"
    | "expired"
    | "rule_removed";
  /**
   * The newest recorded attempt, or null before one is recorded.
   */
  last: AttemptSummary | null;
  /**
   * The delivery's latest replay, or null when it was never replayed (ADR-0024 §9).
   */
  replay: DeliveryReplay | null;
};
/**
 * rpl_ and a ULID.
 */
export type ReplayID = string;
/**
 * Who made a change: the operator (the Audit page's People), a member, an app, the hub itself, or a link to a local hub, for its own lifecycle (ADR-0035 §12).
 */
export type AuditActor = "operator" | "member" | "app" | "hub" | "link";
/**
 * Which rules a replay runs with: original, the revision each call was made by, with its stored input; current, the active rule with the same id, whose map runs again on the event's payload.
 */
export type ReplayAgainst = "original" | "current";
/**
 * A DeliverySummary with the input it sends, or the map's problems when the map failed (reason mapping_error), and every recorded attempt.
 */
export type DeliveryDetail = {
  rule: string;
  /**
   * The call's id, the same on every attempt.
   */
  call: string;
  /**
   * The called app.
   */
  app: string;
  action: string;
  /**
   * The stored state. Retrying is pending or sending past the first attempt (EventStatus). paused waits for its rule to resume, and spends no attempts.
   */
  state: "pending" | "paused" | "sending" | "delivered" | "failed";
  /**
   * How many attempts have been claimed: 0 before the first. While sending, the number of the attempt in flight. After a replay it keeps counting, and the attempts of the replay's run are attempts − replay.base.
   */
  attempts: number;
  /**
   * The retry.attempts of the rule revision it came from, 5 when the rule leaves it out.
   */
  maxAttempts: number;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  dueAt?: string;
  /**
   * Why the delivery failed. Set exactly when the state is failed. rule_removed: its rule was removed while it was paused.
   */
  reason?:
    | "mapping_error"
    | "not_retryable"
    | "attempts_exhausted"
    | "outcome_unknown"
    | "expired"
    | "rule_removed";
  /**
   * The newest recorded attempt, or null before one is recorded.
   */
  last: AttemptSummary | null;
  /**
   * The delivery's latest replay, or null when it was never replayed (ADR-0024 §9).
   */
  replay: DeliveryReplay | null;
  /**
   * The input the rule's map made. Left out when the map failed, and while a paused or released delivery waits to be mapped again (ADR-0022 §6).
   */
  input?: {
    [k: string]: unknown;
  };
  problems?: Problems;
  /**
   * Every recorded attempt, oldest first. Empty once the records are past retention.
   */
  calls: CallAttempt[];
};
/**
 * The checker's problems, for manifest_invalid, event_invalid, rules_invalid, rule_incompatible, query_invalid, webhook_invalid, token_request_invalid, replay_invalid, pairing_request_invalid, server_credential_invalid, members_invalid, settings_invalid and notifications_invalid. Each code is in README §9's table or ADR-0004 §1, or is one of the hub's own: rule_duplicate, rule_mismatch and draft_unchanged.
 *
 * @minItems 1
 */
export type Problems1 = CheckProblem[];
/**
 * One rule of a plan. A removed rule has only rule, change, lastRanAt, queued and held. An unchanged paused rule that fails its check has problems in place of from, to, fields and unchecked.
 */
export type PlannedRule = {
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
  fields?: Fields;
  unchecked?: Unchecked;
  /**
   * When the rule last matched an event, across revisions; null if it never did. Set on every rule of the active set: changed, unchanged and removed.
   */
  lastRanAt?: Timestamp | null;
  /**
   * How many of the rule's deliveries are still pending or sending. They go out with the revision they name. Set with lastRanAt.
   */
  queued?: number;
  /**
   * The rule is paused and stays paused after the apply. Set only when true.
   */
  paused?: true;
  /**
   * What keeps the rule paused, set with paused: its contract pauses by app, then its manual pause. A contract pause names the app and the version that broke the rule.
   *
   * @minItems 1
   */
  pausedBy?: {
    /**
     * contract: a new version of app breaks the rule. manual: someone paused it.
     */
    cause: "contract" | "manual";
    app?: string;
    /**
     * The app's version that breaks the rule: the pause's broken.
     */
    version?: string;
  }[];
  /**
   * The apply resumes the rule: it changed, which ends its contract pauses and pins, and no manual pause is left. Set only when true.
   */
  resumes?: true;
  /**
   * How many of the rule's deliveries are paused: released by a resume, failed as rule_removed by a removal. Set with lastRanAt.
   */
  held?: number;
  /**
   * The apps the rule is pinned at, sorted. from and to then name the pinned version checked against.
   *
   * @minItems 1
   */
  pinned?: string[];
  problems?: Problems2;
};
/**
 * The mapped fields, sorted.
 */
export type Fields = string[];
/**
 * The fields whose type couldn't be checked (README §9).
 */
export type Unchecked = string[];
/**
 * The checker's problems, for manifest_invalid, event_invalid, rules_invalid, rule_incompatible, query_invalid, webhook_invalid, token_request_invalid, replay_invalid, pairing_request_invalid, server_credential_invalid, members_invalid, settings_invalid and notifications_invalid. Each code is in README §9's table or ADR-0004 §1, or is one of the hub's own: rule_duplicate, rule_mismatch and draft_unchanged.
 *
 * @minItems 1
 */
export type Problems2 = CheckProblem[];
export type RulePreviewRequest = {
  [k: string]: unknown;
};
/**
 * A sample of an event's payload, built from its schema (ADR-0010 §5): every field with one item in each array, every field with two, or only the required fields.
 */
export type RuleSample = "one" | "two" | "least";
/**
 * The scopes a token or pairing code grants, sorted and without duplicates. Each is area:verb, or area:verb:app for one that names another app.
 *
 * @minItems 1
 */
export type Scopes = string[];
/**
 * An OAuth error code as RFC 6749 §4.1.2.1 allows it, such as invalid_scope: at most 64 visible ASCII characters, spaces, but no " or \.
 */
export type OAuthErrorCode = string;
/**
 * A pairing code in its canonical form, such as KPL-7Q4-M2X: KPL and two groups of 3 characters from an alphabet without 0, 1, I, L and O.
 */
export type PairingCodeText = string;
/**
 * The request of POST /api/v1/pairings: exchanges a pairing code for an app token, and either publishes the app's manifest (ADR-0007 §4) or pairs an MCP server reached over streamable HTTP, whose tools the hub lists and publishes as the app's manifest (ADR-0025 §7). The hub reads code leniently: case, spaces, hyphens and the KPL prefix don't matter.
 */
export type PairingRequest = ManifestPairingRequest | McpPairingRequest;
/**
 * A static bearer token the hub presents to an MCP server as Authorization: Bearer <token> (RFC 6750). 1 to 4,096 visible ASCII characters with no spaces, so no CR or LF can reach a header. Without the Bearer scheme.
 */
export type BearerToken = string;
/**
 * The name a team hub's operator gives a link, which prefixes its apps' ids there: ada in ada-notes (ADR-0035 §3). Lowercase letters and digits, starting with a letter, with no hyphen, so a linked id splits at its first hyphen.
 */
export type LinkName = string;
/**
 * A lowercase hex SHA-256 (README §8, the audit log).
 */
export type AuditHash = string;
/**
 * An absolute http or https URL. Whether the hub may call it is decided when it sends.
 */
export type AuditWebhookURL = string;
/**
 * A collection whose list endpoint changed. It is the first segment of the matching client query keys. Clients ignore topics they don't know.
 */
export type Topic =
  | "apps"
  | "rules"
  | "rule-drafts"
  | "tokens"
  | "pairing-codes"
  | "traffic"
  | "event-stats"
  | "audit"
  | "consents"
  | "members"
  | "settings"
  | "notifications";
/**
 * The JSON object in one data: line of GET /api/v1/stream. Clients ignore types they don't know.
 */
export type StreamMessage = HubMessage | InvalidateMessage | ActivityMessage;
/**
 * How long the hub keeps events and call records.
 */
export type EventRetentionDays = 7 | 30 | 90;
/**
 * What a notification is about. contract_broke: a published version broke at least one active rule, which it paused. rule_failing: a rule went above 5 failed calls in 10 minutes.
 */
export type NotificationKind = "contract_broke" | "rule_failing";
/**
 * This interface was referenced by `GeneratedRoot`'s JSON-Schema
 * via the `definition` "NotificationChannelName".
 */
export type NotificationChannelName = "email" | "slack" | "webhook";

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
 * An app the hub has seen publish a manifest. current is the version it published last, and contract its check against the version before.
 */
export interface App {
  app: string;
  /**
   * The current manifest's group (README §2), as written. Left out when the manifest has none.
   */
  group?: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  firstSeenAt: string;
  /**
   * How the hub reaches the app, from its current manifest.
   */
  transport: {
    kind: "http" | "websocket" | "mcp";
    url?: string;
  };
  /**
   * Whether the app is reachable. An http or mcp app is online until 90 seconds after its lastSeenAt, its last publish or heartbeat. A websocket app is online while it has a connection open to the hub (README §7, Over WebSocket).
   */
  presence: {
    status: "online" | "offline";
    lastSeenAt: Timestamp;
  };
  current: ManifestSummary;
  /**
   * The check of the app's current version against the version it replaced (ADR-0022 §3). Left out until the app has changed version once.
   */
  contract?: {
    /**
     * The current version, which was checked.
     */
    version: string;
    /**
     * The version it was compared with: the one current before it.
     */
    against: string;
    /**
     * How many of the check's findings are breaking, used by a rule or not.
     */
    breaking: number;
    /**
     * The rules this app's contract pauses now, sorted. The Overview's contract state reads it.
     */
    paused: string[];
  };
}
/**
 * GET /api/v1/apps: every app, ordered by id.
 */
export interface AppList {
  apps: App[];
}
/**
 * One app's calls, from the hub's call log. Its lastHour has 12 buckets of 300 seconds.
 */
export interface AppTraffic {
  app: string;
  /**
   * Attempts that started in the last 5 minutes, divided by 5. Not rounded.
   */
  callsPerMinute: number;
  lastHour: Series;
  /**
   * Calls whose latest attempt started in the last 15 minutes and did not end ok. A call counts once.
   */
  failingCalls: number;
  /**
   * The newest of those attempts, or null when failingCalls is 0.
   */
  lastFailure: CallFailure | null;
  /**
   * When the app's newest attempt in the log started, or null when the log, which keeps 7 days, has none.
   */
  lastCallAt: Timestamp | null;
}
/**
 * Attempts counted per bucket over the last hour, oldest first. The last bucket ends at the Traffic body's at.
 */
export interface Series {
  /**
   * How long each bucket is: 60 for the hub, 300 for an app.
   */
  bucketSeconds: number;
  counts: number[];
}
/**
 * The newest failing attempt of an app's calls.
 */
export interface CallFailure {
  action: string;
  /**
   * How the attempt ended: any outcome of README §7 but ok.
   */
  outcome:
    | "app_error"
    | "output_invalid"
    | "bad_response"
    | "timeout"
    | "interrupted"
    | "unreachable"
    | "input_invalid"
    | "refused";
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  at: string;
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
   * The active revision of the rule set, for rules_changed, or the revision the hub doesn't have, for revision_not_found.
   */
  revision?: number;
  /**
   * The scope the request lacks, for forbidden, or the scope the hub doesn't grant, for scope_invalid.
   */
  scope?: string;
  /**
   * The least role that may do what the request asked, for forbidden.
   */
  role?: "viewer" | "editor" | "owner";
  problems?: Problems;
  /**
   * The rule's id, for rule_not_found, pin_app_unused, pin_current, rule_incompatible, draft_stale, draft_not_found and event_mismatch.
   */
  rule?: string;
  /**
   * The active rule's digest, for draft_stale: null when the active set has no rule with that id.
   */
  digest?: string | null;
  /**
   * Why the request failed, for four codes. For mcp_unreachable, why the hub couldn't list the MCP server's tools (ADR-0025 §7, ADR-0030 §6): authorization: the server answered 401 or 403 to a request without a credential; authorization_refused: it answered 401 or 403 to the credential the hub sent. For oauth_unavailable, why the hub can't sign in to the server's authorization server (ADR-0034 §4): no_metadata, metadata_invalid, no_pkce, no_registration, registration_refused or unreachable. For consent_failed, the sign-in's own reason (ADR-0034 §5): denied, refused, token_request_failed, tools_unlisted or expired. For pairing_code_invalid, wrong_kind: the code is a link code sent to POST /api/v1/pairings, or an app's code sent to POST /api/v1/links (ADR-0035 §4).
   */
  reason?:
    | "no_connection"
    | "tls"
    | "timeout"
    | "http_status"
    | "authorization"
    | "authorization_refused"
    | "not_mcp"
    | "egress"
    | "not_running"
    | "too_long"
    | "no_metadata"
    | "metadata_invalid"
    | "no_pkce"
    | "no_registration"
    | "registration_refused"
    | "unreachable"
    | "denied"
    | "refused"
    | "token_request_failed"
    | "tools_unlisted"
    | "expired"
    | "wrong_kind";
  /**
   * The issuer of the MCP server's authorization server, for mcp_unreachable with the reason authorization when the hub found one it can sign in to, and for oauth_unavailable when it is known (ADR-0034 §6).
   */
  authorizationServer?: string;
  /**
   * The authorization server's error code, for consent_failed with the reason refused (ADR-0034 §5).
   */
  error?: string;
}
/**
 * One problem a checker found in a document: its code, an RFC 6901 pointer into the document, and a message for people.
 */
export interface CheckProblem {
  code: string;
  at: string;
  message: string;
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
  /**
   * Who is asking: the operator, which acts as an owner, or a member. The dashboard follows it to show only what the role may do (ADR-0038 §4).
   */
  you: {
    kind: "operator" | "member";
    role: Role;
    member: Member | null;
  };
}
/**
 * A person of the hub. Removing a member keeps the row, so audit entries can still name them.
 */
export interface Member {
  /**
   * mem_ and 16 hex characters.
   */
  id: string;
  /**
   * Lower-cased: 3 to 254 characters with one @.
   */
  email: string;
  name: string;
  role: Role;
  joinedAt: Timestamp;
  removedAt: Timestamp | null;
}
/**
 * hub.json in a hub's home (koopla-hub --home): the process serving that home. The hub writes it once it listens and removes it after a clean shutdown. It is a file, not a route: the koopla CLI reads it to find the local daemon.
 */
export interface LocalHub {
  /**
   * The hub's process id.
   */
  pid: number;
  /**
   * http:// and the loopback address the hub listens on, such as http://127.0.0.1:7400.
   */
  url: string;
  /**
   * The hub binary's version, dev in local builds.
   */
  version: string;
  startedAt: Timestamp;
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
 * The query of GET /api/v1/events, as a JSON object with one member per parameter. Filters combine with AND. A parameter given twice is an array, which breaks the schema.
 */
export interface EventQuery {
  /**
   * Events that came from the app or call it.
   */
  app?: string;
  /**
   * Events with a delivery for the rule.
   */
  rule?: string;
  /**
   * Events whose <app>.<event> is this one exactly (ADR-0026 §5).
   */
  on?: string;
  /**
   * Events whose status is one of these, separated by commas.
   */
  status?: string;
  /**
   * Events whose <app>.<event> contains q in lower case, or whose id or one of whose call ids is q.
   */
  q?: string;
  /**
   * Only events older than this one. Left out, the list starts at the newest.
   */
  before?: string;
  /**
   * The most events in the page.
   */
  limit?: number;
}
/**
 * The query of GET /api/v1/event-stats, as a JSON object.
 */
export interface EventStatsQuery {
  /**
   * How far back the stats reach. 1h when left out.
   */
  range?: "15m" | "1h" | "24h" | "7d";
}
/**
 * A delivery's newest recorded attempt, without bodies.
 */
export interface AttemptSummary {
  attempt: number;
  outcome: CallOutcome;
  startedAt: Timestamp;
  /**
   * From sending to the answer or the failure. 0 when nothing was sent.
   */
  durationMs: number;
}
/**
 * A delivery's latest replay: who started it, when, with which rules, and its attempts before it.
 */
export interface DeliveryReplay {
  id: ReplayID;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  at: string;
  actor: AuditActor;
  against: ReplayAgainst;
  /**
   * The delivery's attempts when it was replayed. Its run's attempts are attempts − base.
   */
  base: number;
}
/**
 * One event with its deliveries: a row of the Events feed. It carries no bodies.
 */
export interface EventSummary {
  /**
   * evt_ and a ULID, which sorts by time.
   */
  id: string;
  /**
   * The app that published it.
   */
  app: string;
  /**
   * The event's name, without the app id.
   */
  event: string;
  receivedAt: Timestamp;
  /**
   * false when the event broke its app's contract. Then it has no deliveries.
   */
  valid: boolean;
  status: EventStatus;
  /**
   * How many times its deliveries have moved, summed. Of two copies of a row, the one with more changes is newer.
   */
  changes: number;
  /**
   * Sorted by rule.
   */
  deliveries: DeliverySummary[];
}
/**
 * GET /api/v1/events: events newest first. A page can be shorter than limit and still have a next.
 */
export interface EventPage {
  events: EventSummary[];
  /**
   * The before of the next page, or null when nothing older matches.
   */
  next: string | null;
}
/**
 * One recorded attempt of a delivery's call (ADR-0009 §6). Members that don't apply are left out.
 */
export interface CallAttempt {
  attempt: number;
  startedAt: Timestamp;
  /**
   * From sending to the answer or the failure. 0 when nothing was sent.
   */
  durationMs: number;
  outcome: CallOutcome;
  /**
   * Why the hub refused the call. Set exactly when the outcome is refused.
   */
  reason?:
    | "app_not_found"
    | "not_serving"
    | "transport_unsupported"
    | "action_not_found"
    | "url_not_allowed";
  /**
   * The app's HTTP status, when there was one.
   */
  httpStatus?: number;
  /**
   * The JSON-RPC error code of an app_error.
   */
  errorCode?: number;
  /**
   * The manifest version the call was checked against.
   */
  version?: string;
  /**
   * The response body, when it was JSON.
   */
  response?:
    | {
        [k: string]: unknown;
      }
    | unknown[]
    | string
    | number
    | boolean
    | null;
  problems?: Problems;
  /**
   * For people: a transport error, or why a response was bad.
   */
  detail?: string;
  /**
   * The version the input was checked against, when the rule was pinned to one (ADR-0022 §5). version is then the app's current version, which the output was checked against.
   */
  pinned?: string;
}
/**
 * GET /api/v1/events/{id}: the row with everything the detail panel shows. problems are the contract problems, set exactly when valid is false.
 */
export interface EventDetail {
  /**
   * evt_ and a ULID, which sorts by time.
   */
  id: string;
  /**
   * The app that published it.
   */
  app: string;
  /**
   * The event's name, without the app id.
   */
  event: string;
  receivedAt: Timestamp;
  /**
   * false when the event broke its app's contract. Then it has no deliveries.
   */
  valid: boolean;
  status: EventStatus;
  /**
   * How many times its deliveries have moved, summed. Of two copies of a row, the one with more changes is newer.
   */
  changes: number;
  /**
   * The manifest version the event was checked against.
   */
  version: string;
  /**
   * The event's data as the app sent it.
   */
  payload:
    | {
        [k: string]: unknown;
      }
    | unknown[]
    | string
    | number
    | boolean
    | null;
  problems?: Problems;
  /**
   * The rule set revision the event was matched against, or null when none was active or it broke its contract.
   */
  ruleSet: number | null;
  /**
   * Sorted by rule.
   */
  deliveries: DeliveryDetail[];
}
/**
 * The events received in one bucket, and of those, how many are delivered and failed now.
 */
export interface EventBucket {
  events: number;
  delivered: number;
  failed: number;
}
/**
 * GET /api/v1/event-stats: the Events page's header and chart, computed at at. The last bucket ends at at.
 */
export interface EventStats {
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  at: string;
  /**
   * How far back the stats reach. 1h when left out.
   */
  range: "15m" | "1h" | "24h" | "7d";
  /**
   * 15 for 15m, 60 for 1h, 1440 for 24h, 10800 for 7d.
   */
  bucketSeconds: number;
  /**
   * Oldest first: 60, or 56 for 7d.
   */
  buckets: EventBucket[];
  /**
   * Events received in the range.
   */
  events: number;
  /**
   * Of those, how many are failed now.
   */
  failed: number;
  /**
   * The share of the range's events that matched a rule and whose every delivery was delivered on its first attempt, or null when none matched a rule.
   */
  deliveredFirstTry: number | null;
}
/**
 * The rows of events that were recorded or whose deliveries changed. A client upserts them, keeping the copy with more changes. gap means the hub dropped rows for this connection, and the client refetches.
 */
export interface ActivityMessage {
  type: "activity";
  /**
   * @maxItems 200
   */
  events: EventSummary[];
  gap?: true;
}
/**
 * Which failed calls a replay takes. Its parts combine with AND, and only failed deliveries are ever taken. An empty selection takes every failed call.
 */
export interface ReplaySelection {
  /**
   * Event or call ids: a failed delivery is taken when its event's id or its own call id is one of them.
   *
   * @minItems 1
   * @maxItems 100
   */
  ids?: string[];
  /**
   * Failed calls whose event came from the app, or that call it.
   */
  app?: string;
  /**
   * Failed calls for the rule.
   */
  rule?: string;
  /**
   * As EventQuery's q, per delivery: an id-shaped q is the event's id or the call's id; any other q is part of <app>.<event>.
   */
  q?: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  since?: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  until?: string;
}
/**
 * The body of POST /api/v1/replays/plan and POST /api/v1/replays. against has no default.
 */
export interface ReplayRequest {
  select: ReplaySelection;
  against: ReplayAgainst;
}
/**
 * Why a failed call can't be replayed. The rest of the replay goes ahead.
 */
export interface ReplaySkip {
  /**
   * no_input: its map failed when it ran, so original has nothing to send. rule_not_active: the active set has no rule with its id. rule_not_matching: the active rule listens for another event. map_failed: the active rule's map fails on the payload. changed: it moved after it was read.
   */
  code:
    | "no_input"
    | "rule_not_active"
    | "rule_not_matching"
    | "map_failed"
    | "changed";
  problems?: Problems1;
}
/**
 * One failed call a replay takes: what it would run, or why it is skipped.
 */
export interface ReplayItem {
  /**
   * The call's id, the same on every attempt.
   */
  call: string;
  event: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  receivedAt: string;
  rule: string;
  /**
   * The app the replay calls: for current, the active rule's.
   */
  app: string;
  /**
   * The action the replay calls.
   */
  action: string;
  /**
   * The revision the call was made by, and the one the replay runs with. They differ only for current.
   */
  ruleSet: {
    from: number;
    to: number;
  };
  /**
   * Why the delivery failed. Set exactly when the state is failed. rule_removed: its rule was removed while it was paused.
   */
  reason:
    | "mapping_error"
    | "not_retryable"
    | "attempts_exhausted"
    | "outcome_unknown"
    | "expired"
    | "rule_removed";
  /**
   * How many attempts have been claimed: 0 before the first. While sending, the number of the attempt in flight. After a replay it keeps counting, and the attempts of the replay's run are attempts − replay.base.
   */
  attempts: number;
  /**
   * The call's newest recorded attempt, or null when none was recorded. Its outcome words why the call failed.
   */
  last: AttemptSummary | null;
  skip: ReplaySkip | null;
}
/**
 * POST /api/v1/replays/plan: every failed call the selection takes, oldest event first, with what would run. It stores nothing.
 */
export interface ReplayPlan {
  at: Timestamp;
  against: ReplayAgainst;
  /**
   * @maxItems 1000
   */
  calls: ReplayItem[];
  /**
   * The ids of the selection that took no failed call.
   */
  missing: string[];
}
/**
 * How a replay's deliveries stand now. untracked counts those replayed again since, or deleted with their event.
 */
export interface ReplayProgress {
  pending: number;
  sending: number;
  delivered: number;
  failed: number;
  untracked: number;
}
/**
 * A replayed call that failed again.
 */
export interface ReplayFailure {
  /**
   * The call's id, the same on every attempt.
   */
  call: string;
  event: string;
  app: string;
  action: string;
  /**
   * Why the delivery failed. Set exactly when the state is failed. rule_removed: its rule was removed while it was paused.
   */
  reason:
    | "mapping_error"
    | "not_retryable"
    | "attempts_exhausted"
    | "outcome_unknown"
    | "expired"
    | "rule_removed";
  /**
   * Its newest recorded attempt, without the response body; null once the call log has deleted it.
   */
  last: CallAttempt | null;
}
/**
 * GET /api/v1/replays/{id}: a replay as it was started, and how its calls stand now.
 */
export interface Replay {
  id: ReplayID;
  at: Timestamp;
  actor: AuditActor;
  /**
   * The id of the credential the actor used; null for the hub.
   */
  token: string | null;
  against: ReplayAgainst;
  select: ReplaySelection1;
  /**
   * How many calls it replayed.
   */
  count: number;
  progress: ReplayProgress;
  /**
   * Up to 10 of its calls that failed again, the newest change first.
   *
   * @maxItems 10
   */
  failures: ReplayFailure[];
}
/**
 * Which failed calls a replay takes. Its parts combine with AND, and only failed deliveries are ever taken. An empty selection takes every failed call.
 */
export interface ReplaySelection1 {
  /**
   * Event or call ids: a failed delivery is taken when its event's id or its own call id is one of them.
   *
   * @minItems 1
   * @maxItems 100
   */
  ids?: string[];
  /**
   * Failed calls whose event came from the app, or that call it.
   */
  app?: string;
  /**
   * Failed calls for the rule.
   */
  rule?: string;
  /**
   * As EventQuery's q, per delivery: an id-shaped q is the event's id or the call's id; any other q is part of <app>.<event>.
   */
  q?: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  since?: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  until?: string;
}
/**
 * POST /api/v1/replays: the replay, and every call the start took, skips included. The hub selects again, so these can differ from the plan's.
 */
export interface ReplayStarted {
  replay: Replay;
  /**
   * @minItems 1
   * @maxItems 1000
   */
  calls: ReplayItem[];
}
/**
 * The body of POST /api/v1/rules/plan and PUT /api/v1/rules: every rule in the repo, or the revision to restore. A rule the set leaves out is removed.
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
  /**
   * A revision to restore instead of sending rules: its rules, sources and commit become the new set, checked like any other. 0 is the empty set. It excludes rules and commit.
   */
  restore?: number;
  rules?: {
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
   * The rule document as the CLI sent it, with its key order kept. A rule applied before the hub kept that order is in canonical form.
   */
  definition: {
    [k: string]: unknown;
  };
}
/**
 * One change from one version of a manifest to the next, at one field of an action's input or output or an event's payload, or one action or event as a whole (ADR-0020 §2, §6).
 */
export interface CompatFinding {
  code:
    | "action_removed"
    | "action_added"
    | "event_removed"
    | "event_added"
    | "field_removed"
    | "field_added"
    | "required_added"
    | "required_removed"
    | "type_changed"
    | "values_changed"
    | "constraint_changed"
    | "schema_changed";
  /**
   * breaking when a call or event that worked can fail.
   */
  effect: "safe" | "breaking";
  /**
   * A pointer into the manifest: /actions/<name>, /events/<name>, or /actions/<name>/input, /actions/<name>/output, /events/<name>/payload.
   */
  at: string;
  /**
   * The field, as member names from the root of the value at points to. Empty for the root and for a whole action or event.
   */
  path: string[];
  /**
   * What changed, in one line for people, written to follow the field's name.
   */
  reason: string;
  /**
   * The rules that use the field, sorted by id. Empty when none does.
   */
  rules: {
    rule: string;
    /**
     * The rule's map entries that read or set the field, sorted. Empty when it uses it as a whole.
     */
    fields: string[];
  }[];
}
/**
 * Every change from one version of a manifest to another, with the rules that use each (ADR-0020 §6).
 */
export interface CompatReport {
  /**
   * Whether any finding is breaking, used or not: the new version needs a new major version.
   */
  breaking: boolean;
  /**
   * The rules that use a breaking finding, sorted: the rules a publish pauses.
   */
  affected: string[];
  /**
   * Sorted by at, then path, then code.
   */
  findings: CompatFinding[];
}
/**
 * GET /api/v1/apps/{app}/check: the app's current version compared with the version current before it, with every active rule that uses the app (ADR-0022 §3).
 */
export interface AppCheck {
  app: string;
  /**
   * The current version.
   */
  version: string;
  /**
   * The version it was compared with; null while the app has had one current version, and the report is then empty.
   */
  against: string | null;
  report: CompatReport;
}
/**
 * GET /api/v1/apps/{app}/compare: two stored versions of an app compared with the active rules that use it now. Pins and pauses don't change it (ADR-0023 §2).
 */
export interface ContractComparison {
  app: string;
  /**
   * The version compared from: the report's before.
   */
  from: string;
  /**
   * The version compared to: the report's after.
   */
  to: string;
  /**
   * The revision of the active rule set whose rules were compared; 0 when none was applied.
   */
  revision: number;
  report: CompatReport;
}
/**
 * The query of GET /api/v1/apps/{app}/compare, as a JSON object with one member per parameter. Both versions are required; a parameter given twice is an array, which breaks the schema.
 */
export interface ContractComparisonQuery {
  /**
   * A stored version of the app, compared from.
   */
  from: string;
  /**
   * A stored version of the app, compared to.
   */
  to: string;
}
/**
 * One reason a rule is paused (ADR-0022 §2). A rule has at most one contract pause per app it uses, and one manual pause.
 */
export interface RulePause {
  /**
   * contract: a new version of app breaks the rule. manual: someone paused it.
   */
  cause: "contract" | "manual";
  /**
   * The app whose change broke the rule.
   */
  app?: string;
  /**
   * The app's version the rule last worked with.
   */
  good?: string;
  /**
   * The app's version that breaks it: its current one.
   */
  broken?: string;
  /**
   * The breaking findings the rule uses, each with only this rule in its rules.
   *
   * @minItems 1
   */
  findings?: CompatFinding[];
  at: Timestamp;
  /**
   * The token id of who paused it; null when the hub did.
   */
  by: string | null;
}
/**
 * A rule held to an earlier version of one app it uses, in place of the app's current version (ADR-0022 §5).
 */
export interface RulePin {
  app: string;
  version: string;
  at: Timestamp;
  /**
   * The token id of who pinned it.
   */
  by: string;
}
/**
 * One rule of the active set: running or paused, why, what it is pinned to, and how many of its deliveries wait for it (ADR-0022 §9). The answer of POST …/pause, …/resume, and PUT and DELETE …/pins/{app}.
 */
export interface RuleState {
  rule: string;
  /**
   * paused while the rule has at least one pause.
   */
  state: "running" | "paused";
  /**
   * Contract pauses by app, then the manual one.
   */
  pauses: RulePause[];
  /**
   * By app.
   */
  pins: RulePin[];
  /**
   * How many of its deliveries are paused.
   */
  held: number;
}
/**
 * GET /api/v1/rules/state: every rule of the active set, by id.
 */
export interface RuleStates {
  rules: RuleState[];
}
/**
 * The request of PUT /api/v1/rules/{rule}/pins/{app}: the stored version of the app to hold the rule to.
 */
export interface PinRequest {
  version: string;
}
export interface RulePreviewRequest1 {
  /**
   * The rule, which follows rule.schema.json. Its problems are the answer's check.problems, pointing into the rule.
   */
  rule: {
    [k: string]: unknown;
  };
  /**
   * A recorded event's id.
   */
  event?: string;
  sample?: RuleSample;
}
/**
 * POST /api/v1/rules/preview: what the check says about the rule now, and what its map builds from the payload. Nothing is sent to any app. A rule that doesn't parse, or whose app or event the hub doesn't have, has only check.
 */
export interface RulePreview {
  /**
   * The payload the map ran on.
   */
  against?: {
    [k: string]: unknown;
  } & {
    /**
     * A recorded event's id.
     */
    event?: string;
    sample?: RuleSample;
    /**
     * An RFC 3339 time in UTC with milliseconds.
     */
    receivedAt?: string;
    /**
     * False when the event broke its app's contract, so a real one isn't routed. Events only.
     */
    valid?: boolean;
    /**
     * The on app's version the rule was checked against, which built the sample.
     */
    version: string;
    /**
     * The event's payload, or the sample.
     */
    payload: {
      [k: string]: unknown;
    };
  };
  /**
   * What POST /api/v1/rules/plan would say about this rule now. A rule that passes has from, to, fields and unchecked; one that fails has only its problems.
   */
  check: {
    /**
     * Against the active set. Absent when the rule doesn't parse.
     */
    change?: "added" | "changed" | "unchanged";
    /**
     * The event's app and the manifest version checked against, such as shop@4.0.1.
     */
    from?: string;
    /**
     * The action's app and the manifest version checked against, such as invoicer@1.2.0.
     */
    to?: string;
    fields?: Fields;
    unchecked?: Unchecked;
    /**
     * Pointing into the rule, such as /map/billTo. Empty when it passes.
     */
    problems: CheckProblem[];
  };
  /**
   * The map on against.payload, as intake runs it.
   */
  run?: {
    /**
     * Every field that gave a value, even when another failed.
     */
    input: {
      [k: string]: unknown;
    };
    /**
     * The fields that gave nothing, so are left out, sorted.
     */
    missing: string[];
    /**
     * A mapping_error at /map/<field> for each field that failed, then the action's input check at /input/<pointer>.
     */
    problems: CheckProblem[];
  };
}
/**
 * The body of PUT /api/v1/rule-drafts/{rule}: the rule as the operator edited it in the dashboard, the file it exports to, and the active rule it was edited from (ADR-0026 §2).
 */
export interface RuleDraftRequest {
  /**
   * The file it exports to, relative to the repository's root, with / separators: no empty, . or .. segment, and ending in .yaml, .yml or .json.
   */
  source: string;
  /**
   * The digest of the active rule it was edited from, or null for a new rule. It must still be the active one's.
   */
  base: string | null;
  /**
   * The rule, which follows rule.schema.json. Its rule is the id in the path. Problems point under /rule.
   */
  rule: {
    [k: string]: unknown;
  };
}
/**
 * One draft: a rule the operator saved from the dashboard, which runs nothing until it reaches git and an apply lands it.
 */
export interface RuleDraft {
  rule: string;
  /**
   * The file it exports to, relative to the repository's root, with / separators: no empty, . or .. segment, and ending in .yaml, .yml or .json.
   */
  source: string;
  /**
   * The digest of the active rule it was edited from, or null for a new rule. It must still be the active one's.
   */
  base: string | null;
  /**
   * The SHA-256 of a canonical rule.
   */
  digest: string;
  /**
   * The rule document as the dashboard sent it, with its key order kept.
   */
  definition: {
    [k: string]: unknown;
  };
  savedAt: Timestamp;
  /**
   * The active rule's digest is no longer base: the rule changed or was removed in git, or, for a new rule, git now has its id.
   */
  stale: boolean;
}
/**
 * GET /api/v1/rule-drafts: every draft, by rule id.
 */
export interface RuleDrafts {
  drafts: RuleDraft[];
}
/**
 * The query of GET /api/v1/rules/revisions, as a JSON object with one member per parameter.
 */
export interface RuleRevisionsQuery {
  /**
   * The rule whose changes to list.
   */
  rule: string;
  /**
   * The most revisions in the answer.
   */
  limit?: number;
}
/**
 * A revision of the rule set that added, changed or removed one rule.
 */
export interface RuleRevision {
  revision: number;
  appliedAt: Timestamp;
  /**
   * What the CLI applied from, such as main@4f2a91c; empty when it sent none.
   */
  commit: string;
  /**
   * changed when the rule's digest or source differs from the revision before.
   */
  change: "added" | "changed" | "removed";
  /**
   * The rule's file in this revision; null when removed.
   */
  source: string | null;
  /**
   * The rule's digest in this revision; null when removed.
   */
  digest: string | null;
}
/**
 * GET /api/v1/rules/revisions?rule=…: the revisions that added, changed or removed the rule, newest first.
 */
export interface RuleRevisions {
  revisions: RuleRevision[];
}
/**
 * An app or CI token, as GET /api/v1/tokens lists it. The secret itself is never shown again after it is created: prefix is its kind and first 4 hex characters. A paired MCP server's serving token carries the bearer token the hub presents to the server, never its value (ADR-0030 §4).
 */
export interface Token {
  id: string;
  /**
   * app acts for its app; ci only checks its app's contract (ADR-0021 §3).
   */
  kind: "app" | "ci";
  /**
   * The app the token acts for, or a CI token checks.
   */
  app: string;
  /**
   * The secret's kind prefix and its first 4 hex characters, such as kpl_live_3f9a or kpl_ci_55f1.
   */
  prefix: string;
  scopes: Scopes;
  createdAt: Timestamp;
  /**
   * When the token last authenticated a request or, for an MCP app, when the hub last listed or called its tools under it, to the minute; null until it has.
   */
  lastUsedAt: Timestamp | null;
  /**
   * The credential the hub presents to the MCP server this token serves, without its value; null when it has none, as for every CI token and every app token of an app that isn't a paired MCP server.
   */
  serverCredential: ServerCredential | null;
}
/**
 * A credential the hub stores, sealed, for an MCP server it calls under an app token, and sends only to the origin it was given for (README §7, ADR-0030 §4). Its value is never shown. An oauth grant also says which authorization server it came from, when its access token expires and how its last refresh went (ADR-0034 §8, §9).
 */
export interface ServerCredential {
  /**
   * bearer: a static token sent as Authorization: Bearer on every request to the server. oauth: a grant from the server's authorization server, whose access token is sent the same way and which the hub refreshes.
   */
  kind: "bearer" | "oauth";
  /**
   * The scheme, host and port of the url it was given for, such as https://mailer.acme.internal.
   */
  origin: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  setAt: string;
  /**
   * ok: the hub sends it. unreadable: it was sealed with another sealing key, so the hub can't open it and sends nothing. other_origin: the app's server has moved to another origin since, so the hub sends nothing. needs_consent: an oauth grant's authorization server refused to refresh it, or it has no refresh token and its access token was refused, so someone has to sign in again; the hub keeps sending its access token until the server refuses it. When several apply, the first of unreadable, other_origin, needs_consent and ok wins.
   */
  state: "ok" | "unreadable" | "other_origin" | "needs_consent";
  /**
   * The authorization server an oauth grant came from.
   */
  issuer?: string;
  /**
   * When an oauth grant's access token expires; null when the authorization server didn't say.
   */
  expiresAt?: Timestamp | null;
  /**
   * The first refresh of an oauth grant that failed since the last one that worked; null when the last one worked.
   */
  refreshFailure?: RefreshFailure | null;
}
/**
 * A refresh of an oauth grant that failed (ADR-0034 §9). refused: the authorization server refused the refresh token, with its error code. no_refresh_token: it gave none, and the access token was refused. unreachable: the hub couldn't reach it or read its answer, and retries.
 */
export interface RefreshFailure {
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  at: string;
  failure: "refused" | "no_refresh_token" | "unreachable";
  /**
   * The authorization server's error code, for refused; null otherwise.
   */
  error: OAuthErrorCode | null;
}
/**
 * GET /api/v1/tokens: the active app and CI tokens, ordered by app id, newest first within an app. Revoked tokens are never listed.
 */
export interface TokenList {
  tokens: Token[];
}
/**
 * The request of POST /api/v1/tokens (operator): a new CI token for one app (ADR-0021 §3). kind is required so another kind of token can come through the same route.
 */
export interface TokenRequest {
  kind: "ci";
  /**
   * The app whose contract the token checks.
   */
  app: string;
}
/**
 * The 201 of POST /api/v1/tokens: the new CI token. The secret is shown only here.
 */
export interface CreatedToken {
  secret: string;
  token: Token;
}
/**
 * The 201 of POST /api/v1/sign-in-links, which only the operator token may send: a one-time secret that signs the dashboard in. It works once, until expiresAt, 60 seconds after it was created, and only to create a session: POST /api/v1/session with Authorization: Bearer <secret> answers 204 with the session cookie, as the operator token does, and a used, expired or unknown link answers 401 unauthenticated. Every other route refuses it. The secret is shown only here.
 */
export interface SignInLink {
  secret: string;
  expiresAt: Timestamp;
}
/**
 * GET /api/v1/traffic: the calls of every app and of the whole hub, computed from the call log at at. Every window ends at at.
 */
export interface Traffic {
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  at: string;
  /**
   * Every attempt in the log, including calls to apps the hub doesn't know. Its lastHour has 60 buckets of 60 seconds.
   */
  hub: {
    /**
     * Attempts that started in the last 5 minutes, divided by 5. Not rounded.
     */
    callsPerMinute: number;
    lastHour: Series;
  };
  /**
   * Every registered app, ordered by id.
   */
  apps: AppTraffic[];
  /**
   * Every rule of the active set, ordered by id. Empty when no set was applied.
   */
  rules: RuleTraffic[];
}
/**
 * One active rule's calls, from the log's rule column.
 */
export interface RuleTraffic {
  rule: string;
  /**
   * Attempts that started in the last 5 minutes, divided by 5. Not rounded.
   */
  callsPerMinute: number;
  /**
   * The rule's newest attempt, or null when the log, which keeps 7 days, has none.
   */
  lastCall: RuleCall | null;
}
/**
 * The newest attempt of a rule's calls.
 */
export interface RuleCall {
  /**
   * How the attempt ended: any outcome of README §7.
   */
  outcome:
    | "ok"
    | "app_error"
    | "output_invalid"
    | "bad_response"
    | "timeout"
    | "interrupted"
    | "unreachable"
    | "input_invalid"
    | "refused";
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  at: string;
  /**
   * How long the attempt took, or null when nothing was sent (input_invalid, refused).
   */
  durationMs: number | null;
  /**
   * Whether the attempt's delivery will be attempted again: it waits for its next attempt or has one in flight.
   */
  retrying: boolean;
}
/**
 * The request of POST /api/v1/pairing-codes (operator). scopes are what an app's token gets, domain.DefaultScopes when left out. link makes a link code for a local hub instead, which grants no scopes (ADR-0035 §4): link with scopes is scope_invalid.
 */
export interface PairingCodeRequest {
  scopes?: string[];
  /**
   * The link's name, checked against LinkName: link_name_invalid otherwise.
   */
  link?: string;
}
export interface PairingCode {
  id: string;
  /**
   * The code itself, such as KPL-7Q4-M2X.
   */
  code?: string;
  scopes?: Scopes;
  /**
   * The link the code makes, for a link code.
   */
  link?: string;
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
 * A PairingRequest that publishes the app's manifest.
 */
export interface ManifestPairingRequest {
  code: string;
  /**
   * The app's manifest, checked against manifest.schema.json.
   */
  manifest: {
    [k: string]: unknown;
  };
}
/**
 * A PairingRequest that pairs an MCP server: the hub lists its tools and publishes them as the app's actions (README §7). With bearer, the hub presents it to the server, and stores it sealed for the new token (ADR-0030 §7). With oauth, the hub signs in to the server's authorization server after a person allows it in a browser, and stores the grant sealed for the new token (ADR-0034 §6). Never both.
 */
export interface McpPairingRequest {
  code: string;
  mcp: {
    /**
     * The app's id, which follows the manifest's app.
     */
    app: string;
    /**
     * The server's streamable HTTP endpoint, which follows the manifest's transport url.
     */
    url: string;
    /**
     * The bearer token the server takes, when it needs one. The hub lists the tools with it, and stores it only when the pairing succeeds.
     */
    bearer?: string;
    /**
     * Sign the hub in with OAuth. {} starts a sign-in, and the hub answers 202 with a PairingPending when the server needs one. { consent } asks how that sign-in stands: 202 while it is pending, 201 with the Pairing once it is done.
     */
    oauth?: {
      /**
       * cs_ and 16 hex characters.
       */
      consent?: string;
    };
  };
}
/**
 * The 201 of POST /api/v1/pairings: the new app token, the manifest it published, the hub's name, and the rules that use the app, with those its contract paused (ADR-0016 §4, ADR-0022 §3). A manifest pairing has the token's secret; an MCP pairing has none, since nothing presents the token, and has the sync that published its tools (ADR-0025 §7).
 */
export interface Pairing {
  /**
   * The app token, shown only here. Only for a manifest pairing.
   */
  secret?: string;
  token: Token;
  manifest: ManifestSummary;
  hub: {
    /**
     * The hub's name: its --name flag, or the machine's host name.
     */
    name: string;
  };
  rules: AppRules;
  mcp?: McpSync;
}
/**
 * The active rules that use an app, after the manifest just published (ADR-0022 §3). It is advice: a rule applied meanwhile isn't in it.
 */
export interface AppRules {
  /**
   * How many rules use the app.
   */
  using: number;
  /**
   * The rules this app's contract pauses after the publish, by id.
   */
  paused: PausedRule[];
}
/**
 * A rule an app's contract pauses, with the breaking findings it uses. Each finding's rules hold only this rule.
 */
export interface PausedRule {
  /**
   * The rule's id.
   */
  rule: string;
  /**
   * The event it waits for, as app.event.
   */
  on: string;
  /**
   * The action it calls, as app.action.
   */
  call: string;
  /**
   * @minItems 1
   */
  findings: CompatFinding[];
}
/**
 * A sync of an MCP app's tools (README §7, ADR-0025 §4): the 200 of POST /api/v1/apps/{app}/sync (operator), and the mcp of an MCP pairing's 201. A sync lists the server's tools and publishes them as a new version when they give another manifest.
 */
export interface McpSync {
  app: string;
  /**
   * published: the sync stored version and made it current. unchanged: the tools give the current manifest, so nothing was stored.
   */
  outcome: "published" | "unchanged";
  /**
   * The app's current version after the sync.
   */
  version: string;
  /**
   * The version that was current before the sync: version itself when unchanged, and null when the sync published the app's first version.
   */
  previous: string | null;
  /**
   * How many tools the server lists, kept or skipped.
   */
  tools: number;
  /**
   * The tools that are not actions, sorted by tool, then code (README §7). name_invalid, name_collision, keyword_unsupported and schema_name_invalid are the translation's; schema, unresolved_ref, input_not_object and pattern_not_portable are the checker's (ADR-0004 §1).
   */
  skipped: {
    /**
     * The tool's name, as the server lists it.
     */
    tool: string;
    code:
      | "name_invalid"
      | "name_collision"
      | "keyword_unsupported"
      | "schema_name_invalid"
      | "schema"
      | "unresolved_ref"
      | "input_not_object"
      | "pattern_not_portable";
    /**
     * Why, in one line for people.
     */
    message: string;
  }[];
  /**
   * The patterns the checker refuses, dropped from kept tools, sorted by tool, then at (README §7). The manifest accepts more than the server does there, and the server still checks its own pattern.
   */
  relaxed: {
    /**
     * The tool's name, as the server lists it.
     */
    tool: string;
    /**
     * A pointer to where the pattern was in the published manifest, such as /actions/sign_up/input/properties/email/pattern.
     */
    at: string;
    /**
     * The checker's reason, in one line for people.
     */
    message: string;
  }[];
  rules: AppRules1;
}
/**
 * The active rules that use an app, after the manifest just published (ADR-0022 §3). It is advice: a rule applied meanwhile isn't in it.
 */
export interface AppRules1 {
  /**
   * How many rules use the app.
   */
  using: number;
  /**
   * The rules this app's contract pauses after the publish, by id.
   */
  paused: PausedRule[];
}
/**
 * The request of POST /api/v1/links, which takes no credential: the link code is one (ADR-0035 §4). The hub reads code leniently, as a pairing code's.
 */
export interface LinkRequest {
  code: string;
}
/**
 * The 201 of POST /api/v1/links: the link's token, whose secret is shown only here, and the link. A new code for a name revokes the link's older tokens.
 */
export interface LinkCreated {
  secret: string;
  link: Link;
}
/**
 * A link with an active token, as GET /api/v1/links lists it (ADR-0035 §4): its name, its token without the secret, and the apps it published on this hub, each <name>-<app>.
 */
export interface Link {
  name: LinkName;
  tokenId: string;
  /**
   * kpl_hub_ and the secret's first 4 hex characters.
   */
  prefix: string;
  createdAt: Timestamp;
  /**
   * When the token last authenticated a request, to the minute; null until it has.
   */
  lastUsedAt: Timestamp | null;
  /**
   * The link's apps on this hub, sorted.
   *
   * Items: Entries whose apps include this app.
   */
  apps: string[];
  /**
   * How many of apps have a session open now.
   */
  connected: number;
}
/**
 * GET /api/v1/links (operator): every link with an active token, sorted by name.
 */
export interface LinkList {
  links: Link[];
}
/**
 * The request of PUT /api/v1/upstream, on a hub started with --home (ADR-0035 §8). With code, the hub exchanges it with the team hub at hub and links, or gives the same link a new token. Without, it changes which local apps are shared. apps is the whole list of shared apps.
 */
export interface UpstreamRequest {
  /**
   * The team hub's origin: https://, or http:// on a loopback host.
   */
  hub: string;
  /**
   * A link code from the team hub's operator.
   */
  code?: string;
  /**
   * The local apps to share, each at most 42 characters long.
   *
   * @minItems 1
   * @maxItems 32
   */
  apps: string[];
}
export interface Upstream {
  state: "unlinked" | "linked" | "reconnecting";
  /**
   * When the state began; null when never linked.
   */
  since: Timestamp | null;
  hub: string | null;
  link: LinkName | null;
  /**
   * The shared apps, sorted by app.
   */
  apps: UpstreamApp[];
  /**
   * Shared apps' events still to send to the team hub, and those it refused.
   */
  outbox: {
    waiting: number;
    failed: number;
  };
  reason: "revoked" | null;
  error: UpstreamError | null;
  retryAt: Timestamp | null;
}
/**
 * A shared app in Upstream: its local id, its name on the team hub, whether it is online on this hub, and whether its session to the team hub is open.
 */
export interface UpstreamApp {
  /**
   * Entries whose apps include this app.
   */
  app: string;
  /**
   * Entries whose apps include this app.
   */
  as: string;
  online: boolean;
  session: boolean;
}
/**
 * Why a link is reconnecting. detail is in the words of design/specs/cli-link.md §2.1, naming the team hub by its host; code is for machines.
 */
export interface UpstreamError {
  /**
   * unreachable: no connection (refused, no such host). certificate: TLS failed. timeout: no answer in 10 seconds. server_error: a 5xx. restarting: the team hub closed the sessions with 1001. session_unanswered: a session missed its pong. refused: the team hub answered another problem, named in detail.
   */
  code:
    | "unreachable"
    | "certificate"
    | "timeout"
    | "server_error"
    | "restarting"
    | "session_unanswered"
    | "refused";
  detail: string;
}
/**
 * The 200 of DELETE /api/v1/upstream (ADR-0035 §7): the link that was undone, with the waiting events it sent first, or dropped with force. hub and link are null when there was no link and nothing changed. revoked is true when the team hub revoked the link's token; false with force, or when it had already revoked it.
 */
export interface UpstreamUnlinked {
  hub: string | null;
  link: LinkName | null;
  /**
   * The apps that were shared, by their names on the team hub, sorted.
   *
   * Items: Entries whose apps include this app.
   */
  apps: string[];
  sent: number;
  dropped: number;
  forced: boolean;
  revoked: boolean;
}
/**
 * The 202 of POST /api/v1/pairings with mcp.oauth: the sign-in the pairing waits for. The code isn't spent (ADR-0034 §6).
 */
export interface PairingPending {
  consent: Consent;
}
/**
 * One OAuth sign-in: the authorization code flow the hub runs for an MCP server, from the request that starts it to the authorization server's redirect to the hub's callback (ADR-0034 §5). The hub keeps it in memory for at most 10 minutes. It never holds a token, a code or the PKCE verifier.
 */
export interface Consent {
  /**
   * cs_ and 16 hex characters.
   */
  id: string;
  /**
   * The app the sign-in is for.
   */
  app: string;
  /**
   * The serving token a sign-in from Settings is for (POST /api/v1/tokens/{id}/consents); null for a pairing's.
   */
  token: string | null;
  /**
   * The authorization server, such as https://auth.acme.internal.
   */
  issuer: string;
  /**
   * The address a person opens in a browser to sign in. It carries the state and the PKCE challenge, works once and lasts until expiresAt.
   */
  authorizationUrl: string;
  /**
   * Where the authorization server sends the browser afterwards: the hub's --public-url plus /api/v1/oauth/callback (ADR-0034 §3).
   */
  redirectUri: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  expiresAt: string;
  /**
   * pending until the callback comes, then done or failed.
   */
  state: "pending" | "done" | "failed";
  /**
   * Why it failed; null unless state is failed. denied: the person denied access. refused: the authorization server answered with another error, or an iss that isn't its issuer. token_request_failed: the hub couldn't trade the code for a token. tools_unlisted: the server didn't list its tools with the new access. expired: it didn't finish in time, or the hub restarted.
   */
  reason:
    | (
        | "denied"
        | "refused"
        | "token_request_failed"
        | "tools_unlisted"
        | "expired"
      )
    | null;
  /**
   * The authorization server's error code, for refused; null otherwise.
   */
  error: OAuthErrorCode | null;
}
/**
 * The request of PUT /api/v1/tokens/{id}/server-credential (operator): a bearer token for the MCP server the token serves, set or replaced. The hub lists the server's tools with it first, stores it only when that works, and answers the McpSync of that list (ADR-0030 §7).
 */
export interface ServerCredentialRequest {
  bearer: BearerToken;
}
/**
 * The 200 of POST /api/v1/manifests/check: what publishing the manifest in the body would do, without storing anything (ADR-0021 §2).
 */
export interface ContractCheck {
  app: string;
  version: string;
  hub: {
    /**
     * The hub's name: its --name flag, or the machine's host name.
     */
    name: string;
  };
  /**
   * The app's current manifest, or null when the app has none on this hub: then report is empty and using is 0.
   */
  live: ManifestSummary | null;
  /**
   * What publishing would do with this version: new adds it, unchanged finds it stored with the same contract, conflict finds it stored with another (version_conflict). The contract is compared without transport.
   */
  publish: "new" | "unchanged" | "conflict";
  /**
   * The next major version, when report.breaking is true and the manifest's major isn't above the live one's; otherwise null.
   */
  nextVersion: string | null;
  /**
   * How many active rules use the app in their on or call.
   */
  using: number;
  report: CompatReport;
  /**
   * Every rule some finding names, sorted by id.
   */
  rules: ContractCheckRule[];
}
/**
 * A rule that a finding of a ContractCheck names: its ends, and only the map entries the findings' fields name, each as written in the rule. A rule used as a whole has an empty map.
 */
export interface ContractCheckRule {
  /**
   * The rule's id.
   */
  rule: string;
  /**
   * The event it waits for, as app.event.
   */
  on: string;
  /**
   * The action it calls, as app.action.
   */
  call: string;
  map: {
    [k: string]: string;
  };
}
/**
 * One entry of the audit log (README §8). Every member but kind and member is what the hash covers, as stored. Entries never change.
 */
export interface AuditEntry {
  /**
   * Its place in the chain: 1, 2, 3 and so on, with no gaps.
   */
  seq: number;
  /**
   * aud_ and a ULID.
   */
  id: string;
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  at: string;
  actor: AuditActor;
  /**
   * The id of the credential the actor used; null for the hub.
   */
  token: string | null;
  /**
   * The acting app, for an app actor; null otherwise.
   */
  app: string | null;
  /**
   * Every app the change involves, the acting app included, sorted and without repeats.
   *
   * Items: Entries whose apps include this app.
   */
  apps: string[];
  /**
   * What happened, as <kind>.<verb>, such as rule.applied.
   */
  action: string;
  /**
   * The kind of change: the action's first segment, such as rule.
   */
  kind: string;
  /**
   * An object shaped by the action. null when the stored text is no longer a JSON object, which koopla audit verify reports.
   */
  detail: {
    [k: string]: unknown;
  } | null;
  /**
   * The hash of entry seq − 1, or 64 zeros for entry 1.
   */
  prev: string;
  hash: AuditHash;
  /**
   * The member behind a member entry, looked up when the entry is read. Not hashed, as kind is not; null for every other actor, and for a member the hub doesn't know.
   */
  member: {
    /**
     * mem_ and 16 hex characters.
     */
    id: string;
    name: string;
    email: string;
  } | null;
}
/**
 * GET /api/v1/audit: entries newest first. A page can be shorter than limit and still have a next.
 */
export interface AuditPage {
  entries: AuditEntry[];
  /**
   * The before of the next page, or null when nothing older matches.
   */
  next: number | null;
}
/**
 * The query of GET /api/v1/audit and GET /api/v1/audit/export, as a JSON object with one member per parameter. Filters combine with AND. The export takes no before or limit.
 */
export interface AuditQuery {
  /**
   * Entries whose actor is one of these, separated by commas.
   */
  actor?: string;
  /**
   * Entries whose kind is one of these, separated by commas.
   */
  kind?: string;
  /**
   * Entries whose apps include this app.
   */
  app?: string;
  /**
   * Entries whose action, one of whose apps, or whose detail text contains q in lower case, or whose id or token is q.
   */
  q?: string;
  /**
   * Only entries with a lower seq. Left out, the list starts at the newest.
   */
  before?: number;
  /**
   * The most entries in the page.
   */
  limit?: number;
}
/**
 * The query of GET /api/v1/audit/stats, as a JSON object.
 */
export interface AuditStatsQuery {
  /**
   * Count entries made at or after this time: the client's start of the week.
   */
  since: string;
}
/**
 * GET /api/v1/audit/stats: how many entries were made since a time, in all and by actor.
 */
export interface AuditStats {
  since: Timestamp;
  total: number;
  byActor: {
    operator: number;
    member: number;
    app: number;
    hub: number;
    link: number;
  };
}
/**
 * The newest entry of the log.
 */
export interface AuditHead {
  /**
   * Its place in the chain: 1, 2, 3 and so on, with no gaps.
   */
  seq: number;
  /**
   * aud_ and a ULID.
   */
  id: string;
  at: Timestamp;
  hash: AuditHash;
}
/**
 * One place the chain is broken. entry_changed: the entry no longer hashes to its hash. link_broken: its prev isn't the previous entry's hash, so the previous entry was rewritten, hash included. entries_missing: entries from–to before it are gone.
 */
export interface AuditBreak {
  problem: "entry_changed" | "link_broken" | "entries_missing";
  /**
   * Its place in the chain: 1, 2, 3 and so on, with no gaps.
   */
  seq: number;
  /**
   * The entry's id as stored.
   */
  id: string;
  at: Timestamp;
  /**
   * The entry's action as stored.
   */
  action: string;
  /**
   * For entries_missing: the first and last missing seq.
   */
  missing?: {
    from: number;
    to: number;
  };
}
/**
 * GET /api/v1/audit/verify: the whole chain checked, oldest first. An empty log is intact, with head null.
 */
export interface AuditVerification {
  intact: boolean;
  /**
   * How many entries were checked.
   */
  entries: number;
  head: AuditHead | null;
  /**
   * The first 100 breaks, oldest first.
   *
   * @maxItems 100
   */
  breaks: AuditBreak[];
  /**
   * How many breaks there are after the ones listed.
   */
  more: number;
}
/**
 * The request of PUT /api/v1/audit/webhook.
 */
export interface AuditWebhookRequest {
  url?: AuditWebhookURL;
  enabled: boolean;
}
/**
 * GET and PUT /api/v1/audit/webhook: where the hub streams new entries, and how far it got. off: not enabled. live: the last attempt worked, or none failed. failing: entry sentSeq + 1 can't be delivered yet; the hub retries it until it can.
 */
export interface AuditWebhook {
  /**
   * null when never set.
   */
  url: AuditWebhookURL | null;
  enabled: boolean;
  state: "off" | "live" | "failing";
  /**
   * The newest entry the receiver took, or the head when it was enabled.
   */
  sentSeq: number;
  /**
   * The head's seq minus sentSeq; 0 while off.
   */
  behind: number;
  lastSentAt: Timestamp | null;
  /**
   * When entry sentSeq + 1 first failed; null unless failing.
   */
  failingSince: Timestamp | null;
  /**
   * Why entry sentSeq + 1 failed; null unless failing. url_not_allowed: the hub may not call the address (README §7). httpStatus is set for http_status.
   */
  lastError: {
    code: "unreachable" | "timeout" | "http_status" | "url_not_allowed";
    httpStatus?: number;
  } | null;
}
/**
 * The body the hub POSTs to the audit webhook for each entry, in order, signed as calls are with the endpoint id koopla:audit (README §8). webhook-id is the entry's id.
 */
export interface AuditWebhookMessage {
  type: "audit.entry";
  /**
   * An RFC 3339 time in UTC with milliseconds.
   */
  timestamp: string;
  data: AuditEntry;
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
/**
 * A pending invite. It never carries its secret. member is set for a sign-in reset: the person it signs in again.
 */
export interface Invite {
  /**
   * inv_ and 16 hex characters.
   */
  id: string;
  email: string;
  role: Role;
  createdAt: Timestamp;
  expiresAt: Timestamp;
  member: string | null;
}
/**
 * GET /api/v1/members: current members, owners first and then by name, and pending invites, newest first.
 */
export interface MemberList {
  members: Member[];
  invites: Invite[];
}
/**
 * The body of POST /api/v1/invites. Only an owner sends it.
 */
export interface InviteRequest {
  email: string;
  /**
   * What a person may do on the hub, lowest first: viewer reads; editor changes how apps work together; owner runs the hub (ADR-0038 §4).
   */
  role?: "viewer" | "editor" | "owner";
}
/**
 * The 201 of POST /api/v1/invites and of POST /api/v1/members/{id}/sign-in-reset. The link is shown only here: it carries the invite's secret in its fragment, so the owner can copy it whether or not email works. emailed is true once the SMTP server accepted the message; otherwise emailError says why.
 */
export interface InviteCreated {
  invite: Invite;
  link: string;
  emailed: boolean;
  /**
   * Present when emailed is false. not_configured: the hub has no SMTP server (README §8). refused: the server refused the message. unreachable: the hub couldn't reach it.
   */
  emailError?: "not_configured" | "refused" | "unreachable";
}
/**
 * The body of POST /api/v1/invites/accept, which takes the invite's secret as the bearer token.
 */
export interface InviteAcceptRequest {
  /**
   * Defaults to the email's local part.
   */
  name?: string;
}
/**
 * The 201 of POST /api/v1/invites/accept, with the session cookie. The member token is shown only here.
 */
export interface InviteAccepted {
  secret: string;
  member: Member;
}
/**
 * The body of PUT /api/v1/members/{id}/role.
 */
export interface RoleRequest {
  role: Role;
}
/**
 * GET and PUT /api/v1/settings. publicUrl is read-only: it comes from --public-url. singleUser is true for a hub run with --home, which has no members.
 */
export interface Settings {
  name: string;
  eventRetentionDays: EventRetentionDays;
  publicUrl: string;
  singleUser: boolean;
  /**
   * The SMTP setup of the hub's environment (README §8).
   */
  email: {
    configured: boolean;
    from: string | null;
  };
}
/**
 * The body of PUT /api/v1/settings: the settings to change.
 */
export interface SettingsRequest {
  name?: string;
  eventRetentionDays?: EventRetentionDays;
}
/**
 * One channel and the kinds it sends. state is from its newest delivery: off when not enabled, live when it worked or none failed, failing when it didn't.
 */
export interface NotificationChannel {
  channel: NotificationChannelName;
  enabled: boolean;
  kinds: NotificationKind[];
  /**
   * email: the hub's SMTP setup exists. slack and webhook: a URL is set.
   */
  configured: boolean;
  /**
   * The scheme and host of a set URL. Its path often holds a key, so the URL is never read back.
   */
  origin: string | null;
  state: "off" | "live" | "failing";
  /**
   * Why the newest delivery failed; null unless failing.
   */
  lastError: string | null;
}
/**
 * GET /api/v1/notifications: all three channels, in this order: email, slack and webhook.
 */
export interface Notifications {
  /**
   * @minItems 3
   * @maxItems 3
   */
  channels: NotificationChannel[];
}
/**
 * The body of PUT /api/v1/notifications/{channel}. A url is required to enable slack or webhook the first time, and is sealed when stored.
 */
export interface NotificationChannelRequest {
  enabled: boolean;
  kinds: NotificationKind[];
  url?: string;
}
/**
 * What the hub sends to a webhook channel, as a Standard Webhooks message signed with the call key and the endpoint id koopla:notifications (README §8). data holds what the kind says: contract_broke has app, version, previous, paused (the rule ids it paused) and findings (a count); rule_failing has rule, failures, window, app, action and outcome.
 */
export interface NotificationMessage {
  type: string;
  timestamp: Timestamp;
  data: {
    [k: string]: unknown;
  };
}
