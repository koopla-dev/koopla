/**
 * The adapter's typed errors (ADR-0037 §8). Callers branch on `code`;
 * messages are for people.
 *
 * @module
 */

/** Why a command failed. The list is closed: a new code goes into ADR-0037. */
export type AdapterErrorCode =
  | "config_invalid"
  | "env_missing"
  | "server_missing"
  | "actions_missing"
  | "operation_not_found"
  | "openapi_unsupported"
  | "dialect_unsupported"
  | "ref_unsupported"
  | "parameter_unsupported"
  | "content_unsupported"
  | "response_unsupported"
  | "name_collision"
  | "schema_name_invalid"
  | "pattern_not_portable"
  | "manifest_invalid"
  | "document_unreadable"
  | "koopla_json_stale";

/** One thing wrong, with the action and the document location it concerns. */
export class AdapterError extends Error {
  constructor(
    readonly code: AdapterErrorCode,
    message: string,
    readonly where: {
      /** The action in koopla-openapi.json. */
      readonly action?: string;
      /** A JSON Pointer into the OpenAPI document, or into koopla.json. */
      readonly at?: string;
    } = {},
  ) {
    super(message);
    this.name = "AdapterError";
  }

  get action(): string | undefined {
    return this.where.action;
  }

  get at(): string | undefined {
    return this.where.at;
  }
}

/** Every error a command found, when it could report them all at once. */
export class AdapterErrors extends Error {
  constructor(readonly errors: readonly AdapterError[]) {
    super(
      errors.length === 1
        ? (errors[0]?.message ?? "failed")
        : `${String(errors.length)} problems`,
    );
    this.name = "AdapterErrors";
  }
}

/** A command was used wrongly: bin.ts exits with 2. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/**
 * The lines a person reads for a failure, with the CLI's glyphs and no colour:
 * one `✕` line for each problem. A message of several lines keeps its
 * following lines as they are.
 */
export function failureLines(error: unknown): string[] {
  const problems = error instanceof AdapterErrors ? error.errors : [error];
  return problems.flatMap((problem) => {
    const [first = "", ...rest] = (
      problem instanceof Error ? problem.message : String(problem)
    ).split("\n");
    const where =
      problem instanceof AdapterError && problem.action !== undefined
        ? `${problem.action}: `
        : "";
    const code = problem instanceof AdapterError ? ` (${problem.code})` : "";
    return [`✕ ${where}${first}${rest.length === 0 ? code : ""}`, ...rest];
  });
}
