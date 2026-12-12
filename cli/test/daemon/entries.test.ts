// The login entries (ADR-0032 §5): what each one writes, checked against
// golden files with a home that needs every kind of quoting, and the steps
// each runs through launchctl, systemctl and PowerShell, which are scripted.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalHub } from "@koopla/spec/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  autostartOf,
  EntryStepError,
  homeOf,
  powershell,
  PRELUDE,
  printed,
  quoted,
  type EntryHost,
  type Home,
} from "../../src/daemon/index.js";
import * as launchd from "../../src/daemon/entries/launchd.js";
import * as runKey from "../../src/daemon/entries/run-key.js";
import * as systemd from "../../src/daemon/entries/systemd.js";
import type { ExecResult } from "../../src/router/index.js";

const golden = (name: string) =>
  new URL(`./golden/${name}`, import.meta.url).pathname;

/** A home with a space, quotes, &, %, $, < and non-ASCII. */
const ODD_POSIX = '/home/Zoë O\'Brien/"Kö" & <100%> $HOME';
const ODD_BIN = "/opt/Kööpla & co/bin/koopla-hub";
const ODD_WIN = "C:\\Users\\Zoë O'Brien\\Kööpla & 100%";
const ODD_WIN_BIN = "C:\\Program Files\\Kööpla's\\koopla-hub.exe";

const posixHome = homeOf("linux", { KOOPLA_HOME: ODD_POSIX }, "/home/ada");
const winHome = homeOf("win32", { KOOPLA_HOME: ODD_WIN }, "C:\\Users\\Ada");

describe("what each entry writes", () => {
  it("a plist", async () => {
    const text = launchd.plist(ODD_BIN, posixHome);
    await expect(text).toMatchFileSnapshot(golden("dev.koopla.hub.plist"));
    expect(launchd.binaryOf(text)).toBe(ODD_BIN);
  });

  it("a systemd unit", async () => {
    const text = systemd.unit(ODD_BIN, posixHome);
    await expect(text).toMatchFileSnapshot(golden("koopla-hub.service"));
    expect(systemd.binaryOf(text)).toBe(ODD_BIN);
  });

  it.each([
    ["a\\b", '"a\\\\b"'],
    ['say "hi"', '"say \\"hi\\""'],
    ["100%", '"100%%"'],
    ["$HOME", '"$$HOME"'],
  ])("quotes %s in ExecStart as %s", (arg, out) => {
    expect(systemd.quote(arg)).toBe(out);
  });

  it("a Run value and the scripts that keep it", async () => {
    const value = runKey.runValue(ODD_WIN_BIN, winHome);
    expect(value).toBe(
      `"${ODD_WIN_BIN}" --home "${ODD_WIN}" --listen 127.0.0.1:7400`,
    );
    expect(runKey.binaryOf(value)).toBe(ODD_WIN_BIN);
    expect(runKey.binaryOf("C:\\hub.exe --home x")).toBe("C:\\hub.exe");
    const scripts = [
      runKey.readScript(),
      runKey.writeScript(value),
      runKey.deleteScript(),
      runKey.stopScript(4242, [ODD_WIN_BIN, "C:\\old\\koopla-hub.exe"]),
    ].join("\n\n# ---\n\n");
    await expect(`${scripts}\n`).toMatchFileSnapshot(golden("run-key.ps1"));
  });
});

describe("powershell", () => {
  it("passes the script as UTF-16LE base64, one argument cmd.exe won't split", () => {
    const script = `Write-Output ${quoted('Zoë\'s "hub" & 100%')}`;
    const { command, args } = powershell(script);
    expect(command).toBe("powershell.exe");
    expect(args.slice(0, 3)).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
    ]);
    expect(args[3]).toMatch(/^[A-Za-z0-9+/=]+$/u);
    expect(Buffer.from(args[3] ?? "", "base64").toString("utf16le")).toBe(
      `${PRELUDE}${script}`,
    );
    expect(quoted("O'Brien")).toBe("'O''Brien'");
  });
});

describe("what a PowerShell script printed", () => {
  const record =
    '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T></TN><MS><I64 N="SourceId">1</I64><PR N="Record"><AV>Preparing modules for first use.</AV></PR></MS></Obj></Objs>\r\n';
  it.each([
    ["before the value", `${record}"C:\\hub.exe" --home x`],
    ["after the value", `"C:\\hub.exe" --home x${record}`],
    ["twice", `${record}"C:\\hub.exe" --home x${record}`],
  ])("drops CLIXML %s", (_, output) => {
    expect(printed(output)).toBe('"C:\\hub.exe" --home x');
  });

  it("keeps an error's own line", () => {
    expect(printed(`${record}Access denied.\r\n`)).toBe("Access denied.\r\n");
  });
});

// ---- the steps -----------------------------------------------------------

const RUNNING: LocalHub = {
  pid: 4242,
  url: "http://127.0.0.1:7400",
  version: "0.2.0",
  startedAt: "2026-12-12T09:14:03.120Z",
};

type Answer = (step: string) => ExecResult | undefined;

/** A host that records each step, PowerShell's decoded, and answers it. */
function machine(homedir: string, answer: Answer = () => undefined) {
  const steps: string[] = [];
  const spawned: string[][] = [];
  const slept: number[] = [];
  const alive = new Set([RUNNING.pid]);
  const host: EntryHost = {
    env: {},
    homedir,
    uid: 501,
    cwd: homedir,
    exec: (command, args) => {
      const step =
        command === "powershell.exe"
          ? `ps: ${Buffer.from(args[3] ?? "", "base64")
              .toString("utf16le")
              .slice(PRELUDE.length)}`
          : [command, ...args].join(" ");
      steps.push(step);
      return Promise.resolve(answer(step) ?? { exitCode: 0, output: "" });
    },
    signal: new AbortController().signal,
    spawnDetached: (command, args) => {
      spawned.push([command, ...args]);
      return Promise.resolve(5151);
    },
    kill: (pid) => alive.has(pid),
    sleep: (ms) => {
      slept.push(ms);
      return Promise.resolve();
    },
  };
  return { host, steps, spawned, slept, alive };
}

const fail = (output = "nope"): ExecResult => ({ exitCode: 1, output });

let homedir: string;
let home: Home;
beforeEach(() => {
  homedir = mkdtempSync(join(tmpdir(), "koopla-entries-"));
  home = homeOf("darwin", {}, homedir);
});
afterEach(() => {
  rmSync(homedir, { recursive: true, force: true });
});

describe("launchd", () => {
  const plist = () =>
    join(homedir, "Library", "LaunchAgents", "dev.koopla.hub.plist");

  it("writes the plist, unloads any old one and bootstraps it in the gui domain", async () => {
    const m = machine(homedir, (step) =>
      step.startsWith("launchctl bootout") ? fail() : undefined,
    );
    const entry = await autostartOf("darwin", m.host, home);
    expect(entry?.kind).toBe("launchd");
    await entry?.start("/usr/local/bin/koopla-hub", undefined);
    expect(m.steps).toEqual([
      "launchctl print gui/501",
      "launchctl bootout gui/501/dev.koopla.hub",
      `launchctl bootstrap gui/501 ${plist()}`,
    ]);
    expect(readFileSync(plist(), "utf8")).toBe(
      launchd.plist("/usr/local/bin/koopla-hub", home),
    );
  });

  it("uses the user domain without an Aqua session", async () => {
    const m = machine(homedir, (step) =>
      step === "launchctl print gui/501" ? fail() : undefined,
    );
    const entry = await autostartOf("darwin", m.host, home);
    await entry?.start("/usr/local/bin/koopla-hub", RUNNING);
    expect(m.steps.slice(1)).toEqual([
      "launchctl bootout user/501/dev.koopla.hub",
      `launchctl bootstrap user/501 ${plist()}`,
    ]);
  });

  it("tries bootstrap again while the bootout finishes", async () => {
    let refused = 2;
    const m = machine(homedir, (step) =>
      step.startsWith("launchctl bootstrap") && refused-- > 0
        ? fail("Bootstrap failed: 5: Input/output error")
        : undefined,
    );
    await (
      await autostartOf("darwin", m.host, home)
    )?.start("/bin/hub", undefined);
    expect(m.steps.filter((s) => s.includes("bootstrap"))).toHaveLength(3);
    expect(m.slept).toEqual([500, 500]);
  });

  it("gives up after five tries with launchctl's output", async () => {
    const m = machine(homedir, (step) =>
      step.startsWith("launchctl bootstrap")
        ? fail("Bootstrap failed: 5: Input/output error")
        : undefined,
    );
    const entry = await autostartOf("darwin", m.host, home);
    const error = await entry
      ?.start("/bin/hub", undefined)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EntryStepError);
    expect((error as EntryStepError).output).toBe(
      "Bootstrap failed: 5: Input/output error",
    );
    expect(m.slept).toHaveLength(4);
  });

  it("reads the plist and whether it is loaded", async () => {
    const m = machine(homedir, (step) =>
      step === "launchctl print gui/501/dev.koopla.hub" ? fail() : undefined,
    );
    const entry = await autostartOf("darwin", m.host, home);
    await expect(entry?.read()).resolves.toBeUndefined();
    await entry?.start("/bin/hub", undefined);
    await expect(entry?.read()).resolves.toEqual({
      content: launchd.plist("/bin/hub", home),
      binary: "/bin/hub",
      loaded: false,
    });
  });

  it("stops: bootout, then the plist goes", async () => {
    const m = machine(homedir);
    const entry = await autostartOf("darwin", m.host, home);
    await entry?.start("/bin/hub", undefined);
    m.steps.length = 0;
    await expect(entry?.stop(RUNNING)).resolves.toBe("stopped");
    expect(m.steps).toEqual(["launchctl bootout gui/501/dev.koopla.hub"]);
    expect(existsSync(plist())).toBe(false);
  });
});

describe("systemd", () => {
  const unitFile = () =>
    join(homedir, ".config", "systemd", "user", "koopla-hub.service");

  it("is none without a user manager", async () => {
    const m = machine(homedir, (step) =>
      step === "systemctl --user show-environment" ? fail() : undefined,
    );
    await expect(autostartOf("linux", m.host, home)).resolves.toBeUndefined();
  });

  it("writes the unit, reloads, enables and restarts it", async () => {
    const m = machine(homedir);
    const entry = await autostartOf("linux", m.host, home);
    expect(entry?.entry).toBe(unitFile());
    await entry?.start("/bin/hub", RUNNING);
    expect(m.steps).toEqual([
      "systemctl --user show-environment",
      "systemctl --user daemon-reload",
      "systemctl --user enable koopla-hub.service",
      "systemctl --user restart koopla-hub.service",
    ]);
    expect(readFileSync(unitFile(), "utf8")).toBe(
      systemd.unit("/bin/hub", home),
    );
  });

  it("puts the unit under XDG_CONFIG_HOME", () => {
    expect(systemd.unitDir({ env: { XDG_CONFIG_HOME: "/xdg" }, homedir })).toBe(
      "/xdg/systemd/user",
    );
  });

  it("reports systemctl's output when a step fails", async () => {
    const m = machine(homedir, (step) =>
      step.endsWith("enable koopla-hub.service")
        ? fail("Failed to enable unit: Unit file is masked.")
        : undefined,
    );
    const entry = await autostartOf("linux", m.host, home);
    const error = await entry
      ?.start("/bin/hub", undefined)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EntryStepError);
    expect((error as Error).message).toBe(
      "systemctl --user enable koopla-hub.service exited with 1",
    );
  });

  it("stops: disable --now, the unit goes, reload", async () => {
    const m = machine(homedir);
    const entry = await autostartOf("linux", m.host, home);
    await entry?.start("/bin/hub", undefined);
    m.steps.length = 0;
    await expect(entry?.stop(RUNNING)).resolves.toBe("stopped");
    expect(m.steps).toEqual([
      "systemctl --user disable --now koopla-hub.service",
      "systemctl --user daemon-reload",
    ]);
    expect(existsSync(unitFile())).toBe(false);
  });
});

describe("the Run key", () => {
  const BIN = "C:\\Koopla\\koopla-hub.exe";
  const OLD = "C:\\Old\\koopla-hub.exe";
  const wHome = homeOf("win32", {}, "C:\\Users\\Ada");
  const value = (bin: string) => runKey.runValue(bin, wHome);
  const installed =
    (bin: string | undefined): Answer =>
    (step) =>
      step === `ps: ${runKey.readScript()}`
        ? bin === undefined
          ? { exitCode: 3, output: "" }
          : { exitCode: 0, output: value(bin) }
        : undefined;

  it("writes the value, stops the hub it ran and starts this one", async () => {
    const m = machine(homedir, installed(OLD));
    const entry = await autostartOf("win32", m.host, wHome);
    await entry?.start(BIN, RUNNING);
    expect(m.steps).toEqual([
      `ps: ${runKey.readScript()}`,
      `ps: ${runKey.writeScript(value(BIN))}`,
      `ps: ${runKey.stopScript(4242, [BIN, OLD])}`,
    ]);
    expect(m.spawned).toEqual([
      [BIN, "--home", wHome.dir, "--listen", "127.0.0.1:7400"],
    ]);
  });

  it("starts the hub without a stop when none runs", async () => {
    const m = machine(homedir, installed(undefined));
    m.alive.clear();
    await (await autostartOf("win32", m.host, wHome))?.start(BIN, RUNNING);
    expect(m.steps).toHaveLength(2);
    expect(m.spawned).toHaveLength(1);
  });

  it("reads the value as always loaded", async () => {
    const m = machine(homedir, installed(BIN));
    const entry = await autostartOf("win32", m.host, wHome);
    expect(entry?.entry).toBe(
      "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\KooplaHub",
    );
    await expect(entry?.read()).resolves.toEqual({
      content: value(BIN),
      binary: BIN,
      loaded: true,
    });
  });

  it("reads the value past the CLIXML PowerShell writes to stderr", async () => {
    const clixml =
      '#< CLIXML\r\n<Objs Version="1.1.0.1"><Obj S="progress" RefId="0"></Obj></Objs>\r\n';
    const m = machine(homedir, (step) =>
      step === `ps: ${runKey.readScript()}`
        ? { exitCode: 0, output: `${clixml}${value(BIN)}` }
        : undefined,
    );
    const entry = await autostartOf("win32", m.host, wHome);
    await expect(entry?.read()).resolves.toEqual({
      content: value(BIN),
      binary: BIN,
      loaded: true,
    });
  });

  it("stops: deletes the value, then the process", async () => {
    const m = machine(homedir, installed(BIN));
    const entry = await autostartOf("win32", m.host, wHome);
    await expect(entry?.stop(RUNNING)).resolves.toBe("stopped");
    expect(m.steps.slice(1)).toEqual([
      `ps: ${runKey.deleteScript()}`,
      `ps: ${runKey.stopScript(4242, [BIN])}`,
    ]);
  });

  it("leaves a pid alone that another program has now", async () => {
    const m = machine(homedir, (step) =>
      step.includes("Get-Process")
        ? { exitCode: 4, output: "" }
        : installed(BIN)(step),
    );
    const entry = await autostartOf("win32", m.host, wHome);
    await expect(entry?.stop(RUNNING)).resolves.toBe("not-the-hub");
  });

  it("reports a refused write by what it did, with what PowerShell said", async () => {
    const m = machine(homedir, (step) =>
      step.includes("New-ItemProperty")
        ? fail("Requested registry access is not allowed.")
        : installed(undefined)(step),
    );
    const entry = await autostartOf("win32", m.host, wHome);
    const error: unknown = await entry
      ?.start(BIN, undefined)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EntryStepError);
    expect(error).toMatchObject({
      message:
        "PowerShell writing HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\KooplaHub exited with 1",
      output: "Requested registry access is not allowed.",
    });
    expect(m.spawned).toEqual([]);
  });

  it("makes the Run key only when it is missing, and stops at an error", () => {
    const script = runKey.writeScript(value(BIN));
    expect(script).toMatch(/^\$ErrorActionPreference = 'Stop'\ntry \{\n/u);
    expect(script).toContain(
      "if (-not (Test-Path -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run')) { New-Item -Path",
    );
    expect(script).not.toContain(
      "New-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Force",
    );
    expect(script).toMatch(
      /\} catch \{\n {2}\[Console\]::Error\.WriteLine\(\$_\.Exception\.Message\)\n {2}exit 1\n\}$/u,
    );
  });
});
