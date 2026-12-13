// A fake Host (ADR-0006 §7): captured streams, TTY flags and width per
// stream, env, scripted answers on stdin, a clock and an abortable
// signal.
import { PassThrough } from "node:stream";
import type { Host } from "../../src/host.js";
import type { ExecOptions, ExecResult, Fetch } from "../../src/router/index.js";

export interface Write {
  readonly stream: "stdout" | "stderr";
  readonly text: string;
}

export interface FakeOptions {
  readonly stdoutTTY?: boolean;
  readonly stderrTTY?: boolean;
  readonly stdinTTY?: boolean;
  readonly columns?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** One chunk per prompt, sent when the prompt starts reading. */
  readonly answers?: readonly string[];
  /** What's piped to stdin, then its end: stdin isn't a terminal. */
  readonly piped?: string;
  /** The working directory: a fixture app's copy. */
  readonly cwd?: string;
  /** What each program run exits with: exit 0 and no output by default. */
  readonly exec?: (
    command: string,
    args: readonly string[],
    options: ExecOptions,
  ) => ExecResult;
  /** Answers HTTP requests: test/support/hub.ts scripts a hub. */
  readonly fetch?: Fetch;
  /** The clock, in milliseconds: 0 for ever by default. */
  readonly now?: () => number;
  /** Waits on the clock: at once by default. A test moves its clock here. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Whether the browser opener starts: it does by default. */
  readonly opens?: boolean;
  /** The OS: linux by default. */
  readonly platform?: string;
  /** The home directory: /home/ada by default. */
  readonly homedir?: string;
  /** The user's id: 501 by default, none on win32. */
  readonly uid?: number;
  /** Starts a detached program and returns its pid: 4242 by default. */
  readonly spawnDetached?: (command: string, args: readonly string[]) => number;
  /** Whether a pid is alive, or a signal reached it: none is by default. */
  readonly kill?: (pid: number, signal: "SIGTERM" | 0) => boolean;
}

export interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
}

export interface KillCall {
  readonly pid: number;
  readonly signal: "SIGTERM" | 0;
}

export interface ExecCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface FakeHost extends Host {
  readonly writes: Write[];
  readonly execs: ExecCall[];
  /** The addresses handed to the browser opener, in order. */
  readonly opened: string[];
  readonly spawns: SpawnCall[];
  /** Every signal sent, not the alive tests. */
  readonly kills: KillCall[];
  text(stream: "stdout" | "stderr"): string;
  abort(reason: "SIGINT" | "SIGTERM"): void;
}

/** What the fake host's randomToken() always returns. */
export const RANDOM_TOKEN = "6f0e3b6a-5c1d-4f2e-9a7b-3c8d1e0f2a4b";

/** Ctrl-C, as a terminal in raw mode sends it. */
export const CTRL_C = "\u0003";

class FakeStdin extends PassThrough {
  readonly isTTY: boolean;
  #answers: string[];
  constructor(isTTY: boolean, answers: readonly string[], piped?: string) {
    super();
    this.isTTY = isTTY;
    this.#answers = [...answers];
    if (piped !== undefined) this.end(piped);
    this.on("newListener", (event) => {
      if (event !== "keypress") return;
      setImmediate(() => {
        const next = this.#answers.shift();
        if (next !== undefined) this.write(next);
      });
    });
  }
  setRawMode(): this {
    return this;
  }
}

export function fakeHost(options: FakeOptions = {}): FakeHost {
  const writes: Write[] = [];
  const execs: ExecCall[] = [];
  const opened: string[] = [];
  const spawns: SpawnCall[] = [];
  const kills: KillCall[] = [];
  const platform = options.platform ?? "linux";
  const controller = new AbortController();
  const stream = (name: Write["stream"], isTTY: boolean) => ({
    isTTY,
    columns: isTTY ? (options.columns ?? 80) : undefined,
    write(text: string) {
      writes.push({ stream: name, text });
    },
  });
  return {
    writes,
    execs,
    opened,
    spawns,
    kills,
    stdout: stream("stdout", options.stdoutTTY ?? false),
    stderr: stream("stderr", options.stderrTTY ?? false),
    stdin: new FakeStdin(
      options.piped === undefined && (options.stdinTTY ?? false),
      options.answers ?? [],
      options.piped,
    ),
    env: options.env ?? {},
    cwd: options.cwd ?? "/work/shop",
    exec: (command, args, execOptions) => {
      execs.push({
        command,
        args,
        cwd: execOptions.cwd,
        ...(execOptions.env === undefined ? {} : { env: execOptions.env }),
      });
      return Promise.resolve(
        options.exec?.(command, args, execOptions) ?? {
          exitCode: 0,
          output: "",
        },
      );
    },
    fetch:
      options.fetch ??
      ((url) => Promise.reject(new Error(`no answer scripted for ${url}`))),
    now: options.now ?? (() => 0),
    sleep: options.sleep ?? (() => Promise.resolve()),
    openBrowser: (url) => {
      opened.push(url);
      return Promise.resolve(options.opens ?? true);
    },
    randomToken: () => RANDOM_TOKEN,
    platform,
    homedir: options.homedir ?? "/home/ada",
    uid: platform === "win32" ? undefined : (options.uid ?? 501),
    spawnDetached: (command, args) => {
      spawns.push({ command, args });
      return Promise.resolve(options.spawnDetached?.(command, args) ?? 4242);
    },
    kill: (pid, signal) => {
      if (signal !== 0) kills.push({ pid, signal });
      return options.kill?.(pid, signal) ?? false;
    },
    signal: controller.signal,
    text: (name) =>
      writes
        .filter((write) => write.stream === name)
        .map((write) => write.text)
        .join(""),
    abort: (reason) => {
      controller.abort(reason);
    },
  };
}
