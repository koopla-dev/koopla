// What main.ts hands to run(), and what tests fake (ADR-0006 §4).
import type { InputStream, OutputStream } from "./kit/index.js";

export interface Host {
  readonly stdout: OutputStream;
  readonly stderr: OutputStream;
  readonly stdin: InputStream;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly now: () => number;
  /** Aborted with "SIGINT" or "SIGTERM" as its reason. */
  readonly signal: AbortSignal;
}
