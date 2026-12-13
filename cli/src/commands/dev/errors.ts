// koopla dev's errors and warnings (ADR-0033 §12, spec cli-dev §2). The
// binary's errors and W-VERSION-SKEW are daemon/'s, the manifest's and
// pairing's are commands/shared/'s: the fix is the same for every command.
import type { DevHubStartError, StartFailure } from "../../devhub/index.js";
import { CliError, t, type Warning } from "../../kit/index.js";
import { HUB_START_FAILED, NO_MANIFEST, hubStopped, noRules } from "./copy.js";

const runAgain = { label: "run it again", command: t.koopla("dev") };

/** E-DEV-HUB-START: koopla-hub ran, but no hub was ready (spec §2). */
export class DevHubStartFailedError extends CliError {
  readonly code = "E-DEV-HUB-START";
  constructor(error: DevHubStartError) {
    const { failure, logged } = error;
    super(
      {
        title: HUB_START_FAILED,
        why:
          logged === undefined
            ? startWhy(failure)
            : logged.error === undefined
              ? logged.msg
              : `${logged.msg}: ${logged.error}`,
        tries:
          failure.kind === "pointer"
            ? [
                {
                  label: "delete it, then run it again",
                  command: t.command(`rm ${failure.file}`),
                },
              ]
            : [runAgain],
        details: {
          failure: failure.kind,
          ...(failure.kind === "exited" ? { exit_code: failure.exitCode } : {}),
          ...(failure.kind === "pointer" ? { file: failure.file } : {}),
        },
      },
      { cause: error },
    );
  }
}

/** The why when the hub logged no error of its own. */
function startWhy(failure: StartFailure): string {
  switch (failure.kind) {
    case "exited":
      return failure.exitCode === null
        ? "koopla-hub was stopped by a signal before it was ready."
        : `koopla-hub exited with ${String(failure.exitCode)} before it was ready.`;
    case "timeout":
      return "koopla-hub didn't answer within 15 seconds.";
    case "spawn":
      return `koopla-hub couldn't run: ${failure.message}`;
    case "pointer":
      return `${failure.file} stays taken by a koopla dev that isn't running.`;
  }
}

/**
 * E-DEV-HUB-STOPPED: the hub stopped under the view (spec §2). startedIn:
 * the folder of the koopla dev that owned it, for a joined one; why: the
 * hub's last error, for one that failed.
 */
export class DevHubStoppedError extends CliError {
  readonly code = "E-DEV-HUB-STOPPED";
  constructor(hub: string, startedIn: string | null, why: string | null) {
    const words = hubStopped(hub, startedIn, why);
    super({
      title: words.title,
      why: words.why,
      tries: [{ label: words.tryLabel, command: t.koopla("dev") }],
      details: { hub, started_in: startedIn },
    });
  }
}

/**
 * E-DEV-ALREADY-RUNNING: a live koopla dev holds this folder's .env.local
 * (ADR-0033 §3). Provisional words, for the Designer to settle in the spec.
 */
export class DevAlreadyRunningError extends CliError {
  readonly code = "E-DEV-ALREADY-RUNNING";
  constructor(pid: number, file: string) {
    super({
      title: "koopla dev is already running here",
      why: `Another koopla dev (pid ${String(pid)}) holds this folder's ${file}.`,
      tries: [{ label: "quit that one first" }],
      details: { pid, file },
    });
  }
}

/** W-DEV-NO-MANIFEST (spec §2). */
export function noManifestWarning(): Warning {
  return {
    code: "W-DEV-NO-MANIFEST",
    message: NO_MANIFEST.message,
    fix: NO_MANIFEST.fix,
  };
}

/** W-DEV-NO-RULES (spec §2): folder as it prints, "rules/". */
export function noRulesWarning(folder: string): Warning {
  const words = noRules(folder);
  return { code: "W-DEV-NO-RULES", message: words.message, fix: words.fix };
}
