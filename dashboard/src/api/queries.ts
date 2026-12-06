import type { App, AppList, Topic } from "@koopla/spec/types";
import { QueryClient, queryOptions } from "@tanstack/react-query";
import { getJSON } from "./client.js";
import { ApiError } from "./errors.js";

/**
 * Query keys start with the stream's topic, so an invalidate message for a
 * topic refetches every query under it (ADR-0008 §6).
 */
export const queryKeys = {
  apps: ["apps"] satisfies [Topic],
} as const;

/** Every registered app, ordered by id. */
export const appsQuery = queryOptions({
  queryKey: queryKeys.apps,
  queryFn: ({ signal }): Promise<App[]> =>
    getJSON<AppList>("/api/v1/apps", signal).then((list) => list.apps),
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
