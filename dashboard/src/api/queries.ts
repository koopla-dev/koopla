import type {
  App,
  AppList,
  AuditActor,
  AuditPage,
  AuditStats,
  AuditWebhook,
  AuditWebhookRequest,
  EventDetail,
  EventPage,
  EventStats,
  EventStatsQuery,
  EventStatus,
  ManifestDetail,
  ManifestList,
  PairingCode,
  PinRequest,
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
  Token,
  TokenList,
  Topic,
  Traffic,
} from "@koopla/spec/types";
import {
  infiniteQueryOptions,
  QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { deleteResource, getJSON, postJSON, putJSON } from "./client.js";
import { ApiError } from "./errors.js";

/**
 * Query keys start with the stream's topic, so an invalidate message for a
 * topic refetches every query under it (ADR-0008 §6, ADR-0012 §8).
 */
export const queryKeys = {
  apps: ["apps"] satisfies [Topic],
  manifest: (app: string, version: string) =>
    ["apps", app, "manifests", version] as const,
  traffic: ["traffic"] satisfies [Topic],
  rules: ["rules"] satisfies [Topic],
  /** Pauses, pins and held events (ADR-0022 §9). */
  ruleStates: ["rules", "state"] satisfies [Topic, string],
  /** The revisions that changed one rule (ADR-0023 §6). */
  ruleRevisions: (rule: string, limit: number) =>
    ["rules", "revisions", rule, limit] as const,
  /**
   * A preview: the rule as shown or typed, what it runs against, and the
   * versions of both apps, so a publish asks again (ADR-0023 §4).
   */
  rulePreview: (
    definition: unknown,
    against: PreviewAgainst,
    onVersion: string | undefined,
    callVersion: string | undefined,
  ) =>
    ["rules", "preview", definition, against, onVersion, callVersion] as const,
  ruleDrafts: ["rule-drafts"] satisfies [Topic],
  /** An app's stored versions, for the pin picker. */
  manifests: (app: string) => ["apps", app, "manifests"] as const,
  tokens: ["tokens"] satisfies [Topic],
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
} as const;

const segment = encodeURIComponent;

/** Every registered app, ordered by id. */
export const appsQuery = queryOptions({
  queryKey: queryKeys.apps,
  queryFn: ({ signal }): Promise<App[]> =>
    getJSON<AppList>("/api/v1/apps", signal).then((list) => list.apps),
});

/** The active app tokens, by app id and newest first within an app. */
export const tokensQuery = queryOptions({
  queryKey: queryKeys.tokens,
  queryFn: ({ signal }): Promise<Token[]> =>
    getJSON<TokenList>("/api/v1/tokens", signal).then((list) => list.tokens),
});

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

/** Revokes an app token, for good (ADR-0007 §7). */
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

/** Each active rule's pauses, pins and held events, by id (ADR-0022 §9). */
export const ruleStatesQuery = queryOptions({
  queryKey: queryKeys.ruleStates,
  queryFn: ({ signal }) => getJSON<RuleStates>("/api/v1/rules/state", signal),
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

/** Every draft, by rule id (ADR-0023 §2). */
export const ruleDraftsQuery = queryOptions({
  queryKey: queryKeys.ruleDrafts,
  queryFn: ({ signal }): Promise<RuleDraft[]> =>
    getJSON<RuleDrafts>("/api/v1/rule-drafts", signal).then((d) => d.drafts),
});

/** What a preview runs against: a recorded event, or a sample. */
export type PreviewAgainst = { event: string } | { sample: RuleSample };

/**
 * The preview of a rule, saved or not (ADR-0023 §4). It is a query, so a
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

/** An app's stored versions, newest first. */
export const manifestsQuery = (app: string) =>
  queryOptions({
    queryKey: queryKeys.manifests(app),
    queryFn: ({ signal }) =>
      getJSON<ManifestList>(`/api/v1/apps/${segment(app)}/manifests`, signal),
  });

/** Saves a draft; 409 draft_stale when its base is behind (ADR-0023 §2). */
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

/** Holds a rule to a stored version of one of its apps. */
export function pinRule(
  rule: string,
  app: string,
  version: string,
): Promise<RuleState> {
  return putJSON<RuleState>(
    `/api/v1/rules/${segment(rule)}/pins/${segment(app)}`,
    { version } satisfies PinRequest,
  );
}

/** Ends a pin; the rule may pause again (ADR-0022 §5). */
export function unpinRule(rule: string, app: string): Promise<void> {
  return deleteResource(`/api/v1/rules/${segment(rule)}/pins/${segment(app)}`);
}

/** A range of the Events header and chart (ADR-0015 §6). */
export type EventRange = NonNullable<EventStatsQuery["range"]>;

/**
 * The filters of GET /api/v1/events, combined with AND (ADR-0015 §4). Unset
 * members don't filter.
 */
export interface EventsQuery {
  app?: string | undefined;
  rule?: string | undefined;
  /** Events whose <app>.<event> is this one exactly (ADR-0023 §5). */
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
 * The newest events of one on, for the preview's picker (ADR-0023 §5). It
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
 * The filters of GET /api/v1/audit and its export, combined with AND
 * (ADR-0019 §6). Unset members don't filter.
 */
export interface AuditFilters {
  actor?: AuditActor | undefined;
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
