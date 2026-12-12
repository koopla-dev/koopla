// BORG-421's "done when", end to end on real processes (ADR-0032 §9): the
// local daemon starts at login, apps pair with it with no code, rules apply
// with no operator token, and a call crosses it after a reboot. It changes
// this machine's login items, so it runs only with KOOPLA_E2E_DAEMON=1,
// which only .github/workflows/daemon.yml sets: make e2e skips it.
import { execFile, spawn } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseEnv } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Child } from "../src/child.ts";
import { koopla } from "../src/cli.ts";
import { childEnv } from "../src/env.ts";
import { root } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

const enabled = process.env["KOOPLA_E2E_DAEMON"] === "1";
const platform = process.platform;
const fixtures = join(root, "e2e/fixtures/daemon");
const hubBin = join(
  root,
  "bin",
  platform === "win32" ? "koopla-hub.exe" : "koopla-hub",
);
const DAEMON = "http://127.0.0.1:7400";
const LABEL = "dev.koopla.hub";
const UNIT = "koopla-hub.service";
const RUN_KEY = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

const startMs = 30_000;
const deliveryMs = 15_000;

const run$ = promisify(execFile);

/** Runs an OS tool, and its output, whatever its exit code. */
async function os(
  command: string,
  args: readonly string[],
): Promise<{ readonly ok: boolean; readonly output: string }> {
  try {
    const { stdout, stderr } = await run$(command, [...args]);
    return { ok: true, output: stdout + stderr };
  } catch (error) {
    const { stdout = "", stderr = "" } = error as {
      stdout?: string;
      stderr?: string;
    };
    return { ok: false, output: stdout + stderr };
  }
}

async function powershell(script: string): Promise<string> {
  const { ok, output } = await os("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script,
  ]);
  if (!ok) throw new Error(`PowerShell failed: ${output}`);
  return output.trim();
}

/** What koopla daemon status --json says. */
interface Status {
  readonly ok: boolean;
  readonly running: boolean;
  readonly pid: number | null;
  readonly home: string;
  readonly autostart: {
    readonly kind: "launchd" | "systemd" | "run-key" | null;
    readonly entry: string | null;
    readonly installed: boolean;
    readonly binary: string | null;
  };
}

/** Whether a process is alive. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether a hub answers on port 7400: 401 to a request with no token. */
async function hubAnswers(): Promise<boolean> {
  try {
    const response = await fetch(`${DAEMON}/api/v1/hub`, {
      signal: AbortSignal.timeout(2_000),
    });
    return response.status === 401;
  } catch {
    return false;
  }
}

async function portFree(): Promise<boolean> {
  try {
    await fetch(`${DAEMON}/api/v1/hub`, { signal: AbortSignal.timeout(2_000) });
    return false;
  } catch {
    return true;
  }
}

interface OutboxEntry {
  readonly id: string;
  readonly attempt: number;
  readonly input: { readonly message: string };
}

describe.runIf(enabled)("the local daemon", () => {
  let run: Run;
  let env: Record<string, string>;
  let senderPort = 0;
  let broken = false;
  let stopped = false;
  const dirs = { sender: "", receiver: "" };

  beforeAll(async () => {
    run = await Run.create();
    // A home of its own, so the test never touches a developer's daemon.
    env = { KOOPLA_HOME: join(run.dir, "home") };
  });

  afterAll(async () => {
    if (!stopped) await koopla(["daemon", "stop"], { cwd: run.dir, env });
    await run.close();
  });

  beforeEach(({ skip, onTestFailed }) => {
    if (broken) skip();
    run.beginStep();
    onTestFailed(async () => {
      broken = true;
      const log = await readFile(join(env["KOOPLA_HOME"] ?? "", "hub.log"), {
        encoding: "utf8",
      }).catch(() => "(no hub.log)");
      console.error(
        `${run.report()}\n[hub.log]\n${log.split("\n").slice(-50).join("\n")}`,
      );
    });
  });

  async function status(): Promise<Status> {
    const result = run.cli(
      await koopla(["daemon", "status"], { cwd: run.dir, env }),
    );
    return result.result as unknown as Status;
  }

  /** Waits until a hub other than before's pid serves port 7400. */
  function serving(before?: number): Promise<Status> {
    return until("wait until the local hub serves", startMs, async () => {
      const now = await status();
      const fresh = now.running && now.pid !== null && now.pid !== before;
      return fresh && (await hubAnswers())
        ? { done: true, value: now }
        : { done: false, seen: JSON.stringify(now) };
    });
  }

  it("1. koopla daemon start writes the login entry and starts the hub", async () => {
    const start = run.cli(
      await koopla(["daemon", "start", "--bin", hubBin], {
        cwd: run.dir,
        env,
      }),
    );
    expect(start.result).toMatchObject({
      ok: true,
      running: true,
      change: "started",
      url: "http://localhost:7400",
    });
    const now = await status();
    console.log(`autostart: ${String(now.autostart.kind)}`);
    if (now.autostart.kind === null) return;
    expect(now.autostart).toMatchObject({ installed: true, binary: hubBin });
    if (now.autostart.kind !== "run-key") {
      const entry = await readFile(now.autostart.entry ?? "", "utf8");
      expect(entry).toContain(hubBin);
      expect(entry).toContain("--home");
      expect(entry).toContain(now.home);
    }
  });

  it("2. pairs both apps with no code and applies their rule with no operator token", async () => {
    senderPort = await freePort();
    for (const app of ["sender", "receiver"] as const) {
      const dir = join(run.dir, app);
      dirs[app] = dir;
      await mkdir(dir);
      await copyFile(
        join(fixtures, app, "koopla.json"),
        join(dir, "koopla.json"),
      );
      if (app === "sender")
        await writeFile(
          join(dir, ".env.local"),
          `KOOPLA_APP_URL=http://127.0.0.1:${String(senderPort)}/koopla\n`,
        );
      const pair = run.cli(await koopla(["pair", "--yes"], { cwd: dir, env }));
      expect(pair.result).toMatchObject({ ok: true, app });
      const vars = parseEnv(await readFile(join(dir, ".env.local"), "utf8"));
      expect(vars["KOOPLA_TOKEN"]).toMatch(/^kpl_live_/);
      expect(vars).not.toHaveProperty("KOOPLA_HUB");
    }

    const apply = run.cli(
      await koopla(["rules", "apply", join(fixtures, "rules"), "--yes"], {
        cwd: run.dir,
        env,
      }),
    );
    expect(apply.result).toMatchObject({
      ok: true,
      applied: true,
      rules: [{ rule: "record-pings", change: "added" }],
    });
  });

  it("3. a reboot: the hub stops as at sign-out, and the OS starts it as at login", async () => {
    const before = await status();
    const pid = before.pid ?? 0;
    const gone = () =>
      until("wait until the old hub is gone", startMs, async () =>
        !alive(pid) && (await portFree())
          ? { done: true, value: undefined }
          : {
              done: false,
              seen: `pid ${String(pid)} or port 7400 still in use`,
            },
      );
    const kind = before.autostart.kind;
    let path: string;
    if (kind === "launchd") {
      const uid = String(process.getuid?.() ?? 0);
      const gui = (await os("launchctl", ["print", `gui/${uid}`])).ok;
      const domain = gui ? `gui/${uid}` : `user/${uid}`;
      await os("launchctl", ["bootout", `${domain}/${LABEL}`]);
      await gone();
      const boot = await os("launchctl", [
        "bootstrap",
        domain,
        before.autostart.entry ?? "",
      ]);
      expect(boot.output).toBe("");
      path = `launchctl bootstrap ${domain}`;
    } else if (kind === "systemd") {
      await os("systemctl", ["--user", "stop", UNIT]);
      await gone();
      const login = await os("systemctl", [
        "--user",
        "start",
        "default.target",
      ]);
      expect(login.ok).toBe(true);
      path = "systemctl --user start default.target";
    } else if (kind === "run-key") {
      await powershell(`Stop-Process -Id ${String(pid)} -Force`);
      await gone();
      const line = await powershell(
        `(Get-ItemProperty -Path '${RUN_KEY}' -Name 'KooplaHub').KooplaHub`,
      );
      expect(line).toContain(hubBin);
      spawn(line, {
        shell: true,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref();
      path = "the KooplaHub value's command line";
    } else {
      // No user manager on this runner: the entry's own command line, as
      // the PM's decision allows (ADR-0032 §9).
      process.kill(pid, "SIGTERM");
      await gone();
      spawn(hubBin, ["--home", before.home, "--listen", "127.0.0.1:7400"], {
        detached: true,
        stdio: "ignore",
      }).unref();
      path = "the entry's command line, run by the test";
    }
    console.log(`reboot: ${path}`);
    const after = await serving(pid);
    expect(after.pid).not.toBe(pid);
  });

  let sender: Child;
  let receiver: Child;

  it("4. starts both apps with only their .env.local", async () => {
    const start = (app: "sender" | "receiver") =>
      run.track(
        Child.start(app, process.execPath, [join(fixtures, app, "app.ts")], {
          cwd: dirs[app],
          env: childEnv(),
        }),
      );
    sender = start("sender");
    receiver = start("receiver");
    const ready = { sender: false, receiver: false };
    void sender.firstMatch(/^sender ready$/).then(() => {
      ready.sender = true;
    });
    void receiver.firstMatch(/^receiver online$/).then(() => {
      ready.receiver = true;
    });
    await until(
      "wait until the sender serves and the receiver is online",
      startMs,
      () =>
        Promise.resolve(
          ready.sender && ready.receiver
            ? { done: true, value: undefined }
            : { done: false, seen: JSON.stringify(ready) },
        ),
      [sender, receiver],
    );
  });

  it("5. a ping crosses the daemon to the receiver as attempt 1", async () => {
    const message = "hello through the local daemon";
    const sent = await fetch(`http://127.0.0.1:${String(senderPort)}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message }),
    });
    expect(sent.status).toBe(200);

    const box = join(dirs.receiver, "outbox.jsonl");
    const entries = await until(
      "wait until the receiver records the ping",
      deliveryMs,
      async () => {
        const text = await readFile(box, "utf8").catch(() => "");
        const lines = text.split("\n").filter(Boolean);
        return lines.length > 0
          ? {
              done: true,
              value: lines.map((l) => JSON.parse(l) as OutboxEntry),
            }
          : { done: false, seen: "an empty outbox" };
      },
      [sender, receiver],
    );
    expect(entries.map((e) => [e.attempt, e.input])).toEqual([
      [1, { message }],
    ]);

    const now = await status();
    expect(now.running).toBe(true);
    if (now.autostart.kind !== null) expect(now.autostart.installed).toBe(true);
  });

  it("6. koopla daemon stop: the entry, the process and the port are gone", async () => {
    const before = await status();
    await sender.stop();
    await receiver.stop();
    const stop = run.cli(
      await koopla(["daemon", "stop"], { cwd: run.dir, env }),
    );
    stopped = true;
    expect(stop.result).toMatchObject({
      ok: true,
      running: false,
      change: "stopped",
    });
    const after = await status();
    expect(after.autostart.installed).toBe(false);
    expect(alive(before.pid ?? 0)).toBe(false);
    expect(await portFree()).toBe(true);
    if (
      before.autostart.kind === "launchd" ||
      before.autostart.kind === "systemd"
    )
      await expect(readFile(before.autostart.entry ?? "")).rejects.toThrow();
  });
});
