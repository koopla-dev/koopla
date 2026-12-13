/**
 * Running a program, behind one port: the bridge never builds a command line
 * and never uses a shell (ADR-0039 §6). Only this file spawns.
 *
 * @module
 */
import { spawn } from "node:child_process";

/** How a program ended. */
export interface ExecResult {
  /** The exit code, or undefined when a signal ended it. */
  readonly code: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
  /** Whether `signal` aborted it, and so it was sent SIGTERM (then SIGKILL). */
  readonly aborted: boolean;
}

export interface ExecOptions {
  /** Sends SIGTERM when it aborts. */
  readonly signal?: AbortSignal;
  /** How long a program gets after SIGTERM before SIGKILL. Default: 1000. */
  readonly killAfterMs?: number;
}

/**
 * Runs `file` with `args` as given: an absolute path, no shell, and no
 * standard input.
 *
 * @throws {Error} when the program can't be started.
 */
export type Exec = (
  file: string,
  args: readonly string[],
  options?: ExecOptions,
) => Promise<ExecResult>;

export const exec: Exec = (file, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let aborted = false;
    let killer: NodeJS.Timeout | undefined;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const stop = (): void => {
      aborted = true;
      child.kill("SIGTERM");
      killer = setTimeout(() => {
        child.kill("SIGKILL");
      }, options.killAfterMs ?? 1000);
    };
    if (options.signal?.aborted === true) {
      stop();
    } else {
      options.signal?.addEventListener("abort", stop, { once: true });
    }
    child.once("error", (error) => {
      clearTimeout(killer);
      options.signal?.removeEventListener("abort", stop);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(killer);
      options.signal?.removeEventListener("abort", stop);
      resolve({ code: code ?? undefined, stdout, stderr, aborted });
    });
  });
