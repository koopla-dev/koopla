/**
 * What the upstream answered → what the adapter answers (ADR-0037 §6). Pure.
 *
 * @module
 */
import { ActionError } from "@koopla/sdk";
import { invalidParams } from "./request.js";

/** The most of an upstream's error body that goes into `data`. */
export const maxBodyChars = 4096;

/**
 * The call's result: the upstream's JSON body, or `null` for no content.
 *
 * @throws {ActionError} for any status that isn't 2xx, and for a 2xx body
 *   that isn't JSON.
 */
export function answer(
  operation: string,
  status: number,
  text: string,
): unknown {
  if (status >= 200 && status <= 299) {
    if (text.trim() === "") return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ActionError(
        502,
        `${operation} answered ${String(status)} with a body that isn't JSON`,
        { status, body: excerpt(text) },
      );
    }
  }
  if (status === 400 || status === 422) {
    throw new ActionError(
      invalidParams,
      `${operation} refused the input: ${String(status)}`,
      { status, body: excerpt(text) },
    );
  }
  throw new ActionError(status, `${operation} answered ${String(status)}`, {
    status,
    body: excerpt(text),
  });
}

/** An error body: parsed as JSON when it is, else text, cut to 4 KiB. */
export function excerpt(text: string): unknown {
  if (text.length <= maxBodyChars) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text.slice(0, maxBodyChars);
}

/** Whether a failed `fetch` reached the upstream's request line. */
export type Reach =
  /** Nothing was sent: DNS, connection refused, TLS. */
  | "not_reached"
  /** The request may have run: a reset, or no answer in time. */
  | "unknown";

// The errors a connection fails with before it sends the request.
const notReached = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ERR_INVALID_URL",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_SSL_WRONG_VERSION_NUMBER",
]);

/** Classifies a failed `fetch`. Anything it doesn't know is "unknown". */
export function reach(error: unknown): Reach {
  for (
    let e: unknown = error, depth = 0;
    e instanceof Error && depth < 4;
    depth++
  ) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && notReached.has(code)) {
      return "not_reached";
    }
    e = e.cause;
  }
  return "unknown";
}

/** The ActionError for a failed `fetch` that is not "no answer". */
export function failure(operation: string, how: Reach): ActionError {
  return how === "not_reached"
    ? new ActionError(502, `${operation}: the upstream could not be reached`, {
        status: null,
        body: null,
      })
    : new ActionError(504, `${operation}: the upstream gave no answer`, {
        status: null,
        body: null,
      });
}
