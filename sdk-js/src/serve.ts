/**
 * The serving core behind app.fetch: a Fetch API handler for the hub's calls
 * (ADR-0011 §5). It uses only Request, Response and Web Crypto, so it runs on
 * Node, Bun, Deno and edge runtimes.
 *
 * @module
 */
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { verify, VerifyCode, type VerifyResult } from "@koopla/spec/callsig";
import type problemCodes from "@koopla/spec/problem-codes.json";
import { actionInput, actionOutput, checkCall } from "@koopla/spec/validate";
import type { Logger } from "./config.js";
import { ActionError, type Problem } from "./errors.js";
import type { Contract } from "./manifest.js";
import { ReplayCache } from "./replay.js";
import { parse } from "./schema.js";

/** One call of an action, as its handler sees it. */
export interface Call {
  /** The call's id, the same on every attempt (spec §7). */
  readonly id: string;
  /** 1 on the first try, then one more on each retry. */
  readonly attempt: number;
  /** The rule that made the call. */
  readonly rule: string | undefined;
  /** The id of the event that triggered the rule. */
  readonly event: string | undefined;
  /** Aborts when the hub hangs up. */
  readonly signal: AbortSignal;
}

/** A declared action: its schema in code and its handler. */
export interface Action {
  readonly schema: StandardSchemaV1;
  readonly handler: (input: unknown, call: Call) => unknown;
}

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
  readonly actions: ReadonlyMap<string, Action>;
  /** Resolves when the app is connected, connecting it if it isn't. */
  readonly connection: () => Promise<Connection>;
  readonly logger: Logger;
}

/** The largest body the app takes, and the largest it answers with. */
export const maxBodyBytes = 1024 * 1024;

const rpc = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

/** The JSON-RPC request a call carries, once checkCall has passed it. */
interface CallRequest {
  readonly id: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly meta: {
    readonly attempt: number;
    readonly rule?: string;
    readonly event?: string;
  };
}

/** Returns the Fetch handler that serves the hub's calls. */
export function serve(
  options: ServeOptions,
): (request: Request) => Promise<Response> {
  const { app, actions, logger } = options;
  const replays = new ReplayCache();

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

    // 5. JSON.
    let doc: unknown;
    try {
      doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      return rpcError(
        null,
        rpc.parseError,
        "Parse error: the body isn't JSON.",
      );
    }

    // 6. A JSON-RPC request.
    const problems = callProblems(doc);
    if (problems.length > 0) {
      const id = (doc as { id?: unknown } | null)?.id;
      return rpcError(
        typeof id === "string" ? id : null,
        rpc.invalidRequest,
        "Invalid request.",
        {
          problems,
        },
      );
    }
    const call = doc as CallRequest;
    const { id, method } = call;
    const { attempt } = call.meta;

    // 7. Replays.
    if (replays.has(id, attempt)) {
      return replayed(id, attempt);
    }

    // 8. The action.
    const action = actions.get(method);
    if (action === undefined) {
      return rpcError(
        id,
        rpc.methodNotFound,
        `Method not found: ${app} has no action ${method}.`,
      );
    }

    // 9. The input: the contract, then the code's schema.
    const refused = connection.contract.check(actionInput(method), call.params);
    if (refused.length > 0) {
      return rpcError(id, rpc.invalidParams, "Invalid params.", {
        problems: refused,
      });
    }
    const parsed = await parse(action.schema, call.params);
    if (!parsed.ok) {
      logger.warn(
        `The code's schema for ${method} refused an input that koopla.json's contract accepts`,
        { call: id, action: method, problems: locations(parsed.problems) },
      );
      return rpcError(id, rpc.invalidParams, "Invalid params.", {
        problems: parsed.problems,
      });
    }

    // 10. The handler.
    if (!replays.add(id, attempt)) {
      return replayed(id, attempt);
    }
    let result: unknown;
    try {
      result = await action.handler(parsed.value, {
        id,
        attempt,
        rule: call.meta.rule,
        event: call.meta.event,
        signal: request.signal,
      });
    } catch (error) {
      if (error instanceof ActionError) {
        return answer(id, method, logger, attempt, {
          error: {
            code: error.code,
            message: error.message,
            ...(error.data === undefined ? {} : { data: error.data }),
          },
        });
      }
      logger.error(`The action ${method} failed`, {
        call: id,
        action: method,
        attempt,
        error,
      });
      return rpcError(id, rpc.internalError, "Internal error.");
    }

    // 11. The output.
    return answer(
      id,
      method,
      logger,
      attempt,
      { result: result ?? null },
      connection.contract,
    );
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

/** A request's problems: checkCall's, or that it is a response. */
function callProblems(doc: unknown): readonly Problem[] {
  const problems = checkCall(doc);
  if (
    problems.length > 0 ||
    (typeof doc === "object" && doc !== null && "method" in doc)
  ) {
    return problems;
  }
  return [
    {
      code: "schema",
      at: "",
      message: "the message is a response, not a request",
    },
  ];
}

/**
 * Serialises a result or an ActionError's answer. It is -32603 when it can't
 * be serialised or is over 1 MiB. A result that breaks the contract is sent,
 * with a warning (ADR-0011 §2).
 */
function answer(
  id: string,
  method: string,
  logger: Logger,
  attempt: number,
  outcome: { readonly result: unknown } | { readonly error: object },
  contract?: Contract,
): Response {
  let text: string;
  try {
    text = JSON.stringify({ jsonrpc: "2.0", id, ...outcome });
  } catch (error) {
    logger.error(`The action ${method}'s answer can't be serialised as JSON`, {
      call: id,
      action: method,
      attempt,
      error,
    });
    return rpcError(id, rpc.internalError, "Internal error.");
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > maxBodyBytes) {
    logger.error(
      `The action ${method}'s answer is larger than ${String(maxBodyBytes)} bytes`,
      {
        call: id,
        action: method,
        attempt,
        bytes: bytes.length,
      },
    );
    return rpcError(id, rpc.internalError, "Internal error.");
  }
  if (contract !== undefined) {
    const sent = (JSON.parse(text) as { result: unknown }).result;
    const problems = contract.check(actionOutput(method), sent);
    if (problems.length > 0) {
      logger.warn(
        `The action ${method}'s output breaks koopla.json's contract. It was sent, and the hub records it as output_invalid`,
        { call: id, action: method, problems: locations(problems) },
      );
    }
  }
  return new Response(bytes, {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function rpcError(
  id: string | null,
  code: number,
  message: string,
  data?: object,
): Response {
  const error =
    data === undefined ? { code, message } : { code, message, data };
  return Response.json({ jsonrpc: "2.0", id, error });
}

function replayed(id: string, attempt: number): Response {
  return problem(
    409,
    "call_replayed",
    `Attempt ${String(attempt)} of the call ${id} has already run.`,
  );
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

/** Where problems are and what kind, without the values: logs carry no body. */
function locations(
  problems: readonly Problem[],
): { at: string; code: string }[] {
  return problems.map(({ at, code }) => ({ at, code }));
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
