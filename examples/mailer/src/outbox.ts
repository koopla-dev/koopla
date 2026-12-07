import { appendFile } from "node:fs/promises";

/** One line of the outbox: a call the mailer took instead of sending mail. */
export interface OutboxEntry {
  tool: string;
  arguments: Record<string, unknown>;
  /** The request's `_meta["dev.koopla/call"]`, or null when it had none. */
  meta: unknown;
  /** When the call was taken, as an ISO 8601 timestamp. */
  at: string;
}

/** Appends each entry to a file as one JSON line. */
export class Outbox {
  constructor(readonly path: string) {}

  async append(entry: OutboxEntry): Promise<void> {
    await appendFile(this.path, `${JSON.stringify(entry)}\n`, "utf8");
  }
}
