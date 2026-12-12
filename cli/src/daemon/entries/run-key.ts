// Windows: the KooplaHub value of the HKCU Run key (ADR-0032 §5). It is per
// user and needs no admin; Explorer runs it at sign-in. Windows doesn't
// restart it after a crash, and a stop is a hard stop.
import type { LocalHub } from "@koopla/spec/types";
import type { Home } from "../home.js";
import { powershell, printed, quoted, strict } from "../powershell.js";
import {
  EntryStepError,
  hubArgs,
  LISTEN,
  must,
  type Autostart,
  type EntryHost,
} from "./entry.js";

export const RUN_KEY =
  "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const VALUE = "KooplaHub";

/** Exit codes of the scripts: no value, and a pid that isn't the hub. */
const NO_VALUE = 3;
const NOT_THE_HUB = 4;

/**
 * The value: a command line as CommandLineToArgvW reads it, each path in
 * double quotes. A home never ends in \\, so a closing quote is never escaped.
 */
export function runValue(bin: string, home: Home): string {
  return `"${bin}" --home "${home.dir}" --listen ${LISTEN}`;
}

/** The binary a value runs: its first argument. */
export function binaryOf(value: string): string | undefined {
  return /^"([^"]*)"/u.exec(value)?.[1] ?? /^(\S+)/u.exec(value)?.[1];
}

/** Prints the value, or exits 3 when there is none. */
export const readScript = (): string =>
  `$v = (Get-ItemProperty -Path ${quoted(RUN_KEY)} -Name ${quoted(VALUE)} -ErrorAction SilentlyContinue).${VALUE}
if ($null -eq $v) { exit ${String(NO_VALUE)} }
[Console]::Out.Write($v)`;

/**
 * Writes the value, replacing any. A new user profile may have no Run key
 * yet, so it is made first when missing: only then, since New-Item -Force on
 * a key that exists would drop the user's other startup values.
 */
export const writeScript = (value: string): string =>
  strict(`if (-not (Test-Path -Path ${quoted(RUN_KEY)})) { New-Item -Path ${quoted(RUN_KEY)} | Out-Null }
New-ItemProperty -Path ${quoted(RUN_KEY)} -Name ${quoted(VALUE)} -PropertyType String -Value ${quoted(value)} -Force | Out-Null`);

export const deleteScript = (): string =>
  `Remove-ItemProperty -Path ${quoted(RUN_KEY)} -Name ${quoted(VALUE)} -ErrorAction SilentlyContinue`;

/**
 * Stops pid only when its executable is one of binaries, so a pid reused by
 * another program is never killed: exits 4 then, and 0 when it is gone.
 */
export const stopScript = (pid: number, binaries: readonly string[]): string =>
  strict(`$p = Get-Process -Id ${String(pid)} -ErrorAction SilentlyContinue
if ($null -eq $p) { exit 0 }
if (@(${binaries.map(quoted).join(", ")}) -notcontains $p.Path) { exit ${String(NOT_THE_HUB)} }
Stop-Process -Id ${String(pid)} -Force`);

export function runKey(entryHost: EntryHost, home: Home): Autostart {
  const host: EntryHost = {
    ...entryHost,
    exec: async (command, args, options) => {
      const result = await entryHost.exec(command, args, options);
      return { ...result, output: printed(result.output) };
    },
  };
  const run = async (script: string) => {
    const { command, args } = powershell(script);
    return host.exec(command, args, { cwd: host.cwd, signal: host.signal });
  };
  // An encoded script says nothing to a reader: a failed step is named by
  // what it does to the value.
  const ps = (script: string, does: string) => {
    const { command, args } = powershell(script);
    return must(host, command, args, `PowerShell ${does} ${RUN_KEY}\\${VALUE}`);
  };
  const read = async () => {
    const { exitCode, output } = await run(readScript());
    if (exitCode === NO_VALUE) return undefined;
    if (exitCode !== 0) return undefined;
    return { content: output, binary: binaryOf(output), loaded: true };
  };
  const stopRunning = async (
    running: LocalHub | undefined,
    binaries: readonly string[],
  ): Promise<"stopped" | "not-the-hub"> => {
    if (running === undefined || !host.kill(running.pid, 0)) return "stopped";
    const script = stopScript(running.pid, binaries);
    const { exitCode, output } = await run(script);
    if (exitCode === NOT_THE_HUB) return "not-the-hub";
    if (exitCode !== 0)
      throw new EntryStepError(
        `PowerShell stopping pid ${String(running.pid)}`,
        exitCode,
        output,
      );
    return "stopped";
  };
  return {
    kind: "run-key",
    entry: `${RUN_KEY}\\${VALUE}`,
    plan: (bin) => runValue(bin, home),
    read,
    start: async (bin, running) => {
      const before = await read();
      await ps(writeScript(runValue(bin, home)), "writing");
      await stopRunning(running, binariesOf(bin, before?.binary));
      await host.spawnDetached(bin, hubArgs(home));
    },
    stop: async (running) => {
      const before = await read();
      await ps(deleteScript(), "removing");
      return stopRunning(running, binariesOf(before?.binary));
    },
  };
}

function binariesOf(...paths: (string | undefined)[]): readonly string[] {
  return [...new Set(paths.filter((p): p is string => p !== undefined))];
}
