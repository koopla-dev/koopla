import { appendFile } from "node:fs/promises";
import type { OAuthKind } from "./oauth.js";

/**
 * One line of the request log: an HTTP request the mailer answered. It
 * never holds a token, a code or a state, only whether a bearer token came
 * and was one it takes, and what a token or revocation request asked for.
 */
export interface RequestEntry {
  method: string;
  path: string;
  status: number;
  /** none: no Authorization header; ok: a token it takes; wrong: another. */
  bearer: "none" | "ok" | "wrong";
  /**
   * With MAILER_OAUTH, on POST /token and /revoke only: the grant type, or
   * "revoke" and the kind of token named.
   */
  oauth?: OAuthKind;
  /** When it was answered, as an ISO 8601 timestamp. */
  at: string;
}

/** Appends each answered request to a file as one JSON line. */
export class RequestLog {
  constructor(readonly path: string) {}

  async append(entry: RequestEntry): Promise<void> {
    await appendFile(this.path, `${JSON.stringify(entry)}\n`, "utf8");
  }
}
