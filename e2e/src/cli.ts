// Runs the koopla CLI as a developer would, with --json so that no step
// waits for an answer: a missing one fails with E-NEEDS-ANSWER.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { childEnv } from "./env.ts";
import { kooplaBin } from "./paths.ts";

export interface CliRun {
  /** What was run, for the failure report. */
  readonly command: string;
  readonly exitCode: number;
  /** The --json result, or the raw output when it isn't JSON. */
  readonly result: Readonly<Record<string, unknown>>;
  readonly stderr: string;
}

/**
 * Runs `koopla <args> --json` in a folder and returns its result. input, when
 * given, is piped to its stdin, as `printf %s "$TOKEN" | koopla …` does.
 * onStderrLine, when given, gets each line of stderr as it arrives, as a
 * person reads the sign-in address `pair --oauth` prints while it waits.
 */
export async function koopla(
  args: readonly string[],
  options: {
    cwd: string;
    env?: Readonly<Record<string, string>>;
    input?: string;
    onStderrLine?: (line: string) => void;
  },
): Promise<CliRun> {
  const proc = spawn(process.execPath, [kooplaBin, ...args, "--json"], {
    cwd: options.cwd,
    env: childEnv(options.env),
    stdio: ["pipe", "pipe", "pipe"],
  });
  // An empty stdin ends at once, as "ignore" would.
  proc.stdin.end(options.input ?? "");
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  let pending = "";
  proc.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    if (options.onStderrLine === undefined) return;
    const lines = (pending + chunk).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) options.onStderrLine(line);
  });
  const [exitCode] = (await once(proc, "close")) as [number | null];
  return {
    command: `koopla ${args.join(" ")} --json (in ${options.cwd})`,
    exitCode: exitCode ?? -1,
    result: parse(stdout),
    stderr,
  };
}

function parse(stdout: string): Record<string, unknown> {
  try {
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return { stdout };
  }
}
