// koopla daemon status: whether the local hub runs, and whether it starts
// at login (ADR-0032 §6). It changes nothing, and exits 0 either way.
import { stat } from "node:fs/promises";
import {
  defineCommand,
  done,
  type Context,
  type Outcome,
} from "../../router/index.js";
import {
  binaryMissing,
  fields,
  loginField,
  NOT_RUNNING,
  notRunningDetail,
  processDetails,
  RUNNING,
  runningSteps,
  START_STEP,
} from "./copy.js";
import { DAEMON_URL, look, machineOf } from "./machine.js";
import { daemonResult, type DaemonResult } from "./result.js";

export const status = defineCommand({
  path: ["daemon", "status"],
  group: "hub",
  summary: "Show whether the local hub runs, and where its files are",
  flags: {},
  run: (ctx) => showStatus(ctx),
});

async function showStatus(
  ctx: Context<Record<string, never>>,
): Promise<Outcome<DaemonResult>> {
  const { ui } = ctx;
  const machine = await machineOf(ctx);
  const now = await look(ctx, machine);
  const running = now.running ? now.state : undefined;
  const installed = now.installed?.loaded === true;
  const binary = now.installed?.binary;

  const binaryGone = binary !== undefined && !(await exists(binary));
  if (running !== undefined) ui.line("live", RUNNING, processDetails(running));
  else
    ui.line("offline", NOT_RUNNING, [notRunningDetail(installed, binaryGone)]);
  if (binaryGone) ui.warn(binaryMissing(binary));
  ui.blank();
  ui.fields(
    fields({
      url: running === undefined ? null : DAEMON_URL,
      login: loginField(machine.autostart?.kind ?? null, installed),
      home: machine.home.dir,
      log: machine.home.log,
      token: machine.home.operatorToken,
    }),
  );
  ui.next(running === undefined ? [START_STEP] : runningSteps(DAEMON_URL));
  return done(
    daemonResult(machine, { change: null, running, installed, binary }),
  );
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}
