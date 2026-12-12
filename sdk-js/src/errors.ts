/**
 * The errors the SDK throws (ADR-0011 §7). Callers branch with instanceof or
 * on code; messages are for people.
 *
 * @module
 */
import type { Problem as HubProblem } from "@koopla/spec/types";

/**
 * One thing wrong with a value or a document: the spec checker's problems, a
 * code schema's issues as code "schema", or the hub's problems.
 */
export type Problem = Readonly<NonNullable<HubProblem["problems"]>[number]>;

/** The code of every KooplaError. The list is closed. */
export type KooplaErrorCode =
  | "config_invalid"
  | "declaration_invalid"
  | "manifest_invalid"
  | "manifest_mismatch"
  | "version_conflict"
  | "unauthenticated"
  | "forbidden"
  | "hub_unreachable"
  | "hub_error"
  | "payload_invalid"
  | "body_consumed";

/** Every error the SDK throws. */
export abstract class KooplaError extends Error {
  abstract readonly code: KooplaErrorCode;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/**
 * A setting is missing or wrong. setting names the KooplaOptions member, or
 * "transport" when the runtime can't carry koopla.json's transport, such as
 * a websocket app where there is no global WebSocket (ADR-0031 §7).
 */
export class ConfigError extends KooplaError {
  readonly code = "config_invalid";

  constructor(
    readonly setting: "token" | "hub" | "url" | "manifest" | "transport",
    message: string,
  ) {
    super(message);
  }
}

/** An action or event was declared, or published, the wrong way. */
export class DeclarationError extends KooplaError {
  readonly code = "declaration_invalid";

  constructor(
    /** The action or event. */
    readonly declared: string,
    message: string,
  ) {
    super(message);
  }
}

/** koopla.json fails the spec's checker, here or at the hub. */
export class ManifestInvalidError extends KooplaError {
  readonly code = "manifest_invalid";

  constructor(readonly problems: readonly Problem[]) {
    super(
      `koopla.json is not a valid manifest:\n${describe(problems)}\nRun koopla init to rebuild it.`,
    );
  }
}

/** One difference between the code and koopla.json. */
export interface Mismatch {
  readonly kind: "app" | "action" | "event";
  readonly name: string;
  /** Where the name is missing: declared in code only, or in koopla.json only. */
  readonly missingFrom: "code" | "manifest";
}

/** The app's name, actions or events differ from koopla.json's. */
export class ManifestMismatchError extends KooplaError {
  readonly code = "manifest_mismatch";

  constructor(readonly mismatches: readonly Mismatch[]) {
    super(
      `The code and koopla.json disagree:\n${mismatches.map(describeMismatch).join("\n")}`,
    );
  }
}

/** The hub holds this version with a different document. */
export class VersionConflictError extends KooplaError {
  readonly code = "version_conflict";

  constructor(
    readonly app: string,
    readonly version: string,
  ) {
    super(
      `The hub already has ${app}@${version} with a different koopla.json. Bump "version" in koopla.json.`,
    );
  }
}

/** The hub doesn't accept the token. */
export class UnauthenticatedError extends KooplaError {
  readonly code = "unauthenticated";

  constructor() {
    super(
      "The hub doesn't accept KOOPLA_TOKEN. Run koopla pair to get a new one.",
    );
  }
}

/** The token may not do this. */
export class ForbiddenError extends KooplaError {
  readonly code = "forbidden";

  constructor(
    readonly scope: string | undefined,
    detail: string,
  ) {
    super(detail);
  }
}

/** The hub didn't answer, or didn't answer as its API does. */
export class HubUnreachableError extends KooplaError {
  readonly code = "hub_unreachable";

  constructor(
    readonly hub: string,
    readonly status: number | undefined,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Any other problem from the hub, including codes added after this SDK. */
export class HubError extends KooplaError {
  readonly code = "hub_error";

  constructor(
    readonly status: number,
    readonly problem: HubProblem,
  ) {
    super(
      `The hub answered ${String(status)} ${problem.code}: ${problem.detail}`,
    );
  }
}

/** An event's payload fails the code's schema or the contract. */
export class PayloadInvalidError extends KooplaError {
  readonly code = "payload_invalid";

  constructor(
    readonly event: string,
    readonly problems: readonly Problem[],
    /** The event's id, when the hub recorded it. */
    readonly id?: string,
  ) {
    super(`The payload of ${event} is not valid:\n${describe(problems)}`);
  }
}

/** A body parser read the request's body before expressHandler could. */
export class BodyConsumedError extends KooplaError {
  readonly code = "body_consumed";

  constructor() {
    super(
      "The request's body was already read. Mount expressHandler before express.json() or any other body parser, because the hub's signature covers the exact bytes.",
    );
  }
}

// The JSON-RPC codes spec §7 lets an app answer with, out of the reserved
// range -32768 to -32000.
const specCodes = new Set([-32700, -32600, -32601, -32602, -32603]);

/**
 * Thrown by an action's handler to answer with a JSON-RPC error. It is not a
 * KooplaError: the SDK doesn't throw it.
 */
export class ActionError extends Error {
  /**
   * @throws {RangeError} for a code that isn't an integer, or that is in
   *   -32768 to -32000 and isn't one of spec §7's five.
   */
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    if (!Number.isInteger(code)) {
      throw new RangeError(
        `the JSON-RPC code ${String(code)} is not an integer`,
      );
    }
    if (code >= -32768 && code <= -32000 && !specCodes.has(code)) {
      throw new RangeError(
        `the JSON-RPC code ${String(code)} is reserved: use a code outside -32768 to -32000`,
      );
    }
    super(message);
    this.name = "ActionError";
  }
}

function describe(problems: readonly Problem[]): string {
  return problems
    .map((p) => `  ${p.code} at "${p.at}": ${p.message}`)
    .join("\n");
}

function describeMismatch(m: Mismatch): string {
  if (m.kind === "app") {
    return `  koopla({ name: "${m.name}" }) isn't koopla.json's "app"`;
  }
  return m.missingFrom === "manifest"
    ? `  the code declares the ${m.kind} ${m.name}, which koopla.json doesn't have`
    : `  koopla.json has the ${m.kind} ${m.name}, which the code doesn't declare`;
}
