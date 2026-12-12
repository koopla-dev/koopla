/**
 * The serving core behind app.fetch: a Fetch API handler for the hub's calls
 * (ADR-0011 §5). It uses only Request, Response and Web Crypto, so it runs on
 * Node, Bun, Deno and edge runtimes.
 *
 * @module
 */
import { verify, VerifyCode, type VerifyResult } from "@koopla/spec/callsig";
import type problemCodes from "@koopla/spec/problem-codes.json";
import { maxBodyBytes, type Calls } from "./call.js";
import type { Logger } from "./config.js";
import type { Contract } from "./manifest.js";

export { maxBodyBytes };

/** The hub's public keys, which the app fetches again when none verifies. */
export interface CallKeys {
  current(): readonly string[];
  /** Fetches the keys again. False when it may not yet, or can't. */
  refresh(): Promise<boolean>;
}

/** What serving needs from a connected app. */
export interface Connection {
  readonly contract: Contract;
  readonly keys: CallKeys;
}

export interface ServeOptions {
  /** The app id, which signatures are made for. */
  readonly app: string;
  /** Runs each call once it passed the HTTP steps. */
  readonly calls: Calls;
  /** Resolves when the app is connected, connecting it if it isn't. */
  readonly connection: () => Promise<Connection>;
  readonly logger: Logger;
}

/**
 * Returns the Fetch handler that serves the hub's calls: the HTTP steps 1 to
 * 4 of ADR-0011 §5, then the call itself through Calls.
 */
export function serve(
  options: ServeOptions,
): (request: Request) => Promise<Response> {
  const { app, calls, logger } = options;

  return async (request) => {
    // 1. The method.
    if (request.method !== "POST") {
      return problem(
        405,
        "method_not_allowed",
        "The hub's calls are POST requests.",
        {
          allow: "POST",
        },
      );
    }

    // 2. The connection.
    let connection: Connection;
    try {
      connection = await options.connection();
    } catch (error) {
      logger.error("Can't connect to the hub, so a call was refused with 503", {
        error,
      });
      return problem(
        503,
        "not_connected",
        "The app isn't connected to its hub yet.",
      );
    }

    // 3. The body's size, read as bytes.
    const body = await readBody(request);
    if (body === undefined) {
      return problem(
        413,
        "too_large",
        `The body is larger than ${String(maxBodyBytes)} bytes.`,
      );
    }

    // 4. The signature, before the body is parsed.
    const verified = await checkSignature(
      app,
      connection.keys,
      request.headers,
      body,
    );
    if (!verified.ok) {
      return problem(
        401,
        "signature_invalid",
        verified.message,
        {},
        { reason: verified.code },
      );
    }

    // 5 to 11: the call.
    const outcome = await calls.run(body, connection.contract, request.signal);
    if (outcome.kind === "replayed") {
      return problem(
        409,
        "call_replayed",
        `Attempt ${String(outcome.attempt)} of the call ${outcome.id} has already run.`,
      );
    }
    return new Response(outcome.body, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

/** Verifies the call, fetching the keys again once when none verifies. */
async function checkSignature(
  app: string,
  keys: CallKeys,
  headers: Headers,
  body: Uint8Array,
): Promise<VerifyResult> {
  const check = (): Promise<VerifyResult> =>
    verify({ publicKeys: keys.current(), endpoint: app, headers, body });
  const result = await check();
  if (
    !result.ok &&
    result.code === VerifyCode.NoMatchingSignature &&
    (await keys.refresh())
  ) {
    return check();
  }
  return result;
}

/**
 * A problem code spec/problem-codes.json lists for apps. The import is for its
 * type only, so nothing reads the file at run time.
 */
type ProblemCode = {
  [C in keyof Codes]: Codes[C]["status"] extends { app: number } ? C : never;
}[keyof Codes];
type Codes = (typeof problemCodes)["codes"];

/** An RFC 9457 problem, like the hub's own. It carries nothing secret. */
function problem(
  status: number,
  code: ProblemCode,
  detail: string,
  headers: Record<string, string> = {},
  extra: Record<string, unknown> = {},
): Response {
  const body = {
    type: `https://koopla.dev/docs/errors/${code.replaceAll("_", "-")}`,
    title: code,
    status,
    detail,
    code,
    ...extra,
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/problem+json", ...headers },
  });
}

/** Reads the body as bytes, or undefined when it is over 1 MiB. */
async function readBody(request: Request): Promise<Uint8Array | undefined> {
  if (request.body === null) {
    return new Uint8Array();
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> =
    request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.length;
    if (size > maxBodyBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}
