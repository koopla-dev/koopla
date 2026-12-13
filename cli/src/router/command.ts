// A command is one defineCommand (ADR-0006 §4). The router parses its flags
// and arguments, and the command prints only through ctx.ui.
import type {
  CheckFailure,
  CliError,
  JsonObject,
  Modes,
  OutputFormat,
  Ui,
} from "../kit/index.js";

/** A format a command may declare besides text, the default. */
export type ExtraFormat = Exclude<OutputFormat, "text">;

export interface FlagSpec {
  readonly type: "string" | "boolean";
  readonly short?: string;
  readonly multiple?: boolean;
  /** Its line in the command's help. */
  readonly help: string;
  /** The value's placeholder in help, e.g. "<url>". */
  readonly value?: string;
}
export type FlagSpecs = Readonly<Record<string, FlagSpec>>;

type FlagValue<S extends FlagSpec> = S["type"] extends "boolean"
  ? S["multiple"] extends true
    ? boolean[]
    : boolean
  : S["multiple"] extends true
    ? string[]
    : string;

/** Flag values, typed the way node:util parseArgs types them. */
export type FlagValues<F extends FlagSpecs> = {
  readonly [K in keyof F]?: FlagValue<F[K]>;
};

export interface ArgSpec {
  /** Shown as <name> in usage. */
  readonly name: string;
  readonly help: string;
  readonly required?: boolean;
  /**
   * It takes every positional from here on, as [id...] in usage. Only the
   * last argument may repeat.
   */
  readonly repeats?: boolean;
}

/** The help groups, in their order. */
export const groups = ["start", "rules", "contracts", "hub"] as const;
export type Group = (typeof groups)[number];

/** A command's JSON output. Its keys can't clash with the envelope's. */
export type Result = JsonObject & {
  readonly ok?: never;
  readonly error?: never;
  readonly warnings?: never;
  readonly next?: never;
};

/**
 * What a check found: a code and a summary line, or a whole error when the
 * check explains itself with an error block, as a broken rule does. Its
 * block then ends the output, and JSON's error is the whole error.
 */
export type Failure = CheckFailure | CliError;

export type Outcome<R extends Result> =
  | { readonly kind: "done"; readonly result: R }
  | { readonly kind: "failed"; readonly result: R; readonly failure: Failure };

/** The command finished: exit 0. */
export function done<R extends Result>(result: R): Outcome<R> {
  return { kind: "done", result };
}

/** A check found problems: exit with the code's exit code, 1 for every check. */
export function failed<R extends Result>(
  result: R,
  failure: Failure,
): Outcome<R> {
  return { kind: "failed", result, failure };
}

/** What a program printed and how it exited. */
export interface ExecResult {
  readonly exitCode: number;
  /** stdout and stderr, interleaved as written. */
  readonly output: string;
}

/**
 * Runs a program, such as the package manager (ADR-0014 §7). main.ts uses
 * node:child_process; tests script the results. Aborting the signal stops it.
 */
export type Exec = (
  command: string,
  args: readonly string[],
  options: ExecOptions,
) => Promise<ExecResult>;

export interface ExecOptions {
  readonly cwd: string;
  readonly signal: AbortSignal;
  /** The program's whole environment, when it isn't koopla's own. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Starts a program that outlives koopla, such as the local daemon's hub
 * (ADR-0032 §6): detached, with no stdio, hidden on Windows and with no
 * shell. Resolves to its pid once it has started.
 */
export type SpawnDetached = (
  command: string,
  args: readonly string[],
) => Promise<number>;

/** How a child started with Spawn is wired to koopla (ADR-0036 §2). */
export interface SpawnOptions {
  readonly cwd: string;
  /**
   * In its own process group on Unix, so Ctrl-C at the terminal reaches only
   * koopla, which stops it in order. Windows has no groups: it is hidden.
   */
  readonly detached: boolean;
  /**
   * "stdin": stdin is a pipe koopla never writes to, which closeStdin ends,
   * and stdout and stderr are ignored: the dev hub, which stops when its
   * stdin ends. "inherit": the terminal's three, as an editor needs.
   */
  readonly stdio: "stdin" | "inherit";
}

/** A child koopla started and waits for, unlike SpawnDetached's. */
export interface Child {
  readonly pid: number;
  /** Ends the child's stdin: --stop-with-stdin's graceful stop. */
  closeStdin(): void;
  /** Its exit code once it has exited; null when a signal ended it. */
  readonly exited: Promise<number | null>;
  /** Ends it at once (SIGKILL on Unix). */
  kill(): void;
}

/**
 * Starts a child with no shell, so a path with spaces needs no quoting.
 * Resolves once it has started; rejects when it can't start.
 */
export type Spawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => Promise<Child>;

/**
 * Waits ms milliseconds. The run's signal ends the wait early, unless
 * ignoreSignal: a stop that must still wait after Ctrl-C, such as the dev
 * hub's (ADR-0036 §2).
 */
export type Sleep = (
  ms: number,
  options?: { readonly ignoreSignal?: boolean },
) => Promise<void>;

/**
 * Sends a signal to a process: 0 only tests that it is alive. False when
 * there is no such process.
 */
export type Kill = (pid: number, signal: "SIGTERM" | 0) => boolean;

/** What koopla runs on: process.platform, such as darwin, linux or win32. */
export type Platform = string;

/** A terminal's size, in cells. */
export interface TerminalSize {
  readonly columns: number;
  readonly rows: number;
}

/**
 * The terminal, for a command that draws its own screen, such as koopla
 * dev (ADR-0036 §6, §8). main.ts implements it on process.stdin and
 * process.stdout, and leaves the screen on every exit, uncaught errors and
 * signals included. Its escape sequences are the kit's.
 */
export interface Terminal {
  /** stdin and stdout are terminals: the full screen needs both. */
  readonly isTTY: { readonly stdin: boolean; readonly stdout: boolean };
  /** stdout's size now; 80 × 24 when it isn't a terminal. */
  size(): TerminalSize;
  /** Calls fn after each resize. Returns what stops it. */
  onResize(fn: () => void): () => void;
  /**
   * The full screen: raw mode, the alternate screen, the cursor hidden and
   * no mouse reporting. Keys flow to onKeys until leave().
   */
  enter(): void;
  /** Back to the normal screen, the cursor shown and stdin as it was. */
  leave(): void;
  /**
   * Raw mode without the alternate screen, so a log keeps its keys (q,
   * Ctrl-C) (ADR-0036 §8); false puts stdin back as it was.
   */
  raw(on: boolean): void;
  /** Calls fn with each read of stdin while raw. Returns what stops it. */
  onKeys(fn: (bytes: Uint8Array | string) => void): () => void;
  /** Writes a painted frame to stdout as it is. */
  write(text: string): void;
}

/** What a watcher can stop. */
export interface Watcher {
  close(): void;
}

/**
 * Watches a folder with fs.watch, calling onChange with the changed file's
 * path relative to it, or null when the OS doesn't say (ADR-0036 §7).
 */
export type Watch = (
  dir: string,
  options: { readonly recursive: boolean },
  onChange: (file: string | null) => void,
) => Watcher;

/**
 * Sends an HTTP request: the WHATWG fetch, which main.ts passes. Tests answer
 * by URL. Only hub/'s client calls it (ADR-0016 §1).
 */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface Context<F extends FlagSpecs> {
  readonly args: readonly string[];
  readonly flags: FlagValues<F>;
  readonly ui: Ui<keyof F & string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now: () => number;
  /** Aborted on Ctrl-C or SIGTERM. */
  readonly signal: AbortSignal;
  /** Waits ms milliseconds on the host's clock. Tests move a fake one. */
  readonly sleep: Sleep;
  /** koopla's own version, as the header prints it. */
  readonly version: string;
  /** Runs a program, such as the package manager. */
  readonly exec: Exec;
  /** Sends an HTTP request. Commands hand it to hub/'s client. */
  readonly fetch: Fetch;
  /** The OS koopla runs on, as process.platform names it. */
  readonly platform: Platform;
  /** The user's home directory. */
  readonly homedir: string;
  /** The user's id; undefined on Windows. */
  readonly uid: number | undefined;
  /** Starts a program that outlives koopla (ADR-0032 §6). */
  readonly spawnDetached: SpawnDetached;
  /** Signals a process, or tests that it is alive. */
  readonly kill: Kill;
  /** Starts a child koopla waits for: the dev hub, an editor (ADR-0036 §2). */
  readonly spawn: Spawn;
  /** koopla's own process id. */
  readonly pid: number;
  /** The terminal, for a command that draws its own screen (ADR-0036 §6). */
  readonly terminal: Terminal;
  /** Watches a folder for changes (ADR-0036 §7). */
  readonly watch: Watch;
  /**
   * Opens an http or https address in the browser, with no output: false
   * when it didn't start. A command that draws its own screen uses it; the
   * others print through ui.browse (ADR-0034 §12, ADR-0036 §9).
   */
  readonly openBrowser: (url: string) => Promise<boolean>;
  /**
   * The output modes the kit prints in. Commands print through ui and never
   * read them; only a command that draws its own screen, such as koopla
   * dev, decides from them which view runs (ADR-0036 §8).
   */
  readonly modes: Modes;
  /**
   * Reads stdin to its end, for a flag that takes a secret from a pipe, such
   * as pair's --bearer-stdin; undefined when stdin is a terminal.
   */
  readonly readStdin: () => Promise<string | undefined>;
  /**
   * --yes was given. Prompts answer it themselves: a command reads it only
   * where --yes's answer isn't the interactive default (ADR-0014 §5).
   */
  readonly yes: boolean;
}

export interface CommandSpec<F extends FlagSpecs, R extends Result> {
  /** ["rules", "apply"] */
  readonly path: readonly [string, ...string[]];
  readonly group: Group;
  /** Its line in koopla --help. */
  readonly summary: string;
  /** Positionals, in order. */
  readonly args?: readonly ArgSpec[];
  readonly flags: F;
  /**
   * Output formats besides text. The router gives the command --format
   * with them, and only a command that declares one (ADR-0021 §7).
   */
  readonly formats?: readonly ExtraFormat[];
  /**
   * It streams: with --json it writes one record per line with ui.record,
   * and its last record ends the output, so run() writes no object of its
   * own, for a result or a failure it returns (ADR-0036 §11).
   */
  readonly streams?: boolean;
  run(ctx: Context<F>): Promise<Outcome<R>>;
}

/** A command with its types erased, as the registry holds it. */
export interface Command {
  readonly path: readonly [string, ...string[]];
  readonly group: Group;
  readonly summary: string;
  readonly args: readonly ArgSpec[];
  readonly flags: FlagSpecs;
  readonly formats: readonly ExtraFormat[];
  readonly streams: boolean;
  run(ctx: Context<FlagSpecs>): Promise<Outcome<Result>>;
}

export function defineCommand<const F extends FlagSpecs, R extends Result>(
  spec: CommandSpec<F, R>,
): Command {
  const args = spec.args ?? [];
  if (args.slice(0, -1).some((arg) => arg.repeats === true))
    throw new Error(`${spec.path.join(" ")}: only the last argument repeats`);
  return {
    path: spec.path,
    group: spec.group,
    summary: spec.summary,
    args,
    flags: spec.flags,
    formats: spec.formats ?? [],
    streams: spec.streams ?? false,
    run: (ctx) => spec.run(ctx as Context<F>),
  };
}

/** "rules apply" */
export const nameOf = (command: Pick<Command, "path">): string =>
  command.path.join(" ");
