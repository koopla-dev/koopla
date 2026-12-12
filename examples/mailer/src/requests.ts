import { appendFile } from "node:fs/promises";

/**
 * One line of the request log: an HTTP request the mailer answered. It
 * never holds the token, only whether one came and was the right one.
 */
export interface RequestEntry {
  method: string;
  path: string;
  status: number;
  /** none: no Authorization header; ok: the right token; wrong: another. */
  bearer: "none" | "ok" | "wrong";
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
