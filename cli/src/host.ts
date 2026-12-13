// What main.ts hands to run(), and what tests fake (ADR-0006 §4).
import type { InputStream, OutputStream } from "./kit/index.js";
import type {
  Exec,
  Fetch,
  Kill,
  Platform,
  Sleep,
  Spawn,
  SpawnDetached,
  Terminal,
  Watch,
} from "./router/index.js";

export interface Host {
  readonly stdout: OutputStream;
  readonly stderr: OutputStream;
  readonly stdin: InputStream;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly now: () => number;
  /** Waits ms milliseconds, or less when the signal aborts unless told not to. */
  readonly sleep: Sleep;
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
  /** process.platform (ADR-0032 §6). */
  readonly platform: Platform;
  /** os.homedir(). */
  readonly homedir: string;
  /** process.getuid(); undefined on Windows. */
  readonly uid: number | undefined;
  /** Starts the local daemon's hub when no OS service starts it. */
  readonly spawnDetached: SpawnDetached;
  /** process.kill, false when there is no such process. */
  readonly kill: Kill;
  /** Starts a child koopla waits for: the dev hub, an editor (ADR-0036 §2). */
  readonly spawn: Spawn;
  /** process.pid. */
  readonly pid: number;
  /** The terminal, for a command that draws its own screen (ADR-0036 §6). */
  readonly terminal: Terminal;
  /** fs.watch on a folder (ADR-0036 §7). */
  readonly watch: Watch;
}
