import type { Problem } from "@koopla/spec/types";
import { ApiError, NetworkError } from "./errors.js";

/**
 * GETs a JSON body from the hub's API, on the dashboard's own origin. The
 * session cookie travels with it (ADR-0007 §3).
 */
export async function getJSON<T>(
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await send(path, {
    headers: { Accept: "application/json" },
    ...(signal && { signal }),
  });
  return (await response.json()) as T;
}

/**
 * POSTs a JSON body and returns the JSON answer. An aborted signal cancels
 * the request, as a newer preview does (ADR-0026 §10).
 */
export async function postJSON<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await send(path, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal && { signal }),
  });
  return (await response.json()) as T;
}

/** POSTs with no body, for a route that takes none, and returns the JSON answer. */
export async function postEmpty<T>(path: string): Promise<T> {
  const response = await send(path, {
    method: "POST",
    headers: { Accept: "application/json" },
  });
  return (await response.json()) as T;
}

/**
 * POSTs a JSON body with a secret as the bearer token, for the one route
 * whose credential is in the request: accepting an invite (ADR-0038 §3).
 */
export async function postWithBearer<T>(
  path: string,
  secret: string,
  body: unknown,
): Promise<T> {
  const response = await send(path, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify(body),
  });
  return (await response.json()) as T;
}

/** PUTs a JSON body and returns the JSON answer. */
export async function putJSON<T>(path: string, body: unknown): Promise<T> {
  const response = await send(path, {
    method: "PUT",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await response.json()) as T;
}

/** DELETEs a resource and returns the JSON answer. */
export async function deleteJSON<T>(path: string): Promise<T> {
  const response = await send(path, {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });
  return (await response.json()) as T;
}

/** DELETEs a resource. The hub answers 204, with no body. */
export async function deleteResource(path: string): Promise<void> {
  await send(path, {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });
}

/**
 * Signs in: trades the operator token for an HttpOnly session cookie, so no
 * script keeps the token (ADR-0007 §3). Resolves on 204.
 */
export async function createSession(operatorToken: string): Promise<void> {
  await send("/api/v1/session", {
    method: "POST",
    headers: {
      Accept: "application/problem+json",
      Authorization: `Bearer ${operatorToken}`,
    },
  });
}

/**
 * Signs out: ends the session and clears its cookie (ADR-0007 §3). The hub
 * answers 204.
 */
export async function deleteSession(): Promise<void> {
  await deleteResource("/api/v1/session");
}

/** fetch for the API: a network failure or a non-2xx answer throws. */
async function send(path: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (cause) {
    throw new NetworkError(cause);
  }
  if (!response.ok)
    throw new ApiError(response.status, await problem(response));
  return response;
}

async function problem(response: Response): Promise<Problem | undefined> {
  if (response.headers.get("Content-Type") !== "application/problem+json") {
    return undefined;
  }
  try {
    return (await response.json()) as Problem;
  } catch {
    return undefined;
  }
}
