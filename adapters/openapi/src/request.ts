/**
 * A route and an input → the upstream request (ADR-0037 §6). Pure.
 *
 * @module
 */
import { ActionError } from "@koopla/sdk";
import type { Route } from "./translate.js";

/** What `fetch` takes, with the one setting that must never change. */
export interface UpstreamRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
  /** A redirect would carry the config's headers to wherever it points. */
  readonly redirect: "manual";
}

/** JSON-RPC's "invalid params": the hub never retries it. */
export const invalidParams = -32602;

/**
 * Builds the request for one call.
 *
 * @param server The upstream's base URL, with `${NAME}` filled in.
 * @param headers The config's headers, with `${NAME}` filled in.
 * @throws {ActionError} -32602 for a path parameter that would reach another
 *   path: `.` and `..`, which the URL parser resolves as dot segments.
 */
export function buildRequest(
  route: Route,
  input: unknown,
  server: string,
  headers: Readonly<Record<string, string>>,
): UpstreamRequest {
  const values = (
    typeof input === "object" && input !== null ? input : {}
  ) as Record<string, unknown>;

  let path = route.path;
  for (const parameter of route.parameters) {
    if (parameter.in !== "path") continue;
    const parts = list(values[parameter.name]);
    if (parts.some((part) => part === "." || part === "..")) {
      throw new ActionError(
        invalidParams,
        `${route.operation}: the path parameter "${parameter.name}" is a dot segment, which would reach another path`,
      );
    }
    path = path.replaceAll(`{${parameter.name}}`, () =>
      parts.map(encodeURIComponent).join(","),
    );
  }

  const query: string[] = [];
  for (const parameter of route.parameters) {
    if (parameter.in !== "query") continue;
    for (const part of list(values[parameter.name])) {
      query.push(
        `${encodeURIComponent(parameter.name)}=${encodeURIComponent(part)}`,
      );
    }
  }

  const hasBody = route.body && values["body"] !== undefined;
  return {
    url: `${server.replace(/\/+$/, "")}${path}${query.length === 0 ? "" : `?${query.join("&")}`}`,
    method: route.method,
    headers: {
      ...headers,
      Accept: "application/json",
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
    },
    body: hasBody ? JSON.stringify(values["body"]) : undefined,
    redirect: "manual",
  };
}

/** A parameter's values as text: a list's items, or the one value. */
function list(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  return (Array.isArray(value) ? (value as unknown[]) : [value]).map(String);
}
