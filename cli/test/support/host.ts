// A fake Host (ADR-0006 §7): captured streams, TTY flags and width per
// stream, env, scripted answers on stdin, a clock and an abortable
// signal, scripted children, and a terminal, watchers and a browser
// opener a test drives (ADR-0036 §6, §7, §9).
import { PassThrough } from "node:stream";
import type { Host } from "../../src/host.js";
import type {
  Child,
  ExecOptions,
  ExecResult,
  Fetch,
  Sleep,
  SpawnOptions,
  Terminal,
  TerminalSize,
  Watch,
} from "../../src/router/index.js";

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
  readonly sleep?: Sleep;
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
  /**
   * Starts a child: a FakeChild the test scripts, or an error it can't
   * start with. By default a child with pid 5151 that exits 0 when its
   * stdin closes.
   */
  readonly spawn?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => Child | Error;
  /** koopla's own pid: 4100 by default. */
  readonly pid?: number;
  /** The terminal's rows: 24 by default. Its columns are columns'. */
  readonly rows?: number;
}

/**
 * A terminal a test drives: its size, resizes and keys. It records what
 * the command did to it (enter, leave, raw on and off) and every frame
 * written. Keys typed before anyone listens wait for the first listener.
 */
export class FakeTerminal implements Terminal {
  readonly isTTY: { readonly stdin: boolean; readonly stdout: boolean };
  /** enter, leave, raw on, raw off, in order. */
  readonly events: string[] = [];
  /** Every frame written, in order. */
  readonly frames: string[] = [];
  entered = false;
  rawMode = false;
  #size: TerminalSize;
  readonly #resized = new Set<() => void>();
  readonly #keys = new Set<(bytes: string) => void>();
  #typed: string[] = [];

  constructor(stdin: boolean, stdout: boolean, size: TerminalSize) {
    this.isTTY = { stdin, stdout };
    this.#size = size;
  }

  size(): TerminalSize {
    return this.#size;
  }

  /** The user resizes the window. */
  resize(columns: number, rows: number): void {
    this.#size = { columns, rows };
    for (const fn of this.#resized) fn();
  }

  /** The user types bytes: one read of stdin. */
  type(bytes: string): void {
    if (this.#keys.size === 0) {
      this.#typed.push(bytes);
      return;
    }
    for (const fn of this.#keys) fn(bytes);
  }

  onResize(fn: () => void): () => void {
    this.#resized.add(fn);
    return () => this.#resized.delete(fn);
  }

  onKeys(fn: (bytes: Uint8Array | string) => void): () => void {
    this.#keys.add(fn);
    const typed = this.#typed;
    this.#typed = [];
    for (const bytes of typed) fn(bytes);
    return () => this.#keys.delete(fn);
  }

  enter(): void {
    this.events.push("enter");
    this.entered = true;
    this.rawMode = true;
  }

  leave(): void {
    this.events.push("leave");
    this.entered = false;
    this.rawMode = false;
  }

  raw(on: boolean): void {
    this.events.push(on ? "raw on" : "raw off");
    this.rawMode = on;
  }

  write(text: string): void {
    this.frames.push(text);
  }
}

/** A folder watched with Host.watch, which a test changes. */
export interface FakeWatcher {
  readonly dir: string;
  readonly recursive: boolean;
  closed: boolean;
  /** A file in it changed: its path relative to dir. */
  change(file: string | null): void;
}

export interface ChildCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
}

export interface FakeChildOptions {
  readonly pid?: number;
  /** What closing its stdin does: exit 0 (the default), or nothing. */
  readonly onStdinClosed?: "exit" | "ignore";
}

/**
 * A child a test scripts: it runs until the test calls exit(), its stdin
 * closes (unless told to ignore that) or it is killed, which exits null.
 */
export class FakeChild implements Child {
  readonly pid: number;
  readonly exited: Promise<number | null>;
  stdinClosed = false;
  killed = false;
  /** Its exit code once it has exited; undefined while it runs. */
  exitCode: number | null | undefined = undefined;
  readonly #onStdinClosed: "exit" | "ignore";
  #exit: (code: number | null) => void = () => undefined;
  readonly #listeners: ((code: number | null) => void)[] = [];

  constructor(options: FakeChildOptions = {}) {
    this.pid = options.pid ?? 5151;
    this.#onStdinClosed = options.onStdinClosed ?? "exit";
    this.exited = new Promise((resolve) => {
      this.#exit = resolve;
    });
  }

  get running(): boolean {
    return this.exitCode === undefined;
  }

  /** Runs listener when the child exits, before exited resolves. */
  onExit(listener: (code: number | null) => void): void {
    this.#listeners.push(listener);
  }

  exit(code: number | null): void {
    if (!this.running) return;
    this.exitCode = code;
    for (const listener of this.#listeners) listener(code);
    this.#exit(code);
  }

  closeStdin(): void {
    this.stdinClosed = true;
    if (this.#onStdinClosed === "exit") this.exit(0);
  }

  kill(): void {
    this.killed = true;
    this.exit(null);
  }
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
  /** Every child spawn() started, or tried to. */
  readonly children: ChildCall[];
  readonly terminal: FakeTerminal;
  /** Every folder watched, closed ones included. */
  readonly watchers: FakeWatcher[];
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
  const children: ChildCall[] = [];
  const platform = options.platform ?? "linux";
  const controller = new AbortController();
  const watchers: FakeWatcher[] = [];
  const watch: Watch = (dir, { recursive }, onChange) => {
    const watcher: FakeWatcher = {
      dir,
      recursive,
      closed: false,
      change: (file) => {
        if (!watcher.closed) onChange(file);
      },
    };
    watchers.push(watcher);
    return {
      close: () => {
        watcher.closed = true;
      },
    };
  };
  const stdinTTY = options.piped === undefined && (options.stdinTTY ?? false);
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
    children,
    stdout: stream("stdout", options.stdoutTTY ?? false),
    stderr: stream("stderr", options.stderrTTY ?? false),
    stdin: new FakeStdin(stdinTTY, options.answers ?? [], options.piped),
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
    spawn: (command, args, spawnOptions) => {
      children.push({ command, args, options: spawnOptions });
      const child =
        options.spawn?.(command, args, spawnOptions) ?? new FakeChild();
      return child instanceof Error
        ? Promise.reject(child)
        : Promise.resolve(child);
    },
    pid: options.pid ?? 4100,
    terminal: new FakeTerminal(stdinTTY, options.stdoutTTY ?? false, {
      columns: options.columns ?? 80,
      rows: options.rows ?? 24,
    }),
    watch,
    watchers,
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
