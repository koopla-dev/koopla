// One run of the test: its temporary folder, the processes it started and
// the CLI steps it ran, for the failure report and the clean-up.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Child } from "./child.ts";
import type { CliRun } from "./cli.ts";

export class Run {
  private readonly children: Child[] = [];
  private lastCli: CliRun | undefined;

  private constructor(readonly dir: string) {}

  /** A fresh temporary folder for the hub's database and the pairing copies. */
  static async create(): Promise<Run> {
    return new Run(await mkdtemp(join(tmpdir(), "koopla-e2e-")));
  }

  /** Keeps a child, to report its output and stop it. */
  track<C extends Child>(child: C): C {
    this.children.push(child);
    return child;
  }

  /** Starts a step: only its own CLI result goes in the report. */
  beginStep(): void {
    this.lastCli = undefined;
  }

  /** Keeps a CLI step, to report its result if its step fails. */
  cli(run: CliRun): CliRun {
    this.lastCli = run;
    return run;
  }

  /** The last lines of every process, and the failed step's CLI result. */
  report(): string {
    const parts = this.children.map((child) => child.tail());
    if (this.lastCli !== undefined) {
      const { command, exitCode, result, stderr } = this.lastCli;
      parts.push(
        `[koopla] ${command} exited with ${String(exitCode)}`,
        JSON.stringify(result, null, 2),
        ...(stderr === "" ? [] : [stderr]),
      );
    }
    return parts.join("\n");
  }

  /** Stops every child, then removes the temporary folder. */
  async close(): Promise<void> {
    await Promise.all(this.children.map((child) => child.stop()));
    await rm(this.dir, { recursive: true, force: true });
  }
}
