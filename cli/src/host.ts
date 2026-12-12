// What main.ts hands to run(), and what tests fake (ADR-0006 §4).
import type { InputStream, OutputStream } from "./kit/index.js";
import type { Exec, Fetch } from "./router/index.js";

export interface Host {
  readonly stdout: OutputStream;
  readonly stderr: OutputStream;
  readonly stdin: InputStream;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly now: () => number;
  /** Waits ms milliseconds, or less when the signal aborts. */
  readonly sleep: (ms: number) => Promise<void>;
  /** Aborted with "SIGINT" or "SIGTERM" as its reason. */
  readonly signal: AbortSignal;
  /** Runs a program, such as the package manager (ADR-0014 §7). */
  readonly exec: Exec;
  /** Sends an HTTP request: globalThis.fetch (ADR-0016 §1). */
  readonly fetch: Fetch;
  /**
   * Opens an address in the system's browser (kit/browser.ts), with no
   * shell: whether the opener started. Never throws.
   */
  readonly openBrowser: (url: string) => Promise<boolean>;
  /** A fresh random token, such as the github format's stop-commands token. */
  readonly randomToken: () => string;
}
