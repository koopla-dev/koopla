/**
 * Running one of the hub's calls, whatever carried it: steps 5 to 11 of
 * ADR-0011 §5 (parse, check, replays, the action, its input, the handler and
 * its output). app.fetch runs them after its HTTP steps, and a websocket
 * app's socket runs them on each call frame (ADR-0031 §7). It uses only Web
 * APIs.
 *
 * @module
 */
import type { StandardSchemaV1 } from "@standard-schema/spec";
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

/** The largest message the app takes, and the largest it answers with. */
export const maxBodyBytes = 1024 * 1024;

/** What running a call came to. */
export type CallOutcome =
  /** A JSON-RPC response to send back, as UTF-8 JSON. */
  | { readonly kind: "answer"; readonly body: Uint8Array }
  /** The attempt has already run here, so nothing ran and nothing answers. */
  | {
      readonly kind: "replayed";
      readonly id: string;
      readonly attempt: number;
    };

export interface CallsOptions {
  readonly app: string;
  readonly actions: ReadonlyMap<string, Action>;
  readonly logger: Logger;
}

/**
 * Runs calls. One per app, so its replay cache sees every call the app
 * takes, whatever carried it.
 */
export class Calls {
  private readonly replays = new ReplayCache();

  constructor(private readonly options: CallsOptions) {}

  /**
   * Runs one call from its message's bytes, against the app's contract.
   * signal aborts when whatever carried the call hangs up.
   */
  async run(
    body: Uint8Array,
    contract: Contract,
    signal: AbortSignal,
  ): Promise<CallOutcome> {
    const { app, actions, logger } = this.options;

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
        { problems },
      );
    }
    const call = doc as CallRequest;
    const { id, method } = call;
    const { attempt } = call.meta;

    // 7. Replays.
    if (this.replays.has(id, attempt)) {
      return { kind: "replayed", id, attempt };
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
    const refused = contract.check(actionInput(method), call.params);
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
    if (!this.replays.add(id, attempt)) {
      return { kind: "replayed", id, attempt };
    }
    let result: unknown;
    try {
      result = await action.handler(parsed.value, {
        id,
        attempt,
        rule: call.meta.rule,
        event: call.meta.event,
        signal,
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
      contract,
    );
  }
}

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
): CallOutcome {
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
      { call: id, action: method, attempt, bytes: bytes.length },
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
  return { kind: "answer", body: bytes };
}

function rpcError(
  id: string | null,
  code: number,
  message: string,
  data?: object,
): CallOutcome {
  const error =
    data === undefined ? { code, message } : { code, message, data };
  return {
    kind: "answer",
    body: new TextEncoder().encode(
      JSON.stringify({ jsonrpc: "2.0", id, error }),
    ),
  };
}

/** Where problems are and what kind, without the values: logs carry no body. */
function locations(
  problems: readonly Problem[],
): { at: string; code: string }[] {
  return problems.map(({ at, code }) => ({ at, code }));
}
