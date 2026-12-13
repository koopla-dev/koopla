#!/usr/bin/env node
// The only file that touches process (ADR-0006 §4): it builds the Host,
// turns signals into an aborted signal, and sets the exit code.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, watch as watchFolder } from "node:fs";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { run } from "./cli.js";
import type { Host } from "./host.js";
import {
  ENTER_SCREEN,
  ExitCode,
  LEAVE_SCREEN,
  openBrowser,
  type Launch,
  type OutputStream,
} from "./kit/index.js";
import type {
  Child,
  Exec,
  Kill,
  Spawn,
  SpawnDetached,
  Terminal,
  Watch,
} from "./router/index.js";

function packageVersion(): string {
  const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  const pkg: unknown = JSON.parse(raw);
  if (
    typeof pkg === "object" &&
    pkg !== null &&
    "version" in pkg &&
    typeof pkg.version === "string"
  ) {
    return pkg.version;
  }
  throw new Error("koopla: package.json has no version");
}

/** A stream that stops writing quietly once its reader has gone (EPIPE). */
function output(stream: NodeJS.WriteStream): OutputStream {
  let closed = false;
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    closed = true;
  });
  return {
    get isTTY() {
      return stream.isTTY;
    },
    get columns() {
      return stream.columns;
    },
    write(text) {
      if (!closed) stream.write(text);
    },
  };
}

/**
 * Runs a program with its output captured, never on the terminal. A program
 * that can't start exits 127, as a shell reports it.
 */
const exec: Exec = (command, args, { cwd, signal, env }) =>
  new Promise((resolve) => {
    let output = "";
    const child = spawn(command, args, {
      cwd,
      signal,
      ...(env === undefined ? {} : { env }),
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    const collect = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (error) => {
      if (error.name === "AbortError") return;
      resolve({ exitCode: 127, output: `${output}${error.message}\n` });
    });
    child.on("close", (code) => {
      resolve({ exitCode: code ?? 1, output });
    });
  });

/** How long an opener may run before it counts as started. */
const LAUNCH_SETTLE_MS = 1000;

/**
 * Starts a browser opener detached, with no shell and no output (ADR-0034
 * §12). It started when it exits 0, or is still running after a second, as
 * xdg-open can be while the browser starts. It failed when it can't start
 * or exits with another code, as xdg-open does with no display.
 */
const launch: Launch = (command, args) =>
  new Promise((resolve) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: true,
    });
    const settled = setTimeout(() => {
      resolve(true);
    }, LAUNCH_SETTLE_MS);
    const end = (started: boolean): void => {
      clearTimeout(settled);
      resolve(started);
    };
    child.once("error", () => {
      end(false);
    });
    child.once("exit", (code) => {
      end(code === 0);
    });
    child.unref();
  });

/**
 * Starts a program that outlives koopla: detached, no stdio, no console
 * window and no shell, so a path with spaces needs no quoting (ADR-0032 §6).
 */
const spawnDetached: SpawnDetached = (command, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      shell: false,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve(child.pid ?? 0);
    });
  });

/**
 * Starts a child koopla waits for (ADR-0036 §2), with no shell. The dev
 * hub's stdin is a pipe that is never written to: when koopla ends, however
 * it ends, the pipe closes and --stop-with-stdin stops the hub. An error
 * writing to it after the child has gone is expected, and ignored.
 */
const spawnChild: Spawn = (command, args, { cwd, detached, stdio }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      // Windows has no process groups: there, detached opens a console.
      detached: detached && process.platform !== "win32",
      windowsHide: detached,
      stdio: stdio === "stdin" ? ["pipe", "ignore", "ignore"] : "inherit",
      shell: false,
    });
    child.stdin?.on("error", () => undefined);
    const exited = new Promise<number | null>((done) => {
      child.once("exit", (code) => {
        done(code);
      });
    });
    child.once("error", reject);
    child.once("spawn", () => {
      const started: Child = {
        pid: child.pid ?? 0,
        closeStdin: () => {
          child.stdin?.end();
        },
        exited,
        kill: () => {
          child.kill("SIGKILL");
        },
      };
      resolve(started);
    });
  });

/** process.kill: a process that exists but isn't ours is alive too. */
const kill: Kill = (pid, signal) => {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * The terminal for a full screen (ADR-0036 §6, §8). Raw mode reads stdin
 * as keys; leaving puts it back and stops reading, so an editor started
 * after it gets every key.
 */
function terminalOf(stdout: OutputStream): {
  readonly terminal: Terminal;
  /** Leaves the screen and raw mode, whatever ended the process. */
  readonly restore: () => void;
} {
  const stdin = process.stdin;
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const onData = (bytes: Buffer): void => {
    for (const listener of listeners) listener(bytes);
  };
  let raw = false;
  let entered = false;
  const setRaw = (on: boolean): void => {
    if (!stdin.isTTY || on === raw) return;
    stdin.setRawMode(on);
    raw = on;
    if (on) {
      stdin.on("data", onData);
      stdin.resume();
    } else {
      stdin.off("data", onData);
      stdin.pause();
    }
  };
  const leave = (): void => {
    if (entered) process.stdout.write(LEAVE_SCREEN);
    entered = false;
    setRaw(false);
  };
  const terminal: Terminal = {
    isTTY: {
      stdin: stdin.isTTY,
      stdout: process.stdout.isTTY,
    },
    size: () => ({
      columns: process.stdout.columns || 80,
      rows: process.stdout.rows || 24,
    }),
    onResize(fn) {
      process.stdout.on("resize", fn);
      return () => process.stdout.off("resize", fn);
    },
    enter() {
      setRaw(true);
      if (!entered) stdout.write(ENTER_SCREEN);
      entered = true;
    },
    leave,
    raw: setRaw,
    onKeys(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    write: (text) => {
      stdout.write(text);
    },
  };
  return { terminal, restore: leave };
}

/** fs.watch; a folder that goes away ends its watcher quietly. */
const watch: Watch = (dir, { recursive }, onChange) => {
  const watcher = watchFolder(dir, { recursive }, (_event, file) => {
    onChange(file);
  });
  watcher.on("error", () => undefined);
  return {
    close: () => {
      watcher.close();
    },
  };
};

const stdout = output(process.stdout);
const screen = terminalOf(stdout);
// A crash, an exit or a second Ctrl-C never leaves the terminal in raw mode
// or on the alternate screen; the monitor runs before Node prints the error.
process.on("exit", screen.restore);
process.on("uncaughtExceptionMonitor", screen.restore);

const controller = new AbortController();
const onSignal = (signal: "SIGINT" | "SIGTERM") => () => {
  // A second Ctrl-C exits at once.
  if (controller.signal.aborted) process.exit(ExitCode.Interrupted);
  controller.abort(signal);
};
process.on("SIGINT", onSignal("SIGINT"));
process.on("SIGTERM", onSignal("SIGTERM"));

const host: Host = {
  stdout,
  stderr: output(process.stderr),
  stdin: process.stdin,
  env: process.env,
  cwd: process.cwd(),
  now: () => Date.now(),
  // A signal ends the wait early: the step around it reports the cancel.
  sleep: (ms, options) =>
    options?.ignoreSignal === true
      ? delay(ms)
      : delay(ms, undefined, { signal: controller.signal }).catch(
          () => undefined,
        ),
  signal: controller.signal,
  exec,
  fetch: (url, init) => fetch(url, init),
  openBrowser: (url) => openBrowser(url, process.platform, launch),
  randomToken: () => randomUUID(),
  platform: process.platform,
  homedir: homedir(),
  uid: process.getuid?.(),
  spawnDetached,
  kill,
  spawn: spawnChild,
  pid: process.pid,
  terminal: screen.terminal,
  watch,
};

process.exitCode = await run(process.argv.slice(2), packageVersion(), host);
