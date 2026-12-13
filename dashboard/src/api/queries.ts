import type {
  App,
  AppList,
  AuditActor,
  AuditPage,
  AuditStats,
  AuditWebhook,
  AuditWebhookRequest,
  Consent,
  ContractComparison,
  CreatedToken,
  EventDetail,
  EventPage,
  EventStats,
  EventStatsQuery,
  EventStatus,
  ManifestDetail,
  ManifestList,
  InviteAccepted,
  InviteCreated,
  ManifestSummary,
  McpSync,
  MemberList,
  NotificationChannel,
  NotificationChannelName,
  NotificationChannelRequest,
  Notifications,
  PairingCode,
  Role,
  Replay,
  ReplayPlan,
  ReplayRequest,
  ReplayStarted,
  RuleDraft,
  RuleDraftRequest,
  RuleDrafts,
  RulePreview,
  RuleRevision,
  RuleRevisions,
  RuleSample,
  RuleSet,
  RuleState,
  RuleStates,
  ServerCredentialRequest,
  Settings,
  SettingsRequest,
  Token,
  TokenList,
  TokenRequest,
  Topic,
  Traffic,
} from "@koopla/spec/types";
import {
  infiniteQueryOptions,
  QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  deleteJSON,
  deleteResource,
  getJSON,
  postEmpty,
  postJSON,
  postWithBearer,
  putJSON,
} from "./client.js";
import { ApiError } from "./errors.js";

/**
 * Query keys start with the stream's topic, so an invalidate message for a
 * topic refetches every query under it (ADR-0008 §6, ADR-0012 §8).
 */
export const queryKeys = {
  apps: ["apps"] satisfies [Topic],
  manifests: (app: string) => ["apps", app, "manifests"] as const,
  manifest: (app: string, version: string) =>
    ["apps", app, "manifests", version] as const,
  /**
   * Two versions compared with the rules of one revision of the active set:
   * an apply changes the key, a publish refetches it under apps (ADR-0023 §3).
   */
  comparison: (app: string, from: string, to: string, revision: number) =>
    ["apps", app, "compare", from, to, revision] as const,
  traffic: ["traffic"] satisfies [Topic],
  rules: ["rules"] satisfies [Topic],
  /** Each rule's pauses and pins: pauses, pins and applies publish rules. */
  ruleStates: ["rules", "state"] satisfies [Topic, string],
  /** The revisions that changed one rule (ADR-0026 §6). */
  ruleRevisions: (rule: string, limit: number) =>
    ["rules", "revisions", rule, limit] as const,
  /**
   * A preview: the rule as shown or typed, what it runs against, and the
   * versions of both apps, so a publish asks again (ADR-0026 §4).
   */
  rulePreview: (
    definition: unknown,
    against: PreviewAgainst,
    onVersion: string | undefined,
    callVersion: string | undefined,
  ) =>
    ["rules", "preview", definition, against, onVersion, callVersion] as const,
  ruleDrafts: ["rule-drafts"] satisfies [Topic],
  tokens: ["tokens"] satisfies [Topic],
  /** Members and their pending invites (ADR-0037 §8). */
  members: ["members"] satisfies [Topic],
  settings: ["settings"] satisfies [Topic],
  notifications: ["notifications"] satisfies [Topic],
  /** One OAuth sign-in: the consents topic says one finished (ADR-0034 §7). */
  consent: (id: string) => ["consents", id] satisfies [Topic, string],
  pairingCode: (id: string) => ["pairing-codes", id] satisfies [Topic, string],
  /**
   * The Events feed's first page and an event's detail. events is not a
   * topic: activity messages keep the feed current, and a reconnect refetches
   * every query (ADR-0015 §11).
   */
  eventsPage: (query: EventsQuery & { limit?: number }) =>
    ["events", "page", query] as const,
  /** Keyed by the row's changes, so a newer row fetches the detail again. */
  eventDetail: (id: string, changes: number | undefined) =>
    ["events", "detail", id, changes ?? "unknown"] as const,
  eventStats: (range: EventRange) =>
    ["event-stats", range] satisfies [Topic, EventRange],
  /** The audit log's list, this week's numbers and the webhook (ADR-0019 §11). */
  audit: ["audit"] satisfies [Topic],
  auditList: (filters: AuditFilters) => ["audit", "list", filters] as const,
  auditStats: (since: string) => ["audit", "stats", since] as const,
  auditWebhook: ["audit", "webhook"] satisfies [Topic, string],
  /**
   * One revision of the rule set. Revisions never change, so it sits
   * outside the rules topic and is never refetched (ADR-0017 §4).
   */
  ruleRevision: (revision: number) => ["rule-revisions", revision] as const,
  /** A replay and how its calls stand now (ADR-0024 §9, §11). */
  replay: (id: string) => ["replays", id] as const,
} as const;

const segment = encodeURIComponent;

/** Every registered app, ordered by id. */
export const appsQuery = queryOptions({
  queryKey: queryKeys.apps,
  queryFn: ({ signal }): Promise<App[]> =>
    getJSON<AppList>("/api/v1/apps", signal).then((list) => list.apps),
});

/** The active app and CI tokens, by app id and newest first within an app. */
export const tokensQuery = queryOptions({
  queryKey: queryKeys.tokens,
  queryFn: ({ signal }): Promise<Token[]> =>
    getJSON<TokenList>("/api/v1/tokens", signal).then((list) => list.tokens),
});

/** The hub's members and the invites that can still be accepted. */
export const membersQuery = queryOptions({
  queryKey: queryKeys.members,
  queryFn: ({ signal }): Promise<MemberList> =>
    getJSON<MemberList>("/api/v1/members", signal),
});

/** The hub's name, retention, public URL and mail setup (ADR-0037 §5). */
export const settingsQuery = queryOptions({
  queryKey: queryKeys.settings,
  queryFn: ({ signal }): Promise<Settings> =>
    getJSON<Settings>("/api/v1/settings", signal),
});

/** The three notification channels, in the order email, Slack, webhook. */
export const notificationsQuery = queryOptions({
  queryKey: queryKeys.notifications,
  queryFn: ({ signal }): Promise<NotificationChannel[]> =>
    getJSON<Notifications>("/api/v1/notifications", signal).then(
      (list) => list.channels,
    ),
});

/** Changes the hub's name or how long it keeps events (owners). */
export function updateSettings(request: SettingsRequest): Promise<Settings> {
  return putJSON<Settings>("/api/v1/settings", request);
}

/**
 * Sets a notification channel up (owners). A Slack or webhook URL is sealed
 * by the hub and never read back: only its origin is shown.
 */
export function setNotificationChannel(
  channel: NotificationChannelName,
  request: NotificationChannelRequest,
): Promise<NotificationChannel> {
  return putJSON<NotificationChannel>(
    `/api/v1/notifications/${segment(channel)}`,
    request,
  );
}

/** Invites an address (owners). The link in the answer is shown once. */
export function inviteMember(
  email: string,
  role: Role,
): Promise<InviteCreated> {
  return postJSON<InviteCreated>("/api/v1/invites", { email, role });
}

/** Revokes a pending invite (owners). */
export function revokeInvite(id: string): Promise<unknown> {
  return deleteResource(`/api/v1/invites/${segment(id)}`);
}

/** Changes a member's role (owners). */
export function setMemberRole(id: string, role: Role): Promise<unknown> {
  return putJSON(`/api/v1/members/${segment(id)}/role`, { role });
}

/** Removes a member (owners). */
export function removeMember(id: string): Promise<unknown> {
  return deleteResource(`/api/v1/members/${segment(id)}`);
}

/** Gives a member a new sign-in link and ends their tokens (owners). */
export function resetMemberSignIn(id: string): Promise<InviteCreated> {
  return postEmpty<InviteCreated>(
    `/api/v1/members/${segment(id)}/sign-in-reset`,
  );
}

/**
 * Accepts an invite: the invite's secret is the bearer token, and the
 * answer holds the member token, shown once (ADR-0037 §3). It uses no
 * cookie and no cache: the secret is never kept.
 */
export function acceptInvite(
  secret: string,
  name: string,
): Promise<InviteAccepted> {
  return postWithBearer<InviteAccepted>(
    "/api/v1/invites/accept",
    secret,
    name === "" ? {} : { name },
  );
}

/** A pairing code's status: active, used or expired. It has no code text. */
export const pairingCodeQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.pairingCode(id),
    queryFn: ({ signal }): Promise<PairingCode> =>
      getJSON<PairingCode>(
        `/api/v1/pairing-codes/${encodeURIComponent(id)}`,
        signal,
      ),
  });

/**
 * Creates a pairing code with the default scopes. Its answer is the only one
 * that holds the code's text (ADR-0007 §4).
 */
export function createPairingCode(): Promise<PairingCode> {
  return postJSON<PairingCode>("/api/v1/pairing-codes", {});
}

/**
 * Creates a CI token for one app (ADR-0021 §3). Its answer is the only one
 * that holds the secret.
 */
export function createCIToken(app: string): Promise<CreatedToken> {
  return postJSON<CreatedToken>("/api/v1/tokens", {
    kind: "ci",
    app,
  } satisfies TokenRequest);
}

/**
 * Sets or replaces the bearer token the hub presents to the MCP server an
 * app token serves (ADR-0030 §7). The hub lists the server's tools with it
 * first and stores it only when that works, so this waits up to 10 s.
 */
export function setServerCredential(
  id: string,
  bearer: string,
): Promise<McpSync> {
  return putJSON<McpSync>(
    `/api/v1/tokens/${encodeURIComponent(id)}/server-credential`,
    { bearer } satisfies ServerCredentialRequest,
  );
}

/**
 * Starts an OAuth sign-in for the MCP server a serving token calls
 * (ADR-0034 §7). The hub finds the server's authorization server and
 * registers itself first, so this waits up to 10 s. The answer's
 * authorizationUrl carries a single-use state: it lives only as long as the
 * panel that shows it (credential spec §8.4).
 */
export function startConsent(tokenId: string): Promise<Consent> {
  return postEmpty<Consent>(
    `/api/v1/tokens/${encodeURIComponent(tokenId)}/consents`,
  );
}

/**
 * How one sign-in stands (ADR-0034 §7). gcTime 0: the authorization URL
 * leaves the cache as soon as nothing shows it (credential spec §8.4).
 */
export const consentQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.consent(id),
    queryFn: ({ signal }) =>
      getJSON<Consent>(`/api/v1/consents/${encodeURIComponent(id)}`, signal),
    gcTime: 0,
    retry: false,
  });

/** Revokes an app or CI token, for good (ADR-0007 §7). */
export function revokeToken(id: string): Promise<void> {
  return deleteResource(`/api/v1/tokens/${encodeURIComponent(id)}`);
}

/**
 * One version of an app's manifest, with the document. A version never
 * changes; the apps topic refreshes it anyway, as it sits under ["apps"].
 */
export const manifestQuery = (app: string, version: string) =>
  queryOptions({
    queryKey: queryKeys.manifest(app, version),
    queryFn: ({ signal }) =>
      getJSON<ManifestDetail>(
        `/api/v1/apps/${segment(app)}/manifests/${segment(version)}`,
        signal,
      ),
  });

/** Every stored version of an app, highest precedence first (ADR-0023 §5). */
export const manifestsQuery = (app: string) =>
  queryOptions({
    queryKey: queryKeys.manifests(app),
    queryFn: ({ signal }): Promise<ManifestSummary[]> =>
      getJSON<ManifestList>(
        `/api/v1/apps/${segment(app)}/manifests`,
        signal,
      ).then((list) => list.manifests),
  });

/**
 * Two stored versions of an app compared with the active rules that use it
 * (ADR-0023 §2). revision is the active set's, so an apply asks again.
 */
export const comparisonQuery = (
  app: string,
  from: string,
  to: string,
  revision: number,
) =>
  queryOptions({
    queryKey: queryKeys.comparison(app, from, to, revision),
    queryFn: ({ signal }) =>
      getJSON<ContractComparison>(
        `/api/v1/apps/${segment(app)}/compare?${new URLSearchParams({ from, to }).toString()}`,
        signal,
      ),
  });

/** Every active rule: running or paused, why, and its pins (ADR-0022 §9). */
export const ruleStatesQuery = queryOptions({
  queryKey: queryKeys.ruleStates,
  queryFn: ({ signal }): Promise<RuleState[]> =>
    getJSON<RuleStates>("/api/v1/rules/state", signal).then((s) => s.rules),
});

/** Holds a rule to a stored version of one app it uses (ADR-0022 §5). */
export function pinRule(
  rule: string,
  app: string,
  version: string,
): Promise<RuleState> {
  return putJSON<RuleState>(
    `/api/v1/rules/${segment(rule)}/pins/${segment(app)}`,
    { version },
  );
}

/**
 * Ends a rule's pin at an app and answers the rule's state: it can pause
 * again (ADR-0022 §5).
 */
export function unpinRule(rule: string, app: string): Promise<RuleState> {
  return deleteJSON<RuleState>(
    `/api/v1/rules/${segment(rule)}/pins/${segment(app)}`,
  );
}

/** Every app's calls and the hub's totals, from the call log (ADR-0012 §1). */
export const trafficQuery = queryOptions({
  queryKey: queryKeys.traffic,
  queryFn: ({ signal }) => getJSON<Traffic>("/api/v1/traffic", signal),
});

/** The active rule set: which apps each rule joins (ADR-0012 §9). */
export const rulesQuery = queryOptions({
  queryKey: queryKeys.rules,
  queryFn: ({ signal }) => getJSON<RuleSet>("/api/v1/rules", signal),
});

/** The revisions that added, changed or removed a rule, newest first. */
export const ruleRevisionsQuery = (rule: string, limit = 20) =>
  queryOptions({
    queryKey: queryKeys.ruleRevisions(rule, limit),
    queryFn: ({ signal }): Promise<RuleRevision[]> =>
      getJSON<RuleRevisions>(
        `/api/v1/rules/revisions?rule=${segment(rule)}&limit=${String(limit)}`,
        signal,
      ).then((r) => r.revisions),
  });

/** Every draft, by rule id (ADR-0026 §2). */
export const ruleDraftsQuery = queryOptions({
  queryKey: queryKeys.ruleDrafts,
  queryFn: ({ signal }): Promise<RuleDraft[]> =>
    getJSON<RuleDrafts>("/api/v1/rule-drafts", signal).then((d) => d.drafts),
});

/** What a preview runs against: a recorded event, or a sample. */
export type PreviewAgainst = { event: string } | { sample: RuleSample };

/**
 * The preview of a rule, saved or not (ADR-0026 §4). It is a query, so a
 * newer key aborts the request in flight, and a rules invalidation, such as
 * a pin, runs it again.
 */
export const rulePreviewQuery = (
  definition: Record<string, unknown>,
  against: PreviewAgainst,
  versions: { on: string | undefined; call: string | undefined },
) =>
  queryOptions({
    queryKey: queryKeys.rulePreview(
      definition,
      against,
      versions.on,
      versions.call,
    ),
    queryFn: ({ signal }) =>
      postJSON<RulePreview>(
        "/api/v1/rules/preview",
        { rule: definition, ...against },
        signal,
      ),
    gcTime: 30_000,
  });

/** Saves a draft; 409 draft_stale when its base is behind (ADR-0026 §2). */
export function saveRuleDraft(
  rule: string,
  request: RuleDraftRequest,
): Promise<RuleDraft> {
  return putJSON<RuleDraft>(`/api/v1/rule-drafts/${segment(rule)}`, request);
}

/** Discards a draft; 404 draft_not_found when it is already gone. */
export function discardRuleDraft(rule: string): Promise<void> {
  return deleteResource(`/api/v1/rule-drafts/${segment(rule)}`);
}

/** Pauses a rule by hand (ADR-0022 §9). */
export function pauseRule(rule: string): Promise<RuleState> {
  return postJSON<RuleState>(`/api/v1/rules/${segment(rule)}/pause`, {});
}

/** Resumes a rule; 422 rule_incompatible when it still breaks. */
export function resumeRule(rule: string): Promise<RuleState> {
  return postJSON<RuleState>(`/api/v1/rules/${segment(rule)}/resume`, {});
}

/**
 * One revision of the rule set, 0 being the empty one. Kept for good: the
 * Events page compares a call's revision with the active one (spec §12.3).
 */
export const ruleRevisionQuery = (revision: number) =>
  queryOptions({
    queryKey: queryKeys.ruleRevision(revision),
    queryFn: ({ signal }) =>
      getJSON<RuleSet>(`/api/v1/rules/revisions/${String(revision)}`, signal),
    gcTime: Infinity,
  });

/** What a replay would take, and why any call would be skipped. */
export function replayPlan(request: ReplayRequest): Promise<ReplayPlan> {
  return postJSON<ReplayPlan>("/api/v1/replays/plan", request);
}

/** Starts a replay. The hub selects again, so its calls can differ. */
export function startReplay(request: ReplayRequest): Promise<ReplayStarted> {
  return postJSON<ReplayStarted>("/api/v1/replays", request);
}

/**
 * A replay and its progress. Nothing publishes replays: the page reads it
 * again as activity arrives (ADR-0024 §5).
 */
export const replayQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.replay(id),
    queryFn: ({ signal }) =>
      getJSON<Replay>(`/api/v1/replays/${segment(id)}`, signal),
  });

/** A range of the Events header and chart (ADR-0015 §6). */
export type EventRange = NonNullable<EventStatsQuery["range"]>;

/**
 * The filters of GET /api/v1/events, combined with AND (ADR-0015 §4). Unset
 * members don't filter.
 */
export interface EventsQuery {
  app?: string | undefined;
  rule?: string | undefined;
  /** Events whose <app>.<event> is this one exactly (ADR-0026 §5). */
  on?: string | undefined;
  /** The statuses to show; empty or unset shows every status. */
  status?: readonly EventStatus[] | undefined;
  q?: string | undefined;
}

/** The query string of GET /api/v1/events, with before and limit. */
export function eventsPath(
  query: EventsQuery,
  before?: string,
  limit?: number,
): string {
  const params = new URLSearchParams();
  if (query.app !== undefined) params.set("app", query.app);
  if (query.rule !== undefined) params.set("rule", query.rule);
  if (query.on !== undefined) params.set("on", query.on);
  if (query.status !== undefined && query.status.length > 0)
    params.set("status", query.status.join(","));
  if (query.q !== undefined && query.q !== "") params.set("q", query.q);
  if (before !== undefined) params.set("before", before);
  if (limit !== undefined) params.set("limit", String(limit));
  const qs = params.toString();
  return qs === "" ? "/api/v1/events" : `/api/v1/events?${qs}`;
}

/** One page of events, newest first, older than before when it is set. */
export function fetchEventsPage(
  query: EventsQuery,
  before?: string,
  signal?: AbortSignal,
  limit?: number,
): Promise<EventPage> {
  return getJSON<EventPage>(eventsPath(query, before, limit), signal);
}

/**
 * The feed's first page. It is dropped as soon as nothing shows it, so a
 * filter the user returns to starts from a fresh page.
 */
export const eventsPageQuery = (query: EventsQuery) =>
  queryOptions({
    queryKey: queryKeys.eventsPage(query),
    queryFn: ({ signal }) => fetchEventsPage(query, undefined, signal),
    gcTime: 0,
  });

/**
 * The newest events of one on, for the preview's picker (ADR-0026 §5). It
 * is its own query: picking an event isn't the live feed, so it refetches
 * only when asked.
 */
export const recentEventsQuery = (on: string, limit = 10) =>
  queryOptions({
    queryKey: queryKeys.eventsPage({ on, limit }),
    queryFn: ({ signal }) => fetchEventsPage({ on }, undefined, signal, limit),
  });

/** One event's payload, inputs and responses (ADR-0015 §5). */
export const eventDetailQuery = (id: string, changes: number | undefined) =>
  queryOptions({
    queryKey: queryKeys.eventDetail(id, changes),
    queryFn: ({ signal }) =>
      getJSON<EventDetail>(`/api/v1/events/${segment(id)}`, signal),
    gcTime: 30_000,
  });

/** The Events header's numbers and its chart (ADR-0015 §6). */
export const eventStatsQuery = (range: EventRange) =>
  queryOptions({
    queryKey: queryKeys.eventStats(range),
    queryFn: ({ signal }) =>
      getJSON<EventStats>(`/api/v1/event-stats?range=${range}`, signal),
  });

/**
 * What the actor filter takes: one actor, or "operator,member", the People
 * chip (ADR-0037 §7: `actor` is a comma-separated list).
 */
export type AuditActorFilter = AuditActor | "operator,member";

/**
 * The filters of GET /api/v1/audit and its export, combined with AND
 * (ADR-0019 §6). Unset members don't filter.
 */
export interface AuditFilters {
  actor?: AuditActorFilter | undefined;
  kind?: string | undefined;
  app?: string | undefined;
  q?: string | undefined;
}

/** The query string of the filters, with before when it is set. */
function auditParams(filters: AuditFilters, before?: number): string {
  const params = new URLSearchParams();
  if (filters.actor !== undefined) params.set("actor", filters.actor);
  if (filters.kind !== undefined) params.set("kind", filters.kind);
  if (filters.app !== undefined) params.set("app", filters.app);
  if (filters.q !== undefined && filters.q !== "") params.set("q", filters.q);
  if (before !== undefined) params.set("before", String(before));
  return params.toString();
}

/** GET /api/v1/audit with the filters and before. */
export function auditPath(filters: AuditFilters, before?: number): string {
  const qs = auditParams(filters, before);
  return qs === "" ? "/api/v1/audit" : `/api/v1/audit?${qs}`;
}

/** The CSV export of the entries that match (ADR-0019 §7). */
export function auditExportPath(filters: AuditFilters): string {
  const qs = auditParams(filters);
  return qs === "" ? "/api/v1/audit/export" : `/api/v1/audit/export?${qs}`;
}

/**
 * The audit log, newest first, a page at a time: each page's next is the
 * before of the one after it. The audit topic refetches the loaded pages
 * from the first, so new entries arrive at the top.
 */
export const auditListQuery = (filters: AuditFilters) =>
  infiniteQueryOptions({
    queryKey: queryKeys.auditList(filters),
    queryFn: ({ pageParam, signal }) =>
      getJSON<AuditPage>(auditPath(filters, pageParam), signal),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    gcTime: 0,
  });

/** How many entries were made since a time, by actor (ADR-0019 §6). */
export const auditStatsQuery = (since: string) =>
  queryOptions({
    queryKey: queryKeys.auditStats(since),
    queryFn: ({ signal }) =>
      getJSON<AuditStats>(
        `/api/v1/audit/stats?since=${encodeURIComponent(since)}`,
        signal,
      ),
  });

/** Where the audit log streams to, and how far it got (ADR-0019 §8). */
export const auditWebhookQuery = queryOptions({
  queryKey: queryKeys.auditWebhook,
  queryFn: ({ signal }) =>
    getJSON<AuditWebhook>("/api/v1/audit/webhook", signal),
});

/** Saves the webhook's settings and answers them with its progress. */
export function saveAuditWebhook(
  request: AuditWebhookRequest,
): Promise<AuditWebhook> {
  return putJSON<AuditWebhook>("/api/v1/audit/webhook", request);
}

/**
 * The dashboard's query client. Data stays fresh until the stream says it
 * changed, so nothing refetches on focus or reconnect. A 4xx is not retried.
 */
export function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: Infinity,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: (failures, error) =>
          failures < 1 && !(error instanceof ApiError && error.status < 500),
      },
    },
  });
}
