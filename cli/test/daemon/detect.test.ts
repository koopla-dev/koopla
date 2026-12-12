// "Is this hub the local daemon?" (ADR-0032 §7): hub.json must read as a
// LocalHub and its pid be alive, and only an http loopback address on its
// port reaches it.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalHub } from "@koopla/spec/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  localDaemon,
  readOperatorToken,
  serves,
  type DaemonHost,
} from "../../src/daemon/index.js";

const STATE: LocalHub = {
  pid: 4242,
  url: "http://127.0.0.1:7400",
  version: "0.2.0",
  startedAt: "2026-12-12T09:14:03.120Z",
};
const TOKEN = `kpl_op_${"5e".repeat(32)}`;

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "koopla-detect-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function write(state: unknown, token?: string): void {
  writeFileSync(
    join(home, "hub.json"),
    typeof state === "string" ? state : JSON.stringify(state),
  );
  if (token !== undefined) writeFileSync(join(home, "operator-token"), token);
}

function host(
  alive: readonly number[] = [4242],
  platform = "linux",
): DaemonHost {
  return {
    platform,
    env: { KOOPLA_HOME: home },
    homedir: "/home/ada",
    kill: (pid) => alive.includes(pid),
  };
}

describe("localDaemon", () => {
  it("is the hub of hub.json while its pid is alive, with its token", async () => {
    write(STATE, `${TOKEN}\n`);
    const daemon = await localDaemon(host());
    expect(daemon?.state).toEqual(STATE);
    expect(daemon?.token).toBe(TOKEN);
    expect(daemon?.home.dir).toBe(home);
  });

  it("has no token when the file is missing or empty", async () => {
    write(STATE);
    expect((await localDaemon(host()))?.token).toBeUndefined();
    writeFileSync(join(home, "operator-token"), " \n");
    expect((await localDaemon(host()))?.token).toBeUndefined();
  });

  it("is none after a crash: hub.json is left, its pid is gone", async () => {
    write(STATE, TOKEN);
    await expect(localDaemon(host([]))).resolves.toBeUndefined();
  });

  it.each<readonly [string, unknown]>([
    ["missing", undefined],
    ["not JSON", "{"],
    ["not a LocalHub", { ...STATE, url: "https://127.0.0.1:7400" }],
    ["with a field too many", { ...STATE, port: 7400 }],
  ])("is none with a hub.json %s", async (_, state) => {
    if (state !== undefined) write(state, TOKEN);
    await expect(localDaemon(host())).resolves.toBeUndefined();
  });

  it("is none on a platform the daemon doesn't run on", async () => {
    write(STATE, TOKEN);
    await expect(localDaemon(host([4242], "freebsd"))).resolves.toBeUndefined();
  });

  it("is none with a relative KOOPLA_HOME, which start refuses", async () => {
    write(STATE, TOKEN);
    await expect(
      localDaemon({ ...host(), env: { KOOPLA_HOME: "koopla" } }),
    ).resolves.toBeUndefined();
  });
});

describe("readOperatorToken", () => {
  it("trims the file", async () => {
    writeFileSync(join(home, "operator-token"), `  ${TOKEN}\r\n`);
    await expect(
      readOperatorToken({
        dir: home,
        db: "",
        state: "",
        log: "",
        operatorToken: join(home, "operator-token"),
      }),
    ).resolves.toBe(TOKEN);
  });
});

describe("serves", () => {
  it.each([
    ["http://localhost:7400", true],
    ["http://127.0.0.1:7400", true],
    ["http://[::1]:7400", true],
    ["https://localhost:7400", false],
    ["http://localhost:7401", false],
    ["http://localhost", false],
    ["http://192.168.1.20:7400", false],
    ["http://hub.example.com:7400", false],
    ["not a url", false],
  ])("%s: %s", (hub, ok) => {
    expect(serves(STATE, hub)).toBe(ok);
  });

  it("follows the port in hub.json", () => {
    const state = { ...STATE, url: "http://127.0.0.1:80" };
    expect(serves(state, "http://localhost")).toBe(true);
    expect(serves(state, "http://localhost:7400")).toBe(false);
  });
});
