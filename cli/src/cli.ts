// run(): global flags, modes, routing, and rendering the outcome or error.
// The one place that catches (ADR-0006 §5).
import { commands as registry } from "./commands/index.js";
import type { Host } from "./host.js";
import {
  CancelledError,
  CliError,
  ExitCode,
  InternalError,
  createUi,
  detectModes,
  envelope,
  errorCodes,
  errorJson,
  exitCodeOf,
  failureJson,
  runnerOf,
  type CancelSignal,
  type JsonObject,
  type Modes,
  type OutputFormat,
  type UiSession,
  readPiped,
} from "./kit/index.js";
import {
  commandHelp,
  globalsOf,
  rootHelp,
  route,
  type Command,
  type Failure,
  type Outcome,
  type Result,
} from "./router/index.js";

export async function run(
  args: readonly string[],
  version: string,
  host: Host,
  commands: readonly Command[] = registry,
): Promise<ExitCode> {
  const globals = globalsOf(args);
  const modes = detectModes({
    json: globals.json,
    noColor: globals.noColor,
    env: host.env,
    stdout: host.stdout,
    stderr: host.stderr,
    stdin: host.stdin,
  });
  const open = (
    flags: Readonly<Record<string, unknown>>,
    format: OutputFormat = "text",
  ): UiSession =>
    createUi({
      stdout: host.stdout,
      stderr: host.stderr,
      stdin: host.stdin,
      modes,
      version,
      runner: runnerOf(host.env),
      yes: globals.yes,
      flags,
      signal: host.signal,
      openBrowser: host.openBrowser,
      format:
        format === "text"
          ? { kind: "text" }
          : { kind: format, token: host.randomToken() },
    });
  let session = open({});
  try {
    const routed = route(args, commands);
    if (routed.kind === "version") {
      if (modes.stdout.kind === "json") write(host, session, { version });
      else session.raw(version);
      return ExitCode.Ok;
    }
    if (routed.kind === "help") {
      const result =
        routed.command === undefined
          ? rootHelp(session.ui, commands)
          : commandHelp(session.ui, routed.command);
      return finish(host, modes, session, { kind: "done", result });
    }
    session.close();
    session = open(routed.flags, routed.format);
    const outcome = await routed.command.run({
      args: routed.args,
      flags: routed.flags,
      ui: session.ui,
      cwd: host.cwd,
      env: host.env,
      now: host.now,
      sleep: host.sleep,
      signal: host.signal,
      version,
      exec: host.exec,
      fetch: host.fetch,
      platform: host.platform,
      homedir: host.homedir,
      uid: host.uid,
      spawnDetached: host.spawnDetached,
      kill: host.kill,
      spawn: host.spawn,
      pid: host.pid,
      terminal: host.terminal,
      watch: host.watch,
      openBrowser: host.openBrowser,
      modes,
      readStdin: () => readPiped(host.stdin, host.signal),
      yes: globals.yes,
    });
    if (host.signal.aborted) return cancelled(signalOf(host.signal));
    return finish(host, modes, session, outcome, routed.command.streams);
  } catch (error) {
    return fail(host, modes, session, error, args);
  } finally {
    session.close();
  }
}

/**
 * Prints the outcome: the JSON object, or a failure's error block. A
 * command that streams wrote its own last record (ADR-0036 §11), so --json
 * then adds nothing.
 */
function finish(
  host: Host,
  modes: Modes,
  session: UiSession,
  outcome: Outcome<Result>,
  streams = false,
): ExitCode {
  const failure = outcome.kind === "failed" ? outcome.failure : undefined;
  if (modes.stdout.kind === "json") {
    if (streams) return exitOf(failure);
    write(
      host,
      session,
      outcome.result,
      failure === undefined
        ? undefined
        : failure instanceof CliError
          ? errorJson(failure)
          : failureJson(failure),
    );
  } else if (failure instanceof CliError) {
    session.error(failure);
  } else if (failure !== undefined) {
    session.failed(failure);
  }
  return exitOf(failure);
}

function exitOf(failure: Failure | undefined): ExitCode {
  return failure === undefined ? ExitCode.Ok : errorCodes[failure.code].exit;
}

function fail(
  host: Host,
  modes: Modes,
  session: UiSession,
  thrown: unknown,
  args: readonly string[],
): ExitCode {
  if (thrown instanceof CancelledError) return cancelled(thrown.signal);
  if (host.signal.aborted) return cancelled(signalOf(host.signal));
  const error =
    thrown instanceof CliError
      ? thrown
      : new InternalError({ cause: thrown }, args);
  if (modes.stdout.kind === "json")
    write(host, session, undefined, errorJson(error));
  else session.error(error);
  if (
    error instanceof InternalError &&
    host.env["KOOPLA_DEBUG"] &&
    thrown instanceof Error
  ) {
    host.stderr.write(`${thrown.stack ?? thrown.message}\n`);
  }
  return exitCodeOf(error);
}

function write(
  host: Host,
  session: UiSession,
  result?: JsonObject,
  error?: JsonObject,
): void {
  host.stdout.write(
    envelope({
      ...(result === undefined ? {} : { result }),
      ...(error === undefined ? {} : { error }),
      warnings: session.warnings(),
      next: session.nextSteps(),
    }),
  );
}

function signalOf(signal: AbortSignal): CancelSignal {
  return signal.reason === "SIGTERM" ? "SIGTERM" : "SIGINT";
}

function cancelled(signal: CancelSignal): ExitCode {
  return signal === "SIGTERM" ? ExitCode.Terminated : ExitCode.Interrupted;
}
