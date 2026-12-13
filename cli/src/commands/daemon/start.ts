// koopla daemon start: the local hub running now, and at every login
// (ADR-0032 §6). It installs the login entry and starts the hub through
// the OS, or changes nothing when the hub already runs as planned.
import type { LocalHub } from "@koopla/spec/types";
import {
  EntryStepError,
  findBinary,
  hubArgs,
  lastLines,
  readOperatorToken,
  readOptional,
  versionsDiffer,
  type HubBinary,
} from "../../daemon/index.js";
import {
  DEFAULT_HUB,
  HubClient,
  TIMEOUTS,
  TokenRefusedError,
} from "../../hub/index.js";
import {
  defineCommand,
  done,
  type Context,
  type Outcome,
} from "../../router/index.js";
import {
  ALREADY_RUNNING,
  fields,
  loginField,
  noAutostart,
  processDetails,
  RESTARTED,
  runningSteps,
  STARTED,
  STARTING,
  wasVersion,
} from "./copy.js";
import { versionSkew } from "../shared/version-skew.js";
import { DaemonStartFailedError, PortInUseError } from "./errors.js";
import {
  aliveState,
  DAEMON_URL,
  look,
  machineOf,
  portOwner,
  waitFor,
  type Machine,
} from "./machine.js";
import { daemonResult, type Change, type DaemonResult } from "./result.js";

const flags = {
  bin: {
    type: "string",
    value: "<path>",
    help: "The koopla-hub binary to run (default: KOOPLA_HUB_BIN, the PATH, then ~/.local/bin)",
  },
} as const;

type Flags = typeof flags;

/** How long the hub has to answer after a start (ADR-0032 §6). */
export const START_TIMEOUT = 15_000;
/** How long an old hub has to stop before a restart without an entry. */
const STOP_TIMEOUT = 10_000;

export const start = defineCommand({
  path: ["daemon", "start"],
  group: "hub",
  summary: "Run the local hub, now and at every login",
  flags,
  run: (ctx) => startDaemon(ctx),
});

async function startDaemon(
  ctx: Context<Flags>,
): Promise<Outcome<DaemonResult>> {
  const { ui } = ctx;
  const machine = await machineOf(ctx);
  const binary = await findBinary(
    { ...ctx, platform: machine.platform },
    ctx.flags.bin,
  );
  if (versionsDiffer(binary.version, ctx.version))
    ui.warn(versionSkew(binary.version, ctx.version, binary.path));

  const before = await look(ctx, machine);
  if (!before.running) {
    const owner = await portOwner(ctx);
    if (owner !== "free") throw new PortInUseError(owner, machine.platform);
  }
  const { autostart } = machine;
  const entryAsPlanned =
    autostart === undefined ||
    (before.installed?.loaded === true &&
      before.installed.content === autostart.plan(binary.path));
  let change: Change = "unchanged";
  let state = before.state;
  // A token file the hub refuses is renewed by a start (ADR-0032 §2), so
  // E-OPERATOR-TOKEN-INVALID's try of daemon start holds.
  if (
    !before.running ||
    !entryAsPlanned ||
    before.state?.version !== binary.version ||
    !(await tokenAccepted(ctx, machine))
  ) {
    change = before.state === undefined ? "started" : "restarted";
    state = await ui.step(STARTING, () =>
      launch(ctx, machine, binary, before.state),
    );
  }

  if (state === undefined) throw new Error("the hub runs without hub.json");
  const line =
    change === "started"
      ? STARTED
      : change === "restarted"
        ? RESTARTED
        : ALREADY_RUNNING;
  const details = processDetails(state);
  ui.line(
    "done",
    line,
    change === "restarted" &&
      before.state !== undefined &&
      before.state.version !== state.version
      ? [...details, wasVersion(before.state.version)]
      : details,
  );
  if (autostart === undefined) ui.warn(noAutostart());
  ui.blank();
  ui.fields(
    fields({
      url: DAEMON_URL,
      login: loginField(autostart?.kind ?? null, autostart !== undefined),
      home: machine.home.dir,
      log: machine.home.log,
      token: machine.home.operatorToken,
    }),
  );
  ui.next(runningSteps(DAEMON_URL));
  return done(
    daemonResult(machine, {
      change,
      running: state,
      installed: autostart !== undefined,
      binary: autostart === undefined ? undefined : binary.path,
    }),
  );
}

/**
 * Starts the hub, through the login entry or, without one, as a detached
 * process, and waits until hub.json names a new live process and
 * localhost:7400 answers as a hub.
 */
async function launch(
  ctx: Context<Flags>,
  machine: Machine,
  binary: HubBinary,
  running: LocalHub | undefined,
): Promise<LocalHub> {
  const { home, platform } = machine;
  try {
    if (machine.autostart !== undefined)
      await machine.autostart.start(binary.path, running);
    else {
      if (running !== undefined) {
        ctx.kill(running.pid, "SIGTERM");
        await waitFor(ctx, STOP_TIMEOUT, () =>
          Promise.resolve(!ctx.kill(running.pid, 0)),
        );
      }
      await ctx.spawnDetached(binary.path, hubArgs(home));
    }
  } catch (error) {
    if (error instanceof EntryStepError)
      throw new DaemonStartFailedError(
        platform,
        home.log,
        lastLines(error.output),
        error.message,
      );
    throw error;
  }
  let state: LocalHub | undefined;
  const up = await waitFor(ctx, START_TIMEOUT, async () => {
    state = await aliveState(ctx, home);
    return (
      state !== undefined &&
      state.pid !== running?.pid &&
      (await portOwner(ctx)) === "hub"
    );
  });
  if (!up || state === undefined)
    throw new DaemonStartFailedError(
      platform,
      home.log,
      await logTail(home.log),
    );
  return state;
}

/** Whether the running hub accepts the token in operator-token. */
async function tokenAccepted(
  ctx: Context<Flags>,
  machine: Machine,
): Promise<boolean> {
  const token = await readOperatorToken(machine.home);
  if (token === undefined) return false;
  const client = new HubClient(DEFAULT_HUB, {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command: { name: "daemon start", argv: ["daemon", "start"] },
    token,
  });
  try {
    await client.hubInfo({ timeout: TIMEOUTS.read });
    return true;
  } catch (error) {
    if (error instanceof TokenRefusedError) return false;
    throw error;
  }
}

async function logTail(log: string): Promise<readonly string[]> {
  return lastLines((await readOptional(log)) ?? "");
}
