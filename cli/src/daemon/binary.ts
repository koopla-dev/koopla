// Finding the hub binary (ADR-0032 §4). The CLI doesn't ship the hub: it
// looks for it, in order, and checks that it answers --version as a hub.
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { BadArgumentError } from "../kit/index.js";
import type { Exec } from "../router/index.js";
import {
  HUB_BINARY,
  HubBinaryInvalidError,
  HubBinaryMissingError,
  type InvalidReason,
} from "./errors.js";
import { pathOf, type DaemonPlatform } from "./home.js";
import { powershell, quoted } from "./powershell.js";

/** Where the binary was found: --bin, KOOPLA_HUB_BIN, the PATH or install.sh's folder. */
export type BinarySource = "flag" | "env" | "path" | "install_dir";

export interface HubBinary {
  /** Absolute, as found: symlinks are kept, so an upgrade that swaps one works. */
  readonly path: string;
  readonly version: string;
  readonly source: BinarySource;
}

export const BINARY_VARIABLE = "KOOPLA_HUB_BIN";

/** How long --version may take. */
export const VERSION_TIMEOUT = 5000;

export interface BinaryHost {
  readonly platform: DaemonPlatform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homedir: string;
  readonly cwd: string;
  readonly exec: Exec;
  readonly signal: AbortSignal;
}

/**
 * The hub binary: --bin, KOOPLA_HUB_BIN, koopla-hub on the PATH, then
 * ~/.local/bin/koopla-hub. A --bin or KOOPLA_HUB_BIN that isn't a file is
 * E-BAD-ARGUMENT, nothing found E-HUB-BINARY-MISSING, and a file that
 * doesn't answer as a hub E-HUB-BINARY-INVALID.
 */
export async function findBinary(
  host: BinaryHost,
  flag: string | undefined,
  timeout = VERSION_TIMEOUT,
): Promise<HubBinary> {
  const found = await locate(host, flag);
  const version = await versionOf(host, found.path, timeout);
  return { ...found, version };
}

async function locate(
  host: BinaryHost,
  flag: string | undefined,
): Promise<Omit<HubBinary, "version">> {
  const path = pathOf(host.platform);
  const given = (value: string, name: string, source: BinarySource) => {
    const file = path.resolve(host.cwd, value);
    return isFile(file).then((ok) => {
      if (!ok)
        throw new BadArgumentError(
          name,
          ["names ", file, ", which isn't a file"],
          source === "flag" ? "daemon start" : undefined,
          "It should be the koopla-hub binary.",
        );
      return { path: file, source };
    });
  };
  if (flag !== undefined) return given(flag, "--bin", "flag");
  const fromEnv = host.env[BINARY_VARIABLE]?.trim();
  if (fromEnv !== undefined && fromEnv !== "")
    return given(fromEnv, BINARY_VARIABLE, "env");

  const names = binaryNames(host);
  const searched: string[] = [];
  for (const dir of pathDirs(host)) {
    for (const name of names) {
      const file = path.join(dir, name);
      searched.push(file);
      if (await isRunnable(file, host.platform))
        return { path: file, source: "path" };
    }
  }
  for (const name of names) {
    const file = path.join(host.homedir, ".local", "bin", name);
    searched.push(file);
    if (await isRunnable(file, host.platform))
      return { path: file, source: "install_dir" };
  }
  throw new HubBinaryMissingError(host.platform === "win32", searched);
}

/** koopla-hub, or koopla-hub with each of PATHEXT's extensions on Windows. */
function binaryNames(host: BinaryHost): readonly string[] {
  if (host.platform !== "win32") return [HUB_BINARY];
  const exts = (host.env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean);
  return exts.map((ext) => `${HUB_BINARY}${ext.toLowerCase()}`);
}

function pathDirs(host: BinaryHost): readonly string[] {
  const path = pathOf(host.platform);
  // Windows spells it Path, and keeps environment names case-insensitive.
  const value =
    Object.entries(host.env).find(([key]) =>
      host.platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH",
    )?.[1] ?? "";
  return value
    .split(path.delimiter)
    .filter((dir) => dir !== "" && path.isAbsolute(dir));
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function isRunnable(
  file: string,
  platform: DaemonPlatform,
): Promise<boolean> {
  if (!(await isFile(file))) return false;
  if (platform === "win32") return true;
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const VERSION_LINE = /^koopla-hub (\S+)$/u;

/** Runs <bin> --version, which must print "koopla-hub <version>" in time. */
async function versionOf(
  host: BinaryHost,
  file: string,
  timeout: number,
): Promise<string> {
  const timer = AbortSignal.timeout(timeout);
  const signal = AbortSignal.any([host.signal, timer]);
  // On Windows exec runs through cmd.exe, which would split a path with a
  // space: PowerShell runs it instead.
  const run =
    host.platform === "win32"
      ? powershell(`& ${quoted(file)} --version; exit $LASTEXITCODE`)
      : { command: file, args: ["--version"] };
  const { exitCode, output } = await host.exec(run.command, run.args, {
    cwd: host.cwd,
    signal,
  });
  let reason: InvalidReason | undefined;
  const version = VERSION_LINE.exec(output.trim())?.[1];
  if (timer.aborted) reason = { kind: "timeout" };
  else if (exitCode !== 0) reason = { kind: "exit", exitCode };
  else if (version === undefined) reason = { kind: "output", output };
  if (reason !== undefined || version === undefined)
    throw new HubBinaryInvalidError(
      file,
      reason ?? { kind: "output", output },
      output,
    );
  return version;
}

/**
 * Whether the hub's version differs from the CLI's, so W-VERSION-SKEW is
 * due. Local builds (dev, 0.0.0 and 0.0.0-…) never differ.
 */
export function versionsDiffer(hub: string, cli: string): boolean {
  const local = (v: string) =>
    v === "dev" || v === "0.0.0" || v.startsWith("0.0.0-");
  return !local(hub) && !local(cli) && hub !== cli;
}
