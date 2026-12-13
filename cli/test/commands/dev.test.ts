// koopla dev as a command (ADR-0036 §3, §4, spec cli-dev §2, §11): the
// start lines, every way out and what it leaves behind, on a scripted
// machine (DevMachine) and the dev hub's scripted API. The full screen's
// frames are the session test's; these snapshots are stdout and stderr.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dev } from "../../src/commands/dev/index.js";
import { writeDevBlock } from "../../src/env-file.js";
import type { ExecResult } from "../../src/router/index.js";
import { cleanApps, read, tempDir, write } from "../support/apps.js";
import { DevApi, type DevApiOptions } from "../support/dev-api.js";
import { DEV_TOKEN, DevMachine, type HubScript } from "../support/dev-hub.js";
import type { FakeHost } from "../support/host.js";
import { SECRET } from "../support/hub.js";
import {
  capture,
  commandModes,
  snapshot,
  type Invocation,
  type ModeName,
  VERSION,
} from "../support/modes.js";

/** 2026-12-12T14:28:00Z: the clock every run starts at. */
const T0 = Date.UTC(2026, 11, 12, 14, 28, 0, 0);
const PID = 4100;
/** Another koopla dev on this machine. */
const OTHER = 4242;

const MANIFEST = {
  koopla: "0.1",
  app: "shop",
  version: "2.4.1",
  transport: { kind: "http", url: "http://localhost:3000/api/koopla" },
  actions: {
    get_order: { input: { type: "object" }, output: { type: "object" } },
    refund_order: { input: { type: "object" }, output: { type: "object" } },
    create_discount: { input: { type: "object" }, output: { type: "object" } },
  },
  events: {
    "order.paid": { payload: { type: "object" } },
    "refund.created": { payload: { type: "object" } },
  },
};

const RULE = [
  "rule: invoice-on-order",
  "on: shop.order.paid",
  "call: invoicer.create_invoice",
  "map:",
  "  order: $.id",
  "",
].join("\n");

const ENV_BEFORE = "PORT=3000\nKOOPLA_TOKEN=kpl_live_old\n";

interface Scenario {
  /** koopla.json, or null for none. */
  readonly manifest?: object | null;
  /** rules/ files by name; null: no rules folder. */
  readonly rules?: Readonly<Record<string, string>> | null;
  /** .env.local before the run; null: none. */
  readonly env?: string | ((m: DevMachine) => string) | null;
  readonly hub?: HubScript;
  readonly api?: DevApiOptions;
  /** Another koopla dev owns the hub, started in ~/invoicer. */
  readonly joined?: boolean;
  /** Keys typed, each at a time after the start. */
  readonly keys?: readonly (readonly [ms: number, bytes: string])[];
  /** What else happens on the machine, at a time after the start. */
  readonly events?: readonly (readonly [
    ms: number,
    run: (world: World) => void,
  ])[];
  readonly columns?: number;
  readonly rows?: number;
  readonly argv?: readonly string[];
  readonly modes?: readonly ModeName[];
}

/** One mode's machine, hub API and app folder. */
interface World {
  readonly machine: DevMachine;
  readonly api: DevApi;
  readonly app: string;
  /** The joined hub's owner, when there is one. */
  readonly owner: ReturnType<DevMachine["runningHub"]> | null;
}

const machines: DevMachine[] = [];
afterAll(() => {
  for (const m of machines) m.remove();
  cleanApps();
});

function world(s: Scenario): World {
  const machine = new DevMachine(s.hub === undefined ? {} : { hub: s.hub });
  machines.push(machine);
  machine.clock = T0;
  machine.alive.add(PID);
  const app = tempDir();
  if (s.manifest !== null)
    write(
      app,
      "koopla.json",
      `${JSON.stringify(s.manifest ?? MANIFEST, null, 2)}\n`,
    );
  const rules = s.rules === undefined ? { "invoice.yaml": RULE } : s.rules;
  if (rules !== null) {
    mkdirSync(join(app, "rules"), { recursive: true });
    for (const [file, text] of Object.entries(rules))
      write(app, join("rules", file), text);
  }
  const env = s.env === undefined ? ENV_BEFORE : s.env;
  if (env !== null)
    write(app, ".env.local", typeof env === "string" ? env : env(machine));
  let owner: World["owner"] = null;
  if (s.joined === true) {
    const home = join(machine.tmp, "koopla-dev-AbC123");
    mkdirSync(home, { recursive: true });
    mkdirSync(machine.kooplaHome, { recursive: true });
    machine.alive.add(OTHER);
    writeFileSync(
      machine.pointer,
      JSON.stringify({
        pid: OTHER,
        home,
        startedIn: join(machine.homedir, "invoicer"),
      }),
    );
    owner = machine.runningHub(home, 7400);
  }
  return { machine, api: new DevApi(machine, s.api), app, owner };
}

/** git's answers: .env.local untracked and ignored. */
function exec(command: string, args: readonly string[]): ExecResult {
  if (command.endsWith("koopla-hub") && args[0] === "--version")
    return { exitCode: 0, output: `koopla-hub ${VERSION}\n` };
  if (command !== "git") return { exitCode: 127, output: "" };
  return { exitCode: args[0] === "ls-files" ? 1 : 0, output: "" };
}

/**
 * The invocation, and the world its last mode ran in. before() makes each
 * mode's world, then the host is made from it: env and homedir are read
 * then, so they name that world's folders.
 */
function invocation(s: Scenario): {
  readonly invocation: Invocation;
  readonly last: () => World;
} {
  let current: World | undefined;
  const now = (): World => {
    if (current === undefined) throw new Error("no world yet");
    return current;
  };
  return {
    last: now,
    invocation: {
      commands: [dev],
      before: () => {
        current = world(s);
      },
      cwd: () => now().app,
      fetch: () => now().api.fetch,
      spawn: () => now().machine.spawn,
      kill: () => now().machine.kill,
      now: () => now().machine.clock,
      sleep: (ms) => now().machine.sleep(ms),
      platform: "linux",
      get homedir() {
        return now().machine.homedir;
      },
      pid: PID,
      exec,
      get env() {
        const { machine } = now();
        return {
          npm_command: "exec",
          TZ: "UTC",
          KOOPLA_HOME: machine.kooplaHome,
          KOOPLA_HUB_BIN: machine.bin,
        };
      },
      jsonLines: true,
      ...(s.columns === undefined ? {} : { columns: s.columns }),
      ...(s.rows === undefined ? {} : { rows: s.rows }),
      during: (host: FakeHost) => {
        const w = now();
        for (const [ms, bytes] of s.keys ?? [])
          w.machine.after(ms, () => {
            host.terminal.type(bytes);
          });
        for (const [ms, run] of s.events ?? [])
          w.machine.after(ms, () => {
            run(w);
          });
      },
    },
  };
}

const QUIT: Scenario["keys"] = [[5_000, "qq"]];
const BIG = { columns: 160, rows: 44 } as const;

async function state(name: string, s: Scenario): Promise<World> {
  const { invocation: base, last } = invocation(s);
  await snapshot(
    `commands/dev.${name}`,
    ["dev", ...(s.argv ?? [])],
    base,
    s.modes ?? commandModes,
  );
  return last();
}

/** What every way out leaves: .env.local as it was, no session, no pointer. */
function leftAsItWas(w: World, env: string | null = ENV_BEFORE): void {
  if (env === null) expect(existsSync(join(w.app, ".env.local"))).toBe(false);
  else expect(read(w.app, ".env.local")).toBe(env);
  if (w.owner !== null) return;
  expect(existsSync(w.machine.pointer), "the pointer is gone").toBe(false);
  for (const { args } of w.machine.spawned) {
    const home = args[args.indexOf("--home") + 1] ?? "";
    expect(existsSync(home), "the session folder is gone").toBe(false);
  }
}

describe("koopla dev", () => {
  it("owner: starts, pairs, loads, then q q stops the hub", async () => {
    const w = await state("owner-quit", {
      ...BIG,
      keys: QUIT,
      api: { stats: { events: 1204, failed: 41 } },
    });
    leftAsItWas(w);
    const spawned = w.machine.spawned[0];
    expect(spawned?.child.exitCode).not.toBeUndefined();
  });

  it("the full screen enters, paints and leaves", async () => {
    const { invocation: base } = invocation({ ...BIG, keys: QUIT });
    const { exit, host } = await capture(["dev"], "pretty", base);
    expect(exit).toBe(0);
    expect(host.terminal.events).toEqual(["enter", "leave"]);
    expect(host.terminal.frames.length).toBeGreaterThan(0);
    expect(host.text("stdout")).not.toContain(DEV_TOKEN);
    expect(host.text("stdout")).not.toContain(SECRET);
  });

  it("joined: joins another koopla dev's hub, and q q leaves it running", async () => {
    const w = await state("joined", { ...BIG, joined: true, keys: QUIT });
    leftAsItWas(w);
    expect(w.owner?.exitCode).toBeUndefined();
    expect(existsSync(w.machine.pointer)).toBe(true);
  });

  it("no koopla.json: starts with nothing paired (W-DEV-NO-MANIFEST)", async () => {
    const w = await state("no-manifest", {
      ...BIG,
      manifest: null,
      keys: QUIT,
    });
    leftAsItWas(w);
  });

  it("no rule files: W-DEV-NO-RULES", async () => {
    await state("no-rules", { ...BIG, rules: null, keys: QUIT });
  });

  it("a rule file that doesn't load: starts with no rules running", async () => {
    await state("rules-not-loaded", {
      ...BIG,
      rules: { "invoice.yaml": RULE, "broken.yaml": "rule: [broken\n" },
      keys: QUIT,
    });
  });

  it("E-DEV-HUB-START: the hub exits before it is ready", async () => {
    const w = await state("hub-start", {
      ...BIG,
      hub: {
        kind: "fails",
        exitCode: 1,
        log: 'level=ERROR msg="couldn\'t open the database" error="disk full"\n',
      },
    });
    leftAsItWas(w);
  });

  it("E-DEV-HUB-STOPPED: the owner quits under a joined session", async () => {
    const w = await state("hub-stopped", {
      ...BIG,
      joined: true,
      events: [
        [
          3_000,
          (world) => {
            world.owner?.exit(0);
            world.api.drop();
          },
        ],
      ],
    });
    leftAsItWas(w);
  });

  it("E-DEV-ALREADY-RUNNING: a live koopla dev's block in .env.local", async () => {
    let block = "";
    const w = await state("already-running", {
      ...BIG,
      env: (m) => {
        m.alive.add(OTHER);
        block = writeDevBlock(
          ENV_BEFORE,
          { token: SECRET, hub: "http://localhost:7400" },
          OTHER,
        ).text;
        return block;
      },
    });
    expect(read(w.app, ".env.local")).toBe(block);
    expect(w.machine.spawned).toEqual([]);
  });

  it("too small: prints a log after the narrow-terminal line", async () => {
    await state("too-small", {
      columns: 96,
      rows: 40,
      keys: QUIT,
      modes: ["pretty", "no-color"],
    });
  });

  it("Ctrl-C: prints the stop line and exits 130", async () => {
    const w = await state("ctrl-c", {
      ...BIG,
      keys: [[5_000, "\u0003"]],
      api: { stats: { events: 3, failed: 0 } },
    });
    leftAsItWas(w);
  });

  it("puts .env.local back as it was, and removes one it made", async () => {
    const w = await state("no-env-file", {
      ...BIG,
      env: null,
      keys: QUIT,
      modes: ["no-color"],
    });
    leftAsItWas(w, null);
  });
});
