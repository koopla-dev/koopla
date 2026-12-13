// A scripted machine for the dev hub's tests (ADR-0033 §2, §3): folders on
// disk for the Koopla home, the OS temp folder and the hub binary, and the
// binary's children as scripts. A started hub writes its operator token,
// hub.json and hub.log in its --home as the real one does, answers the
// probe on its port, and stops when its stdin closes. The machine's sleep
// moves a clock and runs what a test scheduled for that moment.
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalHub } from "@koopla/spec/types";
import type { Fetch, Sleep, SpawnOptions } from "../../src/router/index.js";
import { FakeChild, fakeHost, type FakeHost } from "./host.js";
import { HUB, scriptedHub, type Route } from "./hub.js";

/** The operator token every scripted hub writes. */
export const DEV_TOKEN = `kpl_op_${"d3".repeat(32)}`;

/** The version the scripted binary prints. */
export const HUB_VERSION = "0.2.0";

/** The port a hub told to listen on port 0 gets first. */
export const FIRST_FREE_PORT = 7411;

/** What answers on 127.0.0.1:7400 while no dev hub serves it. */
export type Port7400 = "free" | "hub" | "other";

/** What each hub the machine starts does. */
export type HubScript =
  /** Ready at once; ignoresStdin: it only stops when killed. */
  | { readonly kind: "starts"; readonly ignoresStdin?: boolean }
  /** Appends log to hub.log, then exits with exitCode. */
  | { readonly kind: "fails"; readonly exitCode: number; readonly log?: string }
  /** Runs, but never writes hub.json; exits when its stdin closes. */
  | { readonly kind: "hangs" };

export interface DevMachineOptions {
  readonly port?: Port7400;
  readonly hub?: HubScript;
}

export interface Slept {
  readonly ms: number;
  readonly ignoreSignal: boolean;
}

export interface Spawned {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
  readonly child: FakeChild;
}

export class DevMachine {
  readonly root: string;
  readonly homedir: string;
  /** KOOPLA_HOME: where dev-hub.json goes. */
  readonly kooplaHome: string;
  /** The OS temp folder session folders are made in. */
  readonly tmp: string;
  /** The hub binary, KOOPLA_HUB_BIN. */
  readonly bin: string;
  /** Live pids: hubs, and the koopla processes a test says are running. */
  readonly alive = new Set<number>();
  readonly spawned: Spawned[] = [];
  readonly slept: Slept[] = [];
  /** The clock, in ms: moved by sleep only. */
  clock = 0;
  #nextPid = 9001;
  #nextPort = FIRST_FREE_PORT;
  /** Port → the pid of the dev hub serving it. */
  readonly #ports = new Map<number, number>();
  #scheduled: { readonly at: number; readonly run: () => void }[] = [];

  constructor(private readonly options: DevMachineOptions = {}) {
    this.root = mkdtempSync(join(tmpdir(), "koopla-devhub-"));
    this.homedir = join(this.root, "home");
    this.kooplaHome = join(this.root, "koopla");
    this.tmp = join(this.root, "tmp");
    this.bin = join(this.root, "bin", "koopla-hub");
    mkdirSync(this.homedir, { recursive: true });
    mkdirSync(this.tmp, { recursive: true });
    mkdirSync(join(this.root, "bin"), { recursive: true });
    writeFileSync(this.bin, "#!/bin/sh\n");
    chmodSync(this.bin, 0o755);
  }

  get pointer(): string {
    return join(this.kooplaHome, "dev-hub.json");
  }

  /** Empties the machine's folders. */
  remove(): void {
    rmSync(this.root, { recursive: true, force: true });
  }

  /** Runs run once the clock reaches ms from now. */
  after(ms: number, run: () => void): void {
    this.#scheduled.push({ at: this.clock + ms, run });
  }

  /**
   * A koopla process on this machine, alive unless told otherwise. env
   * replaces KOOPLA_HUB_BIN and KOOPLA_HOME.
   */
  host(
    options: {
      readonly pid?: number;
      readonly alive?: boolean;
      readonly env?: Readonly<Record<string, string>>;
    } = {},
  ): FakeHost {
    const pid = options.pid ?? 4100;
    if (options.alive !== false) this.alive.add(pid);
    return fakeHost({
      platform: "linux",
      homedir: this.homedir,
      cwd: join(this.root, "app"),
      pid,
      env: {
        KOOPLA_HOME: this.kooplaHome,
        KOOPLA_HUB_BIN: this.bin,
        ...options.env,
      },
      exec: (command, args) =>
        command === this.bin && args[0] === "--version"
          ? { exitCode: 0, output: `koopla-hub ${HUB_VERSION}\n` }
          : { exitCode: 127, output: `${command}: not scripted\n` },
      fetch: this.fetch,
      now: () => this.clock,
      sleep: this.sleep,
      kill: this.kill,
      spawn: this.spawn,
    });
  }

  /** Moves the clock by ms, runs what was due, then yields a real turn. */
  readonly sleep: Sleep = (ms, sleepOptions) => {
    this.slept.push({
      ms,
      ignoreSignal: sleepOptions?.ignoreSignal === true,
    });
    this.clock += ms;
    const due = this.#scheduled.filter((s) => s.at <= this.clock);
    this.#scheduled = this.#scheduled.filter((s) => s.at > this.clock);
    for (const s of due) s.run();
    // A real turn of the event loop, so files and a second process move.
    return new Promise((resolve) => setImmediate(resolve));
  };

  readonly kill = (pid: number, signal: "SIGTERM" | 0): boolean =>
    signal === 0 && this.alive.has(pid);

  /** Whether a dev hub serves port. */
  serving(port: number): boolean {
    return this.#ports.has(port);
  }

  /** A hub in home that some earlier koopla dev started, as pid. */
  runningHub(home: string, port: number, pid = this.#nextPid++): FakeChild {
    const child = new FakeChild({ pid });
    this.serve(child, home, port);
    return child;
  }

  readonly fetch: Fetch = (url, init) =>
    scriptedHub(this.routes()).fetch(url, init);

  private routes(): Record<string, Route> {
    const routes: Record<string, Route> = {};
    if (!this.#ports.has(7400)) {
      const port = this.options.port ?? "free";
      routes["http://127.0.0.1:7400/api/v1/hub"] =
        port === "hub"
          ? HUB
          : port === "other"
            ? { status: 200, body: "<html></html>" }
            : { fail: "refused" };
    }
    for (const port of this.#ports.keys()) {
      routes[`http://127.0.0.1:${String(port)}/api/v1/hub`] = HUB;
      routes[`http://localhost:${String(port)}/api/v1/hub`] = HUB;
    }
    return routes;
  }

  /** Starts the hub binary as the script says. */
  readonly spawn = (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ): FakeChild => {
    const script = this.options.hub ?? { kind: "starts" };
    const child = new FakeChild({
      pid: this.#nextPid++,
      onStdinClosed:
        script.kind === "starts" && script.ignoresStdin === true
          ? "ignore"
          : "exit",
    });
    this.spawned.push({ command, args, options, child });
    const home = flag(args, "--home");
    const listen = flag(args, "--listen");
    const requested = Number(listen.slice(listen.lastIndexOf(":") + 1));
    switch (script.kind) {
      case "starts":
        this.serve(child, home, requested === 0 ? this.#nextPort++ : requested);
        break;
      case "fails":
        this.alive.add(child.pid);
        child.onExit(() => this.alive.delete(child.pid));
        if (script.log !== undefined)
          appendFileSync(join(home, "hub.log"), script.log);
        setImmediate(() => {
          child.exit(script.exitCode);
        });
        break;
      case "hangs":
        this.alive.add(child.pid);
        child.onExit(() => this.alive.delete(child.pid));
        break;
    }
    return child;
  };

  /** child serves port from home: its token, hub.json and log. */
  private serve(child: FakeChild, home: string, port: number): void {
    this.alive.add(child.pid);
    this.#ports.set(port, child.pid);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "operator-token"), `${DEV_TOKEN}\n`, {
      mode: 0o600,
    });
    const state: LocalHub = {
      pid: child.pid,
      url: `http://127.0.0.1:${String(port)}`,
      version: HUB_VERSION,
      startedAt: "2026-12-12T09:14:03.120Z",
    };
    writeFileSync(join(home, "hub.json"), `${JSON.stringify(state)}\n`);
    appendFileSync(
      join(home, "hub.log"),
      'level=INFO msg="koopla-hub listening"\n',
    );
    child.onExit(() => {
      this.alive.delete(child.pid);
      this.#ports.delete(port);
      rmSync(join(home, "hub.json"), { force: true });
    });
  }
}

function flag(args: readonly string[], name: string): string {
  const value = args[args.indexOf(name) + 1];
  if (!args.includes(name) || value === undefined)
    throw new Error(`the hub was started without ${name}`);
  return value;
}
