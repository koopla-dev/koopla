/**
 * The bridge's typed errors (ADR-0039 §7). Callers branch on `code`;
 * messages are for people.
 *
 * @module
 */

/** Why a command failed. The list is closed: a new code goes into ADR-0039. */
export type BridgeErrorCode =
  | "config_invalid"
  | "actions_missing"
  | "shortcut_missing"
  | "manifest_invalid"
  | "koopla_json_stale"
  | "consent_invalid"
  | "platform_unsupported";

/** One thing wrong, with the action it concerns. */
export class BridgeError extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    message: string,
    /** The action in koopla-shortcuts.json. */
    readonly action?: string,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

/** Every error a command found, when it could report them all at once. */
export class BridgeErrors extends Error {
  constructor(readonly errors: readonly BridgeError[]) {
    super(
      errors.length === 1
        ? (errors[0]?.message ?? "failed")
        : `${String(errors.length)} problems`,
    );
    this.name = "BridgeErrors";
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
 * The lines a person reads for a failure, with the CLI's glyphs and no
 * colour: one `✕` line for each problem. A message of several lines keeps its
 * following lines as they are.
 */
export function failureLines(error: unknown): string[] {
  const problems = error instanceof BridgeErrors ? error.errors : [error];
  return problems.flatMap((problem) => {
    const [first = "", ...rest] = (
      problem instanceof Error ? problem.message : String(problem)
    ).split("\n");
    const where =
      problem instanceof BridgeError && problem.action !== undefined
        ? `${problem.action}: `
        : "";
    const code = problem instanceof BridgeError ? ` (${problem.code})` : "";
    return [`✕ ${where}${first}${rest.length === 0 ? code : ""}`, ...rest];
  });
}
