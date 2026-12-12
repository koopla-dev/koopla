// The dev hub (ADR-0033 §2, §3): owning one, joining one, a stale pointer,
// the race of two creates, a failed start and stopping. The machine is
// scripted: folders on disk, the hub binary's children as FakeChilds.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  HubBinaryMissingError,
  PlatformUnsupportedError,
} from "../../src/daemon/index.js";
import {
  DevHubStartError,
  openDevHub,
  readPointer,
  stopDevHub,
  type DevHub,
  type OwnedDevHub,
} from "../../src/devhub/index.js";
import { CancelledError } from "../../src/kit/index.js";
import {
  DevMachine,
  DEV_TOKEN,
  FIRST_FREE_PORT,
  HUB_VERSION,
} from "../support/dev-hub.js";

const posix = process.platform !== "win32";
const STARTED_IN = "/Users/ada/shop";

let machines: DevMachine[] = [];
function machine(options?: ConstructorParameters<typeof DevMachine>[0]) {
  const m = new DevMachine(options);
  machines.push(m);
  return m;
}
beforeEach(() => {
  machines = [];
});
afterEach(() => {
  for (const m of machines) m.remove();
});

function own(hub: DevHub): OwnedDevHub {
  if (hub.kind !== "own") throw new Error(`expected to own, got ${hub.kind}`);
  return hub;
}

const mode = (path: string): number => statSync(path).mode & 0o777;

describe.runIf(posix)("owning the dev hub", () => {
  it("starts koopla-hub on 7400 in a fresh 0700 session folder, and points to it", async () => {
    const m = machine();
    const host = m.host();
    const hub = own(
      await openDevHub(host, { startedIn: STARTED_IN, tmpdir: m.tmp }),
    );

    expect(hub).toMatchObject({
      kind: "own",
      url: "http://localhost:7400",
      token: DEV_TOKEN,
      portTaken: false,
      binary: { path: m.bin, version: HUB_VERSION, source: "env" },
    });
    expect(basename(hub.home)).toMatch(/^koopla-dev-[\w-]{6}$/u);
    expect(join(hub.home, "..")).toBe(m.tmp);
    expect(mode(hub.home)).toBe(0o700);
    expect(hub.log).toBe(join(hub.home, "hub.log"));

    expect(m.spawned).toHaveLength(1);
    const [spawned] = m.spawned;
    expect(spawned?.command).toBe(m.bin);
    expect(spawned?.args).toEqual([
      "--home",
      hub.home,
      "--listen",
      "127.0.0.1:7400",
      "--name",
      "koopla dev",
      "--stop-with-stdin",
    ]);
    expect(spawned?.options).toEqual({
      cwd: hub.home,
      detached: true,
      stdio: "stdin",
    });
    expect(hub.child.pid).toBe(spawned?.child.pid);

    expect(await readPointer(m.pointer)).toMatchObject({
      kind: "found",
      pointer: { pid: 4100, home: hub.home, startedIn: STARTED_IN },
    });
    expect(mode(m.pointer)).toBe(0o600);
  });

  it.each(["hub", "other"] as const)(
    "asks for any port when 7400 answers as %s, and says 7400 is in use",
    async (port) => {
      const m = machine({ port });
      const hub = own(
        await openDevHub(m.host(), { startedIn: STARTED_IN, tmpdir: m.tmp }),
      );
      expect(m.spawned[0]?.args).toContain("127.0.0.1:0");
      expect(hub.portTaken).toBe(true);
      expect(hub.url).toBe(`http://localhost:${String(FIRST_FREE_PORT)}`);
    },
  );

  it("stops it: closes stdin, waits through a Ctrl-C, deletes the session folder and the pointer", async () => {
    const m = machine();
    const host = m.host();
    const hub = own(
      await openDevHub(host, { startedIn: STARTED_IN, tmpdir: m.tmp }),
    );
    const child = m.spawned[0]?.child;
    host.abort("SIGINT");

    await expect(stopDevHub(host, hub)).resolves.toEqual({ killed: false });
    expect(child?.stdinClosed).toBe(true);
    expect(child?.killed).toBe(false);
    expect(existsSync(hub.home)).toBe(false);
    expect(existsSync(m.pointer)).toBe(false);
  });

  it("kills a hub still running 15 s after its stdin closed", async () => {
    const m = machine({ hub: { kind: "starts", ignoresStdin: true } });
    const host = m.host();
    const hub = own(
      await openDevHub(host, { startedIn: STARTED_IN, tmpdir: m.tmp }),
    );
    host.abort("SIGTERM");
    const before = m.clock;

    await expect(stopDevHub(host, hub)).resolves.toEqual({ killed: true });
    expect(m.spawned[0]?.child.killed).toBe(true);
    expect(m.clock - before).toBe(15_000);
    expect(m.slept.slice(-1)[0]).toEqual({ ms: 100, ignoreSignal: true });
    expect(existsSync(hub.home)).toBe(false);
    expect(existsSync(m.pointer)).toBe(false);
  });

  it("leaves a pointer another koopla dev wrote meanwhile", async () => {
    const m = machine();
    const host = m.host();
    const hub = own(
      await openDevHub(host, { startedIn: STARTED_IN, tmpdir: m.tmp }),
    );
    const other = JSON.stringify({ pid: 777, home: "/x", startedIn: "/y" });
    writeFileSync(m.pointer, other);
    await stopDevHub(host, hub);
    expect(readFileSync(m.pointer, "utf8")).toBe(other);
  });
});

describe.runIf(posix)("a start that fails", () => {
  it("is E-DEV-HUB-START with the hub's last ERROR line, and leaves nothing behind", async () => {
    const m = machine({
      hub: {
        kind: "fails",
        exitCode: 1,
        log: [
          'time=2026-12-12T09:14:03.120Z level=INFO msg="koopla-hub starting"',
          'time=2026-12-12T09:14:03.121Z level=ERROR msg="koopla-hub can\'t use its home" home=/tmp/x error="open /tmp/x/hub.db: permission denied"',
          'time=2026-12-12T09:14:03.122Z level=ERROR msg="koopla-hub can\'t start" error="listen tcp 127.0.0.1:7400: bind: address already in use"',
          'time=2026-12-12T09:14:03.123Z level=INFO msg="koopla-hub stopped"',
          "",
        ].join("\n"),
      },
    });
    const error = await openDevHub(m.host(), {
      startedIn: STARTED_IN,
      tmpdir: m.tmp,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DevHubStartError);
    expect(error).toMatchObject({
      failure: { kind: "exited", exitCode: 1 },
      logged: {
        msg: "koopla-hub can't start",
        error: "listen tcp 127.0.0.1:7400: bind: address already in use",
      },
    });
    expect(existsSync(m.pointer)).toBe(false);
    expect(readdir(m.tmp)).toEqual([]);
  });

  it("names the exit code when the log has no error", async () => {
    const m = machine({ hub: { kind: "fails", exitCode: 2 } });
    const error = await openDevHub(m.host(), {
      startedIn: STARTED_IN,
      tmpdir: m.tmp,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({
      failure: { kind: "exited", exitCode: 2 },
      logged: undefined,
    });
  });

  it("gives up after 15 s with no hub.json, and stops the child", async () => {
    const m = machine({ hub: { kind: "hangs" } });
    const error = await openDevHub(m.host(), {
      startedIn: STARTED_IN,
      tmpdir: m.tmp,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ failure: { kind: "timeout" } });
    expect(m.spawned[0]?.child.stdinClosed).toBe(true);
    expect(existsSync(m.pointer)).toBe(false);
    expect(readdir(m.tmp)).toEqual([]);
  });

  it("is E-HUB-BINARY-MISSING with no binary, and leaves nothing behind", async () => {
    const m = machine();
    const host = m.host({
      env: { KOOPLA_HUB_BIN: "", PATH: join(m.root, "nothing") },
    });
    await expect(
      openDevHub(host, { startedIn: STARTED_IN, tmpdir: m.tmp }),
    ).rejects.toBeInstanceOf(HubBinaryMissingError);
    expect(m.spawned).toEqual([]);
    expect(existsSync(m.pointer)).toBe(false);
    expect(readdir(m.tmp)).toEqual([]);
  });

  it("is a spawn failure when the binary can't be started", async () => {
    const m = machine();
    const host = m.host();
    const failing = {
      ...host,
      spawn: () => Promise.reject(new Error("EACCES")),
    };
    const error = await openDevHub(failing, {
      startedIn: STARTED_IN,
      tmpdir: m.tmp,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({
      failure: { kind: "spawn", message: "EACCES" },
    });
    expect(existsSync(m.pointer)).toBe(false);
  });

  it("stops the child and cleans up when Ctrl-C comes during the start", async () => {
    const m = machine({ hub: { kind: "hangs" } });
    const host = m.host();
    m.after(300, () => {
      host.abort("SIGINT");
    });
    await expect(
      openDevHub(host, { startedIn: STARTED_IN, tmpdir: m.tmp }),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(m.spawned[0]?.child.stdinClosed).toBe(true);
    expect(existsSync(m.pointer)).toBe(false);
    expect(readdir(m.tmp)).toEqual([]);
  });

  it("refuses a platform with no Koopla home", async () => {
    const m = machine();
    const host = { ...m.host(), platform: "aix" };
    await expect(
      openDevHub(host, { startedIn: STARTED_IN, tmpdir: m.tmp }),
    ).rejects.toBeInstanceOf(PlatformUnsupportedError);
  });
});

describe.runIf(posix)("joining the dev hub", () => {
  it("joins the hub a live koopla dev points to, starting nothing", async () => {
    const m = machine();
    const owner = m.host({ pid: 4242 });
    const owned = own(
      await openDevHub(owner, {
        startedIn: "/Users/ada/invoicer",
        tmpdir: m.tmp,
      }),
    );
    const pointer = readFileSync(m.pointer, "utf8");

    const joined = await openDevHub(m.host({ pid: 4343 }), {
      startedIn: STARTED_IN,
      tmpdir: m.tmp,
    });
    expect(joined).toEqual({
      kind: "joined",
      url: "http://localhost:7400",
      token: DEV_TOKEN,
      startedIn: "/Users/ada/invoicer",
      home: owned.home,
    });
    expect(m.spawned).toHaveLength(1);
    expect(readFileSync(m.pointer, "utf8")).toBe(pointer);
    expect(readdir(m.tmp)).toEqual([basename(owned.home)]);
  });

  it("waits for a hub that isn't ready yet", async () => {
    const m = machine();
    const home = join(m.tmp, "koopla-dev-AbC123");
    mkdirSync(home);
    m.alive.add(4242);
    writePointer(m, { pid: 4242, home, startedIn: "/Users/ada/invoicer" });
    m.after(2_000, () => m.runningHub(home, 7400));

    const joined = await openDevHub(m.host(), {
      startedIn: STARTED_IN,
      tmpdir: m.tmp,
    });
    expect(joined).toMatchObject({
      kind: "joined",
      url: "http://localhost:7400",
    });
    expect(m.clock).toBeGreaterThanOrEqual(2_000);
  });

  it("is E-DEV-HUB-START when the hub never answers within 15 s", async () => {
    const m = machine();
    const home = join(m.tmp, "koopla-dev-AbC123");
    mkdirSync(home);
    m.alive.add(4242);
    writePointer(m, { pid: 4242, home, startedIn: "/Users/ada/invoicer" });

    const error = await openDevHub(m.host(), {
      startedIn: STARTED_IN,
      tmpdir: m.tmp,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DevHubStartError);
    expect(error).toMatchObject({ failure: { kind: "timeout" } });
    expect(m.clock).toBe(15_000);
    expect(existsSync(m.pointer)).toBe(true);
  });
});

describe.runIf(posix)("a stale pointer", () => {
  it("waits for its hub to exit, deletes its folder and the pointer, then owns, killing nothing", async () => {
    const m = machine();
    const stale = join(m.tmp, "koopla-dev-St4le1");
    const hub = m.runningHub(stale, 7400);
    writePointer(m, { pid: 3999, home: stale, startedIn: "/Users/ada/old" });
    // --stop-with-stdin: its koopla dev died, so its stdin closed.
    m.after(1_000, () => {
      hub.closeStdin();
    });
    const host = m.host();

    const owned = own(
      await openDevHub(host, { startedIn: STARTED_IN, tmpdir: m.tmp }),
    );
    expect(m.clock).toBeGreaterThanOrEqual(1_000);
    expect(existsSync(stale)).toBe(false);
    expect(hub.killed).toBe(false);
    expect(host.kills).toEqual([]);
    expect(owned.url).toBe("http://localhost:7400");
    expect(await readPointer(m.pointer)).toMatchObject({
      pointer: { pid: 4100, home: owned.home, startedIn: STARTED_IN },
    });
  });

  it("deletes a pointer that isn't JSON, then owns", async () => {
    const m = machine();
    mkdirSync(m.kooplaHome, { recursive: true });
    writeFileSync(m.pointer, "{");
    const owned = await openDevHub(m.host(), {
      startedIn: STARTED_IN,
      tmpdir: m.tmp,
    });
    expect(owned.kind).toBe("own");
  });

  it("never deletes a folder that isn't a session folder", async () => {
    const m = machine();
    const precious = join(m.root, "precious");
    mkdirSync(precious);
    writePointer(m, { pid: 3999, home: precious, startedIn: "/Users/ada/old" });
    await openDevHub(m.host(), { startedIn: STARTED_IN, tmpdir: m.tmp });
    expect(existsSync(precious)).toBe(true);
  });
});

describe.runIf(posix)("two koopla dev starting at once", () => {
  it("agree: exactly one owns, the other joins it", async () => {
    const m = machine();
    const results = await Promise.all([
      openDevHub(m.host({ pid: 4242 }), {
        startedIn: "/Users/ada/shop",
        tmpdir: m.tmp,
      }),
      openDevHub(m.host({ pid: 4343 }), {
        startedIn: "/Users/ada/invoicer",
        tmpdir: m.tmp,
      }),
    ]);
    const kinds = results.map((r) => r.kind).sort();
    expect(kinds).toEqual(["joined", "own"]);
    expect(m.spawned).toHaveLength(1);
    const owner = results.find((r) => r.kind === "own");
    const joiner = results.find((r) => r.kind === "joined");
    expect(joiner?.url).toBe(owner?.url);
    expect(joiner?.home).toBe(owner?.home);
    expect(readdir(m.tmp)).toEqual([basename(owner?.home ?? "")]);
  });
});

function writePointer(
  m: DevMachine,
  pointer: { pid: number; home: string; startedIn: string },
): void {
  mkdirSync(m.kooplaHome, { recursive: true });
  writeFileSync(m.pointer, JSON.stringify(pointer));
}

function readdir(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}
