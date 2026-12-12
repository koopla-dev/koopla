// What every login entry shares (ADR-0032 §5): one per OS user, with a
// fixed name, running <bin> --home <home> --listen 127.0.0.1:7400.
import type { LocalHub } from "@koopla/spec/types";
import type { Exec, Kill, SpawnDetached } from "../../router/index.js";
import type { Home } from "../home.js";

/** The address the daemon serves: the one every SDK and the CLI default to. */
export const LISTEN = "127.0.0.1:7400";

/** What starts the hub at login: --json's autostart.kind. */
export type AutostartKind = "launchd" | "systemd" | "run-key";

/** The hub's arguments in every entry. */
export function hubArgs(home: Home): readonly string[] {
  return ["--home", home.dir, "--listen", LISTEN];
}

/** What the OS has now. */
export interface Installed {
  /** The entry as it is: the plist, the unit or the Run value. */
  readonly content: string;
  /** The binary it runs, or undefined when it can't be read. */
  readonly binary: string | undefined;
  /** launchd has loaded it, systemd has enabled it; always on Windows. */
  readonly loaded: boolean;
}

/** One OS's login entry. */
export interface Autostart {
  readonly kind: AutostartKind;
  /** Where it lives: a file, or the Run key's value. */
  readonly entry: string;
  /** The entry for this binary, as start writes it. */
  plan(bin: string): string;
  /** The entry the OS has, or undefined. */
  read(): Promise<Installed | undefined>;
  /**
   * Writes the entry and starts the hub through the OS, or restarts it.
   * running: the hub serving now, if any.
   */
  start(bin: string, running: LocalHub | undefined): Promise<void>;
  /**
   * Stops the hub and removes the entry, so it doesn't start at login.
   * "not-the-hub" when running's pid turned out to be another program's,
   * which it left alone (Windows only).
   */
  stop(running: LocalHub | undefined): Promise<"stopped" | "not-the-hub">;
}

/** What the entries need of the host. */
export interface EntryHost {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homedir: string;
  readonly uid: number | undefined;
  readonly cwd: string;
  readonly exec: Exec;
  readonly signal: AbortSignal;
  readonly spawnDetached: SpawnDetached;
  readonly kill: Kill;
  readonly sleep: (ms: number) => Promise<void>;
}

/** An OS tool refused a step: start and stop report it with its output. */
export class EntryStepError extends Error {
  readonly output: string;
  constructor(step: string, exitCode: number, output: string) {
    super(`${step} exited with ${String(exitCode)}`);
    this.name = "EntryStepError";
    this.output = output;
  }
}

/**
 * Runs a step and throws EntryStepError unless it exits 0, named by step or
 * else by its command line.
 */
export async function must(
  host: EntryHost,
  command: string,
  args: readonly string[],
  step = [command, ...args].join(" "),
): Promise<string> {
  const { exitCode, output } = await host.exec(command, args, {
    cwd: host.cwd,
    signal: host.signal,
  });
  if (exitCode !== 0) throw new EntryStepError(step, exitCode, output);
  return output;
}

/** Runs a step whose failure is expected, such as stopping what isn't loaded. */
export async function attempt(
  host: EntryHost,
  command: string,
  args: readonly string[],
): Promise<boolean> {
  const { exitCode } = await host.exec(command, args, {
    cwd: host.cwd,
    signal: host.signal,
  });
  return exitCode === 0;
}
