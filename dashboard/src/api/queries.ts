import type {
  App,
  AppList,
  ManifestDetail,
  PairingCode,
  RuleSet,
  Token,
  TokenList,
  Topic,
  Traffic,
} from "@koopla/spec/types";
import { QueryClient, queryOptions } from "@tanstack/react-query";
import { deleteResource, getJSON, postJSON } from "./client.js";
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
  tokens: ["tokens"] satisfies [Topic],
  pairingCode: (id: string) => ["pairing-codes", id] satisfies [Topic, string],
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
