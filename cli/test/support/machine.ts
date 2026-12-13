// A scripted machine for the daemon's tests (ADR-0032 §9): a home folder
// on disk at a fixed path, so snapshots show the same paths on every run,
// and launchctl, systemctl, the hub binary, its processes and port 7400
// as scripts. Starting the hub through any of them writes hub.json and
// the operator token as the real hub does.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hub, LocalHub } from "@koopla/spec/types";
import { homeOf } from "../../src/daemon/index.js";
import { plist } from "../../src/daemon/entries/launchd.js";
import { unit } from "../../src/daemon/entries/systemd.js";
import type { ExecResult } from "../../src/router/index.js";
import { HUB, problem, scriptedHub, type Route } from "./hub.js";
import type { Invocation } from "./modes.js";

/** The fake user's home directory as snapshots show it. */
export const SHOWN_HOMEDIR = "/tmp/koopla-test-ada";

/**
 * The fake user's home directory: one per test file, since files run in
 * parallel and each machine empties its home before every mode. It is as
 * long as SHOWN_HOMEDIR, so the pretty snapshots wrap the same way.
 */
export const HOMEDIR = `/tmp/koopla-${randomBytes(2).toString("hex")}-ada`;

/** The operator token the scripted hub writes and accepts. */
export const DAEMON_TOKEN = `kpl_op_${"5e".repeat(32)}`;

/** What answers on port 7400 when the daemon doesn't. */
export type Port = "free" | "hub" | "other";

export interface MachineOptions {
  readonly platform?: "darwin" | "linux";
  /** The version koopla-hub --version prints, or what else it prints. */
  readonly binary?:
    | { readonly version: string }
    | { readonly prints: string; readonly exit?: number }
    | null;
  /** launchd has a gui domain (an Aqua session). */
  readonly gui?: boolean;
  /** Linux has a systemd user manager. */
  readonly systemd?: boolean;
  /** launchctl bootstrap fails, printing this. */
  readonly bootstrapFails?: string;
  /** Whether a started hub ever answers. */
  readonly hubStarts?: boolean;
  /** Whether its process exits when it is told to. */
  readonly hubStops?: boolean;
  /** What answers on 7400 while the daemon doesn't run. */
  readonly port?: Port;
  /** The daemon runs already: its version, and whether its entry is in place. */
  readonly running?: {
    readonly version: string;
    readonly entry: boolean;
    readonly binary?: string;
  };
  /** The entry is installed, the daemon not running. */
  readonly installed?: { readonly binary?: string };
  /** The token file holds one the hub refuses. */
  readonly staleToken?: boolean;
}

/** One run's machine: set up again before each mode by before(). */
export class FakeMachine {
  readonly platform: "darwin" | "linux";
  readonly alive = new Set<number>();
  /** The pid the next hub gets. */
  private next = 4242;
  private loaded = false;
  private enabled = false;
  private hub: LocalHub | undefined;
  private version = "0.1.0";

  constructor(private readonly options: MachineOptions = {}) {
    this.platform = options.platform ?? "darwin";
  }

  get home(): string {
    return this.platform === "darwin"
      ? join(HOMEDIR, "Library", "Application Support", "Koopla")
      : join(HOMEDIR, ".config", "koopla");
  }

  get bin(): string {
    return join(HOMEDIR, ".local", "bin", "koopla-hub");
  }

  get entry(): string {
    return this.platform === "darwin"
      ? join(HOMEDIR, "Library", "LaunchAgents", "dev.koopla.hub.plist")
      : join(HOMEDIR, ".config", "systemd", "user", "koopla-hub.service");
  }

  /** Sets the machine up as the options say. */
  readonly reset = (): void => {
    rmSync(HOMEDIR, { recursive: true, force: true });
    mkdirSync(join(HOMEDIR, ".local", "bin"), { recursive: true });
    this.alive.clear();
    this.next = 4242;
    this.loaded = false;
    this.enabled = false;
    this.hub = undefined;
    const { binary = { version: "0.1.0" } } = this.options;
    if (binary !== null) {
      writeFileSync(this.bin, "#!/bin/sh\n");
      chmodSync(this.bin, 0o755);
    }
    const { running, installed } = this.options;
    if (running !== undefined || installed !== undefined) {
      const bin = running?.binary ?? installed?.binary ?? this.bin;
      this.writeEntry(bin, running?.entry !== false);
    }
    if (running !== undefined) {
      this.version = running.version;
      this.startHub();
    }
    if (this.options.staleToken === true)
      writeFileSync(
        join(this.home, "operator-token"),
        `kpl_op_${"0".repeat(64)}\n`,
      );
  };

  /**
   * The invocation's parts: the platform, its programs, its processes and
   * the port, with more routes and the rest of the invocation.
   */
  invocation(
    extra: Partial<Invocation> = {},
    more: Readonly<Record<string, Route>> = {},
  ): Invocation {
    return {
      platform: this.platform,
      homedir: HOMEDIR,
      before: this.reset,
      shown: (text) => text.replaceAll(HOMEDIR, SHOWN_HOMEDIR),
      exec: (command, args) => this.exec(command, args),
      spawnDetached: () => this.startHub(),
      kill: () => (pid, signal) => {
        if (signal === 0) return this.alive.has(pid);
        if (!this.alive.has(pid)) return false;
        if (this.options.hubStops !== false) this.stopHub();
        return true;
      },
      fetch: () => scriptedHub(this.routes(more)).fetch,
      ...extra,
      env: { PATH: join(HOMEDIR, "bin"), ...extra.env },
    };
  }

  /** Port 7400's routes, and any more a test adds. */
  routes(more: Readonly<Record<string, Route>>): Record<string, Route> {
    return {
      "http://localhost:7400/api/v1/hub": (request) => {
        if (this.hub === undefined) {
          const port = this.options.port ?? "free";
          if (port === "hub") return HUB;
          if (port === "other") return { status: 200, body: "<html></html>" };
          return { fail: "refused" };
        }
        if (request.token === undefined) return HUB;
        if (request.token !== DAEMON_TOKEN || this.options.staleToken === true)
          return {
            status: 401,
            body: problem(401, "unauthenticated", "Send a token."),
          };
        const body: Hub = {
          name: "ada-laptop",
          version: this.hub.version,
          health: { status: "ok", checks: [] },
          you: { kind: "operator", role: "owner", member: null },
        };
        return { status: 200, body };
      },
      ...more,
    };
  }

  private exec(command: string, args: readonly string[]): ExecResult {
    const ok = (output = ""): ExecResult => ({ exitCode: 0, output });
    const no = (exitCode = 1, output = ""): ExecResult => ({
      exitCode,
      output,
    });
    const [verb, target] = args;
    if (command.endsWith("koopla-hub")) {
      const { binary = { version: "0.1.0" } } = this.options;
      if (binary === null) return no(127);
      if ("prints" in binary)
        return { exitCode: binary.exit ?? 0, output: binary.prints };
      return ok(`koopla-hub ${binary.version}\n`);
    }
    if (command === "launchctl") {
      const gui = this.options.gui !== false;
      if (verb === "print")
        return target === "gui/501"
          ? gui
            ? ok()
            : no(113)
          : this.loaded
            ? ok()
            : no(113);
      if (verb === "bootout") {
        if (!this.loaded) return no(3, "Boot-out failed: 3: No such process\n");
        this.loaded = false;
        this.stopHub();
        return ok();
      }
      if (verb === "bootstrap") {
        const { bootstrapFails } = this.options;
        if (bootstrapFails !== undefined) return no(5, bootstrapFails);
        this.loaded = true;
        this.startHubFrom();
        return ok();
      }
    }
    if (command === "systemctl") {
      const [, sub] = args;
      if (this.options.systemd === false)
        return no(1, "Failed to connect to bus: No medium found\n");
      switch (sub) {
        case "show-environment":
        case "daemon-reload":
          return ok();
        case "is-enabled":
          return this.enabled ? ok("enabled\n") : no(1, "disabled\n");
        case "enable":
          this.enabled = true;
          return ok();
        case "restart":
          this.stopHub();
          this.startHubFrom();
          return ok();
        case "disable":
          this.enabled = false;
          this.stopHub();
          return ok();
      }
    }
    return no(127, `${command}: not scripted\n`);
  }

  /** Starts the hub the entry names, at the binary's version. */
  private startHubFrom(): void {
    const { binary = { version: "0.1.0" } } = this.options;
    if (binary !== null && "version" in binary) this.version = binary.version;
    this.startHub();
  }

  /** The hub starts: hub.json, its token, and port 7400. */
  private startHub(): number {
    const pid = this.next++;
    if (this.options.hubStarts === false) return pid;
    this.alive.add(pid);
    this.hub = {
      pid,
      url: "http://127.0.0.1:7400",
      version: this.version,
      startedAt: "2026-12-12T09:14:03.120Z",
    };
    mkdirSync(this.home, { recursive: true });
    writeFileSync(join(this.home, "hub.json"), `${JSON.stringify(this.hub)}\n`);
    if (this.options.staleToken !== true)
      writeFileSync(join(this.home, "operator-token"), `${DAEMON_TOKEN}\n`);
    writeFileSync(
      join(this.home, "hub.log"),
      'level=INFO msg="koopla-hub listening"\n',
      { flag: "a" },
    );
    return pid;
  }

  private stopHub(): void {
    if (this.hub === undefined) return;
    this.alive.delete(this.hub.pid);
    rmSync(join(this.home, "hub.json"), { force: true });
    this.hub = undefined;
  }

  /** The entry koopla daemon start would write for bin. */
  private writeEntry(bin: string, loaded: boolean): void {
    mkdirSync(join(this.entry, ".."), { recursive: true });
    const home = homeOf(this.platform, {}, HOMEDIR);
    writeFileSync(
      this.entry,
      this.platform === "darwin" ? plist(bin, home) : unit(bin, home),
    );
    if (this.platform === "darwin") this.loaded = loaded;
    else this.enabled = loaded;
  }
}
