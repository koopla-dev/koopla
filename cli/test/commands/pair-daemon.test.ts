// koopla pair and the operator's commands on the local daemon (ADR-0032 §7):
// pair makes its own code with the daemon's operator token, the hint names
// the local hub, and audit verify, rules and replay take the token from the
// daemon's file. The Designer reviews the pretty snapshots.
import type { PairingCode } from "@koopla/spec/types";
import { rmSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { verify } from "../../src/commands/audit/verify.js";
import { pair } from "../../src/commands/pair/index.js";
import type { ExecResult } from "../../src/router/index.js";
import { cleanApps, tempDir, write } from "../support/apps.js";
import {
  paired,
  problem,
  scriptedHub,
  type Request,
  type Route,
} from "../support/hub.js";
import { DAEMON_TOKEN, FakeMachine, HOMEDIR } from "../support/machine.js";
import { capture, snapshot, type Invocation } from "../support/modes.js";

const LOCAL = "http://localhost:7400";
const CODE = "KPL-7Q4-M2X";
const MADE = "KPL-D4E-M7N";

const MANIFEST = {
  koopla: "0.1",
  app: "notes",
  version: "0.3.0",
  transport: { kind: "websocket" },
  actions: {
    record: { input: { type: "object" }, output: { type: "object" } },
  },
  events: {},
};

function app(): string {
  const dir = tempDir();
  write(dir, "koopla.json", `${JSON.stringify(MANIFEST, null, 2)}\n`);
  return dir;
}

/** git: .env.local untracked and ignored. */
function git(command: string, args: readonly string[]): ExecResult {
  if (command !== "git") return { exitCode: 127, output: "" };
  return { exitCode: args[0] === "ls-files" ? 1 : 0, output: "" };
}

/** POST /api/v1/pairing-codes: a code for the daemon's token, else 401. */
function codes(refuse = false): Route {
  return (request: Request) => {
    if (refuse || request.token !== DAEMON_TOKEN)
      return {
        status: 401,
        body: problem(401, "unauthenticated", "Send a token."),
      };
    const body: PairingCode = {
      id: "pc_7c2e9a4b1d6f3e80",
      code: MADE,
      scopes: ["actions:serve", "contracts:publish", "events:publish"],
      createdAt: "2026-12-12T09:20:00.000Z",
      expiresAt: "2026-12-12T09:30:00.000Z",
      status: "active",
    };
    return { status: 201, body };
  };
}

/** The daemon running, with routes for pairing. */
function onDaemon(
  options: { readonly refuse?: boolean; readonly staleToken?: boolean } = {},
): { readonly machine: FakeMachine; readonly invocation: Invocation } {
  const machine = new FakeMachine({
    running: { version: "0.1.0", entry: true },
    ...(options.staleToken === true ? { staleToken: true } : {}),
  });
  const invocation = machine.invocation(
    {
      commands: [pair, verify],
      env: { npm_command: "exec" },
      cwd: app,
      exec: git,
    },
    {
      [`${LOCAL}/api/v1/pairing-codes`]: codes(options.refuse),
      [`${LOCAL}/api/v1/pairings`]: paired({ name: "ada-laptop" }),
    },
  );
  return { machine, invocation };
}

afterAll(() => {
  cleanApps();
  rmSync(HOMEDIR, { recursive: true, force: true });
});

describe("koopla pair on the local daemon", () => {
  it("daemon: finds the local hub and makes the code itself", async () => {
    const { invocation } = onDaemon();
    await snapshot(
      "commands/pair.daemon",
      ["pair"],
      { ...invocation, answers: ["\r"] },
      ["pretty", "no-color"],
    );
    await snapshot("commands/pair.daemon", ["pair", "--yes"], invocation, [
      "json",
    ]);
  });

  it("daemon-refused: a token the daemon refuses falls back to asking", async () => {
    const { invocation } = onDaemon({ refuse: true });
    await snapshot(
      "commands/pair.daemon-refused",
      ["pair"],
      { ...invocation, answers: ["\r", `${CODE}\r`] },
      ["pretty", "no-color"],
    );
    await snapshot(
      "commands/pair.daemon-refused",
      ["pair", "--yes", "--code", CODE],
      invocation,
      ["json"],
    );
  });

  it("makes one code with the daemon's token, and pairs with it", async () => {
    const { invocation } = onDaemon();
    const hub = scriptedHub({
      [`${LOCAL}/api/v1/hub`]: {
        status: 401,
        body: problem(401, "unauthenticated", "Send a token."),
      },
      [`${LOCAL}/api/v1/pairing-codes`]: codes(),
      [`${LOCAL}/api/v1/pairings`]: paired(),
    });
    const { exit } = await capture(["pair", "--yes"], "json", {
      ...invocation,
      fetch: () => hub.fetch,
    });
    expect(exit).toBe(0);
    expect(
      hub.requests.map((r) => [r.method, r.url.replace(LOCAL, ""), r.token]),
    ).toEqual([
      ["GET", "/api/v1/hub", undefined],
      ["POST", "/api/v1/pairing-codes", DAEMON_TOKEN],
      ["POST", "/api/v1/pairings", undefined],
    ]);
    expect(hub.requests[2]?.body).toMatchObject({ code: MADE });
  });

  it("--code wins over the daemon", async () => {
    const { invocation } = onDaemon();
    const hub = scriptedHub({
      [`${LOCAL}/api/v1/hub`]: {
        status: 401,
        body: problem(401, "unauthenticated", "Send a token."),
      },
      [`${LOCAL}/api/v1/pairings`]: paired(),
    });
    const { exit } = await capture(["pair", "--yes", "--code", CODE], "json", {
      ...invocation,
      fetch: () => hub.fetch,
    });
    expect(exit).toBe(0);
    expect(hub.requests.map((r) => r.url.replace(LOCAL, ""))).toEqual([
      "/api/v1/hub",
      "/api/v1/pairings",
    ]);
    expect(hub.requests[1]?.body).toMatchObject({ code: CODE });
  });

  it("never sends the daemon's token to another hub", async () => {
    const { invocation } = onDaemon();
    const other = "http://localhost:7401";
    const hub = scriptedHub({
      [`${other}/api/v1/hub`]: {
        status: 401,
        body: problem(401, "unauthenticated", "Send a token."),
      },
      [`${other}/api/v1/pairings`]: paired(),
    });
    const { exit } = await capture(
      ["pair", "--yes", "--hub", other, "--code", CODE],
      "json",
      { ...invocation, fetch: () => hub.fetch },
    );
    expect(exit).toBe(0);
    expect(hub.requests.every((r) => r.token === undefined)).toBe(true);
  });
});

describe("the operator's commands on the local daemon", () => {
  it("audit verify sends the daemon's token", async () => {
    const { invocation } = onDaemon();
    const hub = scriptedHub({
      [`${LOCAL}/api/v1/hub`]: {
        status: 200,
        body: {
          name: "ada-laptop",
          version: "0.1.0",
          health: { status: "ok", checks: [] },
          you: { kind: "operator", role: "owner", member: null },
        },
      },
      [`${LOCAL}/api/v1/audit/verify`]: {
        status: 200,
        body: { intact: true, entries: 0, head: null, breaks: [], more: 0 },
      },
    });
    const { exit } = await capture(["audit", "verify"], "json", {
      ...invocation,
      fetch: () => hub.fetch,
    });
    expect(exit).toBe(0);
    expect(hub.requests.map((r) => r.token)).toEqual([
      DAEMON_TOKEN,
      DAEMON_TOKEN,
    ]);
  });

  it("token-daemon-refused: a stale file says to renew it", async () => {
    const { invocation } = onDaemon({ staleToken: true });
    await snapshot(
      "commands/audit-verify.token-daemon-refused",
      ["audit", "verify"],
      invocation,
      ["pretty", "no-color", "json"],
    );
  });
});
