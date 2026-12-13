// Runs one invocation in several modes and compares each with
// test/__snapshots__/<name>.<mode>.txt (ADR-0006 §7). Every file ends with
// the exit code.
import { expect } from "vitest";
import { run } from "../../src/cli.js";
import type { Command } from "../../src/router/index.js";
import { fakeHost, type FakeHost, type FakeOptions } from "./host.js";
import { replay } from "./screen.js";

export const allModes = [
  "pretty",
  "no-color",
  "json",
  "piped",
  "forced",
] as const;
export const commandModes = ["pretty", "no-color", "json"] as const;
export type ModeName = (typeof allModes)[number];

export const VERSION = "0.1.0";
const UTF8 = { LANG: "en_US.UTF-8" };

export interface Invocation {
  readonly commands?: readonly Command[];
  /** A fresh working directory for each mode, such as a fixture app's copy. */
  readonly cwd?: () => string;
  readonly exec?: FakeOptions["exec"];
  /** A fresh fetch for each mode, such as a scripted hub's. */
  readonly fetch?: () => NonNullable<FakeOptions["fetch"]>;
  readonly answers?: readonly string[];
  /** What's piped to stdin, which then isn't a terminal. */
  readonly piped?: string;
  /**
   * Secrets, such as a token typed or piped: no write on stdout or stderr
   * may contain one, in any mode, escape sequences and redraws included.
   */
  readonly secret?: string | readonly string[];
  /**
   * The one string that may carry a secret, such as a sign-in address with
   * its state: every copy of it is taken out before the check.
   */
  readonly carrier?: string;
  /**
   * --json may write one line on stderr: a sign-in's address (OUTPUT.md
   * §2). The json snapshot then shows stderr too.
   */
  readonly jsonStderr?: boolean;
  /** Whether the browser opener starts: it does by default. */
  readonly opens?: boolean;
  readonly columns?: number;
  /** The terminal's rows, for a full-screen command (ADR-0036 §6). */
  readonly rows?: number;
  /**
   * A command that streams JSON Lines (ADR-0036 §11): --json writes one
   * object per line, and its last record even when a signal stops it.
   */
  readonly jsonLines?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  /** The clock, read after fetch() is made, so a script can move it. */
  readonly now?: () => number;
  /** Waits on the clock, as now: a script moves it. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Called once the run has started, e.g. to abort it. */
  readonly during?: (host: FakeHost) => void;
  /** The OS, its home directory and its processes (ADR-0032 §6). */
  readonly platform?: string;
  readonly homedir?: string;
  readonly spawnDetached?: FakeOptions["spawnDetached"];
  /** A fresh kill for each mode, as fetch. */
  readonly kill?: () => NonNullable<FakeOptions["kill"]>;
  /** A fresh spawn for each mode, as fetch: the children it starts (ADR-0036 §2). */
  readonly spawn?: () => NonNullable<FakeOptions["spawn"]>;
  /** koopla's own pid. */
  readonly pid?: number;
  /** Runs before each mode's run, such as to set a machine up again. */
  readonly before?: () => void;
  /** What a snapshot shows of the output, such as a temporary path made fixed. */
  readonly shown?: (text: string) => string;
}

export interface Captured {
  readonly exit: number;
  readonly host: FakeHost;
}

export function hostFor(mode: ModeName, invocation: Invocation = {}): FakeHost {
  const tty = mode === "pretty" || mode === "no-color" || mode === "json";
  const env = {
    ...UTF8,
    ...(mode === "no-color" ? { NO_COLOR: "1" } : {}),
    ...(mode === "forced" ? { FORCE_COLOR: "1" } : {}),
    ...invocation.env,
  };
  const options: FakeOptions = {
    stdoutTTY: tty,
    stderrTTY: tty,
    stdinTTY: tty,
    env,
    ...(invocation.columns === undefined
      ? {}
      : { columns: invocation.columns }),
    ...(invocation.rows === undefined ? {} : { rows: invocation.rows }),
    ...(invocation.answers === undefined
      ? {}
      : { answers: invocation.answers }),
    ...(invocation.piped === undefined ? {} : { piped: invocation.piped }),
    ...(invocation.cwd === undefined ? {} : { cwd: invocation.cwd() }),
    ...(invocation.exec === undefined ? {} : { exec: invocation.exec }),
    ...(invocation.fetch === undefined ? {} : { fetch: invocation.fetch() }),
    ...(invocation.now === undefined ? {} : { now: invocation.now }),
    ...(invocation.sleep === undefined ? {} : { sleep: invocation.sleep }),
    ...(invocation.opens === undefined ? {} : { opens: invocation.opens }),
    ...(invocation.platform === undefined
      ? {}
      : { platform: invocation.platform }),
    ...(invocation.homedir === undefined
      ? {}
      : { homedir: invocation.homedir }),
    ...(invocation.spawnDetached === undefined
      ? {}
      : { spawnDetached: invocation.spawnDetached }),
    ...(invocation.kill === undefined ? {} : { kill: invocation.kill() }),
    ...(invocation.spawn === undefined ? {} : { spawn: invocation.spawn() }),
    ...(invocation.pid === undefined ? {} : { pid: invocation.pid }),
  };
  return fakeHost(options);
}

export async function capture(
  argv: readonly string[],
  mode: ModeName,
  invocation: Invocation = {},
): Promise<Captured> {
  invocation.before?.();
  const host = hostFor(mode, invocation);
  const args = mode === "json" ? [...argv, "--json"] : argv;
  const running = run(args, VERSION, host, invocation.commands ?? []);
  invocation.during?.(host);
  const exit = await running;
  const secrets =
    invocation.secret === undefined ? [] : [invocation.secret].flat();
  for (const stream of ["stdout", "stderr"] as const) {
    const text =
      invocation.carrier === undefined
        ? host.text(stream)
        : host.text(stream).replaceAll(invocation.carrier, "");
    for (const secret of secrets)
      expect(
        text,
        `${stream} never shows the secret, in ${mode}`,
      ).not.toContain(secret);
  }
  return { exit, host };
}

/** What a mode's snapshot file holds. */
export function render(
  mode: ModeName,
  { exit, host }: Captured,
  columns = 80,
  jsonLines = false,
  jsonStderr = false,
): string {
  const footer = `[exit ${String(exit)}]\n`;
  if (mode === "pretty") {
    const screen = replay(host.writes.map((w) => w.text).join(""), columns);
    expect(screen.cursorVisible, "the cursor is shown again at the end").toBe(
      true,
    );
    return `${screen.text}\n\n${footer}`;
  }
  if (mode === "json") {
    const stdout = host.text("stdout");
    const stderr = host.text("stderr");
    if (jsonLines) {
      expect(stderr, "--json leaves stderr silent").toBe("");
      const lines = stdout.split("\n");
      expect(lines.pop(), "every record ends with a newline").toBe("");
      for (const line of lines)
        expect(
          () => JSON.parse(line) as unknown,
          "--json prints one JSON object per line",
        ).not.toThrow();
      return `${stdout}\n${footer}`;
    }
    if (jsonStderr)
      expect(stderr, "--json writes at most one line on stderr").toMatch(
        /^(?:[^\n]*\n)?$/u,
      );
    else expect(stderr, "--json leaves stderr silent").toBe("");
    if (exit === 130 || exit === 143) {
      expect(stdout, "a signal stops the run without writing anything").toBe(
        "",
      );
      return `(nothing)\n\n${footer}`;
    }
    expect(
      () => JSON.parse(stdout) as unknown,
      "--json prints one JSON object",
    ).not.toThrow();
    return jsonStderr
      ? `${stdout}\n--- stderr\n${stderr === "" ? "(nothing)\n" : stderr}\n${footer}`
      : `${stdout}\n${footer}`;
  }
  const stream = (name: "stdout" | "stderr"): string => {
    const text = host.text(name);
    if (mode === "piped")
      expect(text, `${name} has no escape sequences when piped`).not.toContain(
        "\u001b",
      );
    const screen = replay(text, Number.MAX_SAFE_INTEGER).text;
    return screen.trim() === "" ? "(nothing)" : screen;
  };
  return `--- stdout\n${stream("stdout")}\n--- stderr\n${stream("stderr")}\n\n${footer}`;
}

/** Snapshots one invocation in each of the given modes. */
export async function snapshot(
  name: string,
  argv: readonly string[],
  invocation: Invocation = {},
  modes: readonly ModeName[] = allModes,
): Promise<void> {
  for (const mode of modes) {
    const captured = await capture(argv, mode, invocation);
    const text = render(
      mode,
      captured,
      invocation.columns,
      invocation.jsonLines,
      invocation.jsonStderr,
    );
    await expect(invocation.shown?.(text) ?? text).toMatchFileSnapshot(
      `../__snapshots__/${name}.${mode}.txt`,
    );
  }
}
