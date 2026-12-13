/**
 * /oauth/result's query (dashboard-oauth-result.md §1, ADR-0034 §5):
 * ?outcome=connected|failed&app=<app>&reason=<reason>. Anyone can make this
 * link, so each value is kept only when it is in its closed set or matches
 * the app id pattern, and everything else is dropped.
 */
export interface OAuthResultSearch {
  outcome?: Outcome | undefined;
  /** Only means something with failed. */
  reason?: Reason | undefined;
  app?: string | undefined;
}

export const OUTCOMES = ["connected", "failed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** The Consent's reasons (hub-api.schema.json, ADR-0034 §5). */
export const REASONS = [
  "denied",
  "refused",
  "token_request_failed",
  "tools_unlisted",
  "expired",
] as const;
export type Reason = (typeof REASONS)[number];

/**
 * manifest.schema.json's appId. test/oauth-result.test.ts checks both
 * against the schema, so they can't drift from the spec.
 */
export const APP_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
export const APP_ID_MAX = 63;

const oneOf = <T extends string>(
  set: readonly T[],
  value: unknown,
): T | undefined =>
  typeof value === "string" && (set as readonly string[]).includes(value)
    ? (value as T)
    : undefined;

export function oauthResultSearch(
  search: Record<string, unknown>,
): OAuthResultSearch {
  const app = search["app"];
  // Every member is set, undefined when dropped: the router merges a
  // route's search over the root's, which still holds what the URL said.
  return {
    outcome: oneOf(OUTCOMES, search["outcome"]),
    reason: oneOf(REASONS, search["reason"]),
    app:
      typeof app === "string" && app.length <= APP_ID_MAX && APP_ID.test(app)
        ? app
        : undefined,
  };
}
