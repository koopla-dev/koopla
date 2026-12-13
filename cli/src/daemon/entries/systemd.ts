// Linux: a systemd user unit, koopla-hub.service (ADR-0032 §5). Enabled
// under default.target, it starts with the user's first session and stops
// with the last, and Restart=on-failure restarts it after a crash.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { posix } from "node:path";
import type { Home } from "../home.js";
import { readOptional } from "../state.js";
import {
  attempt,
  hubArgs,
  must,
  type Autostart,
  type EntryHost,
} from "./entry.js";

export const UNIT = "koopla-hub.service";

/** The unit, each ExecStart argument quoted as systemd reads it. */
export function unit(bin: string, home: Home): string {
  const exec = [bin, ...hubArgs(home)].map(quote).join(" ");
  return `[Unit]
Description=Koopla hub, the local daemon
Documentation=https://koopla.dev/docs/local-daemon

[Service]
ExecStart=${exec}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;
}

/**
 * One ExecStart argument: in double quotes, with \\ and " escaped, % doubled
 * for specifiers and $ doubled for variables.
 */
export function quote(arg: string): string {
  const escaped = arg.replace(/[\\"%$]/gu, (c) => {
    switch (c) {
      case "%":
        return "%%";
      case "$":
        return "$$";
      default:
        return `\\${c}`;
    }
  });
  return `"${escaped}"`;
}

/** The binary a unit runs: ExecStart's first argument. */
export function binaryOf(content: string): string | undefined {
  const first = /^ExecStart="((?:[^"\\]|\\.)*)"/mu.exec(content)?.[1];
  return first
    ?.replace(/\\(.)/gu, "$1")
    .replaceAll("%%", "%")
    .replaceAll("$$", "$");
}

/** The folder of user units: $XDG_CONFIG_HOME/systemd/user, or ~/.config's. */
export function unitDir(host: Pick<EntryHost, "env" | "homedir">): string {
  const config = host.env["XDG_CONFIG_HOME"]?.trim();
  const base =
    config !== undefined && posix.isAbsolute(config)
      ? config
      : posix.join(host.homedir, ".config");
  return posix.join(base, "systemd", "user");
}

/** Whether the user has a systemd user manager to talk to. */
export function hasUserManager(host: EntryHost): Promise<boolean> {
  return attempt(host, "systemctl", ["--user", "show-environment"]);
}

export function systemd(host: EntryHost, home: Home): Autostart {
  const file = posix.join(unitDir(host), UNIT);
  const systemctl = (...args: string[]) =>
    must(host, "systemctl", ["--user", ...args]);
  return {
    kind: "systemd",
    entry: file,
    plan: (bin) => unit(bin, home),
    read: async () => {
      const content = await readOptional(file);
      if (content === undefined) return undefined;
      const loaded = await attempt(host, "systemctl", [
        "--user",
        "is-enabled",
        UNIT,
      ]);
      return { content, binary: binaryOf(content), loaded };
    },
    start: async (bin) => {
      await mkdir(posix.dirname(file), { recursive: true });
      await writeFile(file, unit(bin, home), { mode: 0o644 });
      await systemctl("daemon-reload");
      await systemctl("enable", UNIT);
      await systemctl("restart", UNIT);
    },
    stop: async () => {
      await attempt(host, "systemctl", ["--user", "disable", "--now", UNIT]);
      await rm(file, { force: true });
      await systemctl("daemon-reload");
      return "stopped";
    },
  };
}
