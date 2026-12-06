/** Where the CLI writes its output. Injected so tests can capture it. */
export interface Io {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

/** The process exit codes the CLI returns. */
export const ExitCode = {
  Ok: 0,
  Usage: 2,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

const USAGE = "Usage: koopla --version\n";

/**
 * Runs the CLI for the given arguments (without the node and script paths)
 * and returns the exit code. The command structure gets its own ADR in P1.
 */
export function run(
  args: readonly string[],
  version: string,
  io: Io,
): ExitCode {
  if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) {
    io.stdout(`${version}\n`);
    return ExitCode.Ok;
  }
  io.stderr(USAGE);
  return ExitCode.Usage;
}
