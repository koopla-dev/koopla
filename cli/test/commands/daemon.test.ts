// koopla daemon start, stop and status in every state of ADR-0032 §9, each
// in pretty, no-color and json (ADR-0006 §9). There is no artboard: the
// Designer reviews the pretty snapshots. The machine is scripted
// (test/support/machine.ts): launchctl and systemctl, the hub binary, its
// processes and port 7400.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { start } from "../../src/commands/daemon/start.js";
import { status } from "../../src/commands/daemon/status.js";
import { stop } from "../../src/commands/daemon/stop.js";
import { capture, snapshot } from "../support/modes.js";
import {
  DAEMON_TOKEN,
  FakeMachine,
  HOMEDIR,
  type MachineOptions,
} from "../support/machine.js";
import { rmSync } from "node:fs";

const commands = [start, stop, status];

async function state(
  name: string,
  argv: readonly string[],
  options: MachineOptions = {},
): Promise<void> {
  const machine = new FakeMachine(options);
  await snapshot(
    `commands/daemon-${name}`,
    ["daemon", ...argv],
    machine.invocation({ commands }),
    ["pretty", "no-color", "json"],
  );
}

afterAll(() => {
  rmSync(HOMEDIR, { recursive: true, force: true });
});

describe("koopla daemon start", () => {
  it("started: installs the LaunchAgent and starts the hub", async () => {
    await state("start.started", ["start"]);
  });

  it("unchanged: running from the planned entry at the binary's version", async () => {
    await state("start.unchanged", ["start"], {
      running: { version: "0.1.0", entry: true },
    });
  });

  it("restarted: the binary on disk is a new version", async () => {
    await state("start.restarted", ["start"], {
      running: { version: "0.0.9", entry: true },
    });
  });

  it("restarted: the token file is one the hub refuses", async () => {
    const machine = new FakeMachine({
      running: { version: "0.1.0", entry: true },
      staleToken: true,
    });
    const { exit } = await capture(
      ["daemon", "start", "--json"],
      "json",
      machine.invocation({ commands }),
    );
    expect(exit).toBe(0);
  });

  it("port-hub: another hub serves 7400", async () => {
    await state("start.port-hub", ["start"], { port: "hub" });
  });

  it("port-other: something else serves 7400", async () => {
    await state("start.port-other", ["start"], { port: "other" });
  });

  it("binary-missing", async () => {
    await state("start.binary-missing", ["start"], { binary: null });
  });

  it("binary-invalid: --version prints something else", async () => {
    await state("start.binary-invalid", ["start"], {
      binary: { prints: "usage: koopla-hub [flags]\n", exit: 2 },
    });
  });

  it("start-failed: the hub never answers", async () => {
    await state("start.failed", ["start"], { hubStarts: false });
  });

  it("step-failed: launchctl refuses the entry, and says why", async () => {
    await state("start.step-failed", ["start"], {
      bootstrapFails:
        "\nBootstrap failed: 5: Input/output error\nTry re-running the command as root for richer errors.\n",
    });
  });

  it("no-autostart: Linux without a systemd user manager", async () => {
    await state("start.no-autostart", ["start"], {
      platform: "linux",
      systemd: false,
    });
  });

  it("systemd: Linux with a user manager", async () => {
    await state("start.systemd", ["start"], { platform: "linux" });
  });

  it("version-skew: koopla-hub isn't koopla's version", async () => {
    await state("start.version-skew", ["start"], {
      binary: { version: "0.2.0" },
    });
  });

  it("uses the user domain without an Aqua session", async () => {
    const machine = new FakeMachine({ gui: false });
    const { host } = await capture(
      ["daemon", "start"],
      "no-color",
      machine.invocation({ commands }),
    );
    expect(host.execs).toContainEqual(
      expect.objectContaining({
        command: "launchctl",
        args: ["bootstrap", "user/501", machine.entry],
      }),
    );
  });

  it("writes the plist that runs the binary found with --home", async () => {
    const machine = new FakeMachine();
    await capture(
      ["daemon", "start"],
      "no-color",
      machine.invocation({ commands }),
    );
    const plist = readFileSync(machine.entry, "utf8");
    expect(plist).toContain(`<string>${machine.bin}</string>`);
    expect(plist).toContain(`<string>${machine.home}</string>`);
    expect(readFileSync(join(machine.home, "operator-token"), "utf8")).toBe(
      `${DAEMON_TOKEN}\n`,
    );
  });
});

describe("koopla daemon stop", () => {
  it("stopped: boots it out and removes the plist", async () => {
    await state("stop.stopped", ["stop"], {
      running: { version: "0.1.0", entry: true },
    });
    expect(existsSync(new FakeMachine().entry)).toBe(false);
  });

  it("unchanged: not running and not installed", async () => {
    await state("stop.unchanged", ["stop"]);
  });

  it("entry-only: removes the login entry of a hub that wasn't running", async () => {
    await state("stop.entry-only", ["stop"], { installed: {} });
    expect(existsSync(new FakeMachine().entry)).toBe(false);
  });

  it("failed: the process outlives the stop", async () => {
    await state("stop.failed", ["stop"], {
      platform: "linux",
      systemd: false,
      running: { version: "0.1.0", entry: false },
      hubStops: false,
    });
  });

  it("without systemd, sends SIGTERM to hub.json's pid", async () => {
    const machine = new FakeMachine({
      platform: "linux",
      systemd: false,
      running: { version: "0.1.0", entry: false },
    });
    const { exit, host } = await capture(
      ["daemon", "stop"],
      "no-color",
      machine.invocation({ commands }),
    );
    expect(exit).toBe(0);
    expect(host.kills).toEqual([{ pid: 4242, signal: "SIGTERM" }]);
  });
});

describe("koopla daemon status", () => {
  it("running", async () => {
    await state("status.running", ["status"], {
      running: { version: "0.1.0", entry: true },
    });
  });

  it("stopped-installed: it starts at the next login", async () => {
    await state("status.stopped-installed", ["status"], { installed: {} });
  });

  it("stopped: not set to start at login", async () => {
    await state("status.stopped", ["status"]);
  });

  it("binary-missing: the entry runs a binary that's gone", async () => {
    await state("status.binary-missing", ["status"], {
      installed: { binary: "/opt/old/koopla-hub" },
    });
  });

  it("changes nothing", async () => {
    const machine = new FakeMachine({
      running: { version: "0.1.0", entry: true },
    });
    const { host } = await capture(
      ["daemon", "status"],
      "no-color",
      machine.invocation({ commands }),
    );
    expect(host.execs.map((e) => e.args[0])).toEqual(["print", "print"]);
    expect(host.spawns).toEqual([]);
    expect(host.kills).toEqual([]);
  });
});
