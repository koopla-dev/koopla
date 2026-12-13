// The daemon's errors that come from looking at the machine, before any
// hub is involved (ADR-0032 §4, §6). The command's own are in
// commands/daemon/errors.ts.
import { CliError, t, type Try } from "../kit/index.js";

/** What koopla daemon start runs: the hub binary. */
export const HUB_BINARY = "koopla-hub";

const INSTALL_SH = "curl -fsSL https://koopla.dev/install.sh | sh";
const RELEASES = "https://github.com/koopla-dev/koopla/releases";

export class PlatformUnsupportedError extends CliError {
  readonly code = "E-PLATFORM-UNSUPPORTED";
  constructor(platform: string) {
    super({
      title: ["The local hub doesn't run on ", t.subject(platform), " yet"],
      why: "It starts at login only on macOS, Linux and Windows.",
      tries: [
        {
          label: "run a hub yourself",
          command: t.command("docker run -p 127.0.0.1:7400:7400 koopla/hub"),
        },
      ],
      details: { platform },
    });
  }
}

export class HubBinaryMissingError extends CliError {
  readonly code = "E-HUB-BINARY-MISSING";
  /** searched: every path looked at, in order. */
  constructor(windows: boolean, searched: readonly string[]) {
    const install: Try = windows
      ? {
          label: "download koopla-hub for Windows",
          command: t.link(RELEASES),
        }
      : { label: "install it", command: t.command(INSTALL_SH) };
    super({
      title: ["Can't find ", t.subject(HUB_BINARY)],
      why: "The local hub is the koopla-hub binary. It isn't on the PATH or in ~/.local/bin.",
      tries: [
        install,
        {
          label: "or say where it is",
          command: t.koopla("daemon", "start", "--bin", "<path>"),
        },
      ],
      details: { searched: [...searched] },
    });
  }
}

/** Why a file found as the hub isn't one. */
export type InvalidReason =
  | { readonly kind: "exit"; readonly exitCode: number }
  | { readonly kind: "timeout" }
  | { readonly kind: "output"; readonly output: string };

export class HubBinaryInvalidError extends CliError {
  readonly code = "E-HUB-BINARY-INVALID";
  constructor(binary: string, reason: InvalidReason, output: string) {
    super({
      title: [t.subject(binary), " isn't a Koopla hub"],
      why:
        lastLines(output).length > 0
          ? `${whyInvalid(reason)} It said:`
          : whyInvalid(reason),
      output: lastLines(output),
      tries: [
        {
          label: "point at the koopla-hub binary",
          command: t.koopla("daemon", "start", "--bin", "<path>"),
        },
        { label: "or install it again", command: t.command(INSTALL_SH) },
      ],
      details: {
        binary,
        reason: reason.kind,
        ...(reason.kind === "exit" ? { exit_code: reason.exitCode } : {}),
        ...(lastLines(output).length === 0
          ? {}
          : { output: lastLines(output) }),
      },
    });
  }
}

function whyInvalid(reason: InvalidReason): string {
  switch (reason.kind) {
    case "exit":
      return `koopla-hub --version exited with ${String(reason.exitCode)}.`;
    case "timeout":
      return "koopla-hub --version didn't answer within 5 seconds.";
    case "output":
      return "koopla-hub --version should print koopla-hub and its version.";
  }
}

/** The last 5 lines a program or the hub's log printed, as an error shows them. */
export function lastLines(output: string): readonly string[] {
  return output
    .trimEnd()
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .slice(-5);
}
