// A long-running child process: the hub or an app. It keeps the process's
// output for the failure report, and stops its whole process group.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

/** How long a child has to exit after SIGTERM before it gets SIGKILL. */
const stopGraceMs = 5_000;

const windows = process.platform === "win32";

/** How many lines of each child's output the failure report shows. */
const reportLines = 100;

export interface ChildOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

export class Child {
  private readonly lines: string[] = [];
  private readonly listeners = new Set<(line: string) => void>();

  private constructor(
    readonly name: string,
    private readonly proc: ChildProcess,
  ) {
    for (const stream of [proc.stdout, proc.stderr]) {
      if (stream === null) continue;
      createInterface({ input: stream, crlfDelay: Infinity }).on(
        "line",
        (line) => {
          this.lines.push(line);
          for (const listener of this.listeners) listener(line);
        },
      );
    }
  }

  /**
   * Starts a command in its own process group, so stop() also stops what it
   * starts: pnpm's node, and Next.js's server. Windows has no process
   * groups: there it is an ordinary child, which only the daemon's test
   * starts, and only as node itself.
   */
  static start(
    name: string,
    command: string,
    args: readonly string[],
    options: ChildOptions,
  ): Child {
    const proc = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: !windows,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return new Child(name, proc);
  }

  /** Why the process is no longer running, or undefined while it runs. */
  get exited(): string | undefined {
    const { exitCode, signalCode } = this.proc;
    if (exitCode !== null)
      return `${this.name} exited with ${String(exitCode)}`;
    if (signalCode !== null) return `${this.name} was stopped by ${signalCode}`;
    return undefined;
  }

  /** Resolves with the first line, past or future, that matches. */
  firstMatch(pattern: RegExp): Promise<RegExpExecArray> {
    for (const line of this.lines) {
      const match = pattern.exec(line);
      if (match !== null) return Promise.resolve(match);
    }
    return new Promise((resolve) => {
      const listener = (line: string): void => {
        const match = pattern.exec(line);
        if (match === null) return;
        this.listeners.delete(listener);
        resolve(match);
      };
      this.listeners.add(listener);
    });
  }

  /** Everything it has printed so far, stdout and stderr, one line each. */
  output(): string {
    return this.lines.join("\n");
  }

  /** The last lines of its output, each prefixed with its name. */
  tail(): string {
    const lines = this.lines.slice(-reportLines);
    if (lines.length === 0) return `[${this.name}] (no output)`;
    return lines.map((line) => `[${this.name}] ${line}`).join("\n");
  }

  /** Its pid, which a koopla dev pointer file names. */
  get pid(): number | undefined {
    return this.proc.pid;
  }

  /**
   * SIGINT to the process alone, as Ctrl-C at a terminal sends it, and its
   * exit code once it has exited, or null when a signal ended it.
   */
  async interrupt(): Promise<number | null> {
    if (this.exited === undefined) {
      const exit = once(this.proc, "exit");
      this.proc.kill("SIGINT");
      await exit;
    }
    return this.proc.exitCode;
  }

  /** SIGTERM to the process group, then SIGKILL after 5 s. */
  async stop(): Promise<void> {
    if (this.exited !== undefined || this.proc.pid === undefined) return;
    const exit = once(this.proc, "exit");
    this.signal("SIGTERM");
    const stopped = await Promise.race([
      exit.then(() => true),
      sleep(stopGraceMs, false),
    ]);
    if (!stopped) {
      this.signal("SIGKILL");
      await exit;
    }
  }

  private signal(signal: NodeJS.Signals): void {
    if (windows) {
      this.proc.kill(signal);
      return;
    }
    try {
      process.kill(-(this.proc.pid ?? 0), signal);
    } catch {
      // The group is already gone.
    }
  }
}
