// The dev hub's own failures (ADR-0036 §2, §3, §12). Not CliErrors:
// commands/dev words them as E-DEV-HUB-START. What devhub/ passes through
// unchanged is daemon/'s (E-HUB-BINARY-MISSING, E-HUB-BINARY-INVALID,
// E-PLATFORM-UNSUPPORTED, E-BAD-ARGUMENT for KOOPLA_HOME) and the kit's
// CancelledError.
import type { LoggedError } from "./log.js";

/** Why no dev hub was ready. */
export type StartFailure =
  /** The hub exited before it was ready: its exit code, null for a signal. */
  | { readonly kind: "exited"; readonly exitCode: number | null }
  /** No hub was ready within 15 s: one this run started, or the one it joins. */
  | { readonly kind: "timeout" }
  /** The binary was found, but couldn't be started. */
  | { readonly kind: "spawn"; readonly message: string }
  /**
   * The pointer stayed taken by a koopla dev that isn't running, after the
   * stale one was cleared and the create tried once more.
   */
  | { readonly kind: "pointer"; readonly file: string };

/** E-DEV-HUB-START: the binary ran, but no hub was ready (ADR-0036 §12). */
export class DevHubStartError extends Error {
  readonly failure: StartFailure;
  /** The hub's last ERROR line, the why the spec shows, when it logged one. */
  readonly logged: LoggedError | undefined;

  constructor(failure: StartFailure, logged?: LoggedError) {
    super(`no dev hub was ready: ${describe(failure, logged)}`);
    this.name = "DevHubStartError";
    this.failure = failure;
    this.logged = logged;
  }
}

function describe(failure: StartFailure, logged?: LoggedError): string {
  if (logged !== undefined)
    return logged.error === undefined
      ? logged.msg
      : `${logged.msg}: ${logged.error}`;
  switch (failure.kind) {
    case "exited":
      return failure.exitCode === null
        ? "the hub was stopped by a signal"
        : `the hub exited with ${String(failure.exitCode)}`;
    case "timeout":
      return "the hub didn't answer within 15 seconds";
    case "spawn":
      return failure.message;
    case "pointer":
      return `${failure.file} stayed taken`;
  }
}
