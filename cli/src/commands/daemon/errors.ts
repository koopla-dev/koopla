// koopla daemon's errors (ADR-0032 §6). Looking for the binary and the
// platform's errors are daemon/'s; these are about the hub on port 7400.
import type { DaemonPlatform } from "../../daemon/index.js";
import { CliError, t } from "../../kit/index.js";
import { killCommand, portCommand, tailCommand } from "./copy.js";

/** The port, as the copy shows it. */
const PORT = "localhost:7400";

export class PortInUseError extends CliError {
  readonly code = "E-PORT-IN-USE";
  /** kind: another Koopla hub answers there, or something else does. */
  constructor(kind: "hub" | "other", platform: DaemonPlatform) {
    super(
      kind === "hub"
        ? {
            title: ["Another hub already serves ", t.subject(PORT)],
            why: "The local hub runs on port 7400, the address every app tries first, and another Koopla hub is there.",
            tries: [
              {
                label: "pair with that hub instead",
                command: t.koopla("pair"),
              },
              {
                label: "or stop it first, then run",
                command: t.koopla("daemon", "start"),
              },
            ],
            details: { kind, url: "http://localhost:7400" },
          }
        : {
            title: ["Something else serves ", t.subject(PORT)],
            why: "The local hub runs on port 7400, the address every app tries first, and what answers there isn't a Koopla hub.",
            tries: [
              {
                label: "see what listens there",
                command: t.command(portCommand(platform)),
              },
              {
                label: "stop it, then run",
                command: t.koopla("daemon", "start"),
              },
            ],
            details: { kind, url: "http://localhost:7400" },
          },
    );
  }
}

export class DaemonStartFailedError extends CliError {
  readonly code = "E-DAEMON-START-FAILED";
  /**
   * log: hub.log; output: its last lines, or what the OS tool printed when
   * a step of the start failed (step).
   */
  constructor(
    platform: DaemonPlatform,
    log: string,
    output: readonly string[],
    step?: string,
  ) {
    super({
      title: "The local hub didn't start",
      why: startWhy(output.length > 0, step),
      output,
      tries: [
        {
          label: "read its log",
          command: t.command(tailCommand(platform, log)),
        },
        { label: "then try again", command: t.koopla("daemon", "start") },
      ],
      details: {
        log,
        ...(step === undefined ? {} : { step }),
        ...(output.length === 0 ? {} : { output }),
      },
    });
  }
}

/** Why a start failed, ending on a colon only when output follows. */
function startWhy(said: boolean, step: string | undefined): string {
  if (step !== undefined) return said ? `${step}. It said:` : `${step}.`;
  const why = "It didn't answer on localhost:7400 within 15 seconds.";
  return said
    ? `${why} The last lines of its log:`
    : `${why} Its log is empty.`;
}

export class DaemonStopFailedError extends CliError {
  readonly code = "E-DAEMON-STOP-FAILED";
  constructor(platform: DaemonPlatform, pid: number) {
    super({
      title: "The local hub is still running",
      why: `Its process, pid ${String(pid)}, was still alive 10 seconds after the stop. It no longer starts at login.`,
      tries: [
        {
          label: "stop it for good",
          command: t.command(killCommand(platform, pid)),
        },
      ],
      details: { pid },
    });
  }
}
