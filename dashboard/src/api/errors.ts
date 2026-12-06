import type { Problem } from "@koopla/spec/types";

/** The hub answered with an RFC 9457 problem. Branch on status and code. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly status: number;
  /** The problem's stable code, such as app_not_found. */
  readonly code: string;
  readonly problem: Problem | undefined;

  constructor(status: number, problem: Problem | undefined) {
    super(problem?.detail ?? `The hub answered ${String(status)}.`);
    this.status = status;
    this.code = problem?.code ?? "unknown";
    this.problem = problem;
  }
}

/** The request never got an answer: the hub or the network is down. */
export class NetworkError extends Error {
  override readonly name = "NetworkError";

  constructor(cause: unknown) {
    super("The hub could not be reached.", { cause });
  }
}
