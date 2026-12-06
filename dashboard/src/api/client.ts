import type { Problem } from "@koopla/spec/types";
import { ApiError, NetworkError } from "./errors.js";

/**
 * GETs a JSON body from the hub's API, on the dashboard's own origin. This is
 * the only code that calls fetch for the API; BORG-394 adds credentials here.
 */
export async function getJSON<T>(
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: { Accept: "application/json" },
      ...(signal && { signal }),
    });
  } catch (cause) {
    throw new NetworkError(cause);
  }
  if (!response.ok)
    throw new ApiError(response.status, await problem(response));
  return (await response.json()) as T;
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
