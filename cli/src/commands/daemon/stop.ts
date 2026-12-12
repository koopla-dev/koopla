// koopla daemon stop: the local hub not running, and not at the next login
// (ADR-0032 §6). It stops the hub and removes the login entry. Not running
// and not installed is success, with nothing changed.
import {
  defineCommand,
  done,
  type Context,
  type Outcome,
} from "../../router/index.js";
import {
  NOT_AT_LOGIN,
  NOT_AT_LOGIN_NOW,
  NOT_RUNNING,
  NOTHING_TO_STOP,
  STOPPED,
  STOPPED_NOTE,
  STOPPING,
  WASNT_RUNNING,
} from "./copy.js";
import { DaemonStopFailedError } from "./errors.js";
import { look, machineOf, waitFor } from "./machine.js";
import { daemonResult, type DaemonResult } from "./result.js";

/** How long the hub has to exit after the stop (ADR-0032 §6). */
export const STOP_TIMEOUT = 10_000;

export const stop = defineCommand({
  path: ["daemon", "stop"],
  group: "hub",
  summary: "Stop the local hub, and don't start it at login",
  flags: {},
  run: (ctx) => stopDaemon(ctx),
});

async function stopDaemon(
  ctx: Context<Record<string, never>>,
): Promise<Outcome<DaemonResult>> {
  const { ui } = ctx;
  const machine = await machineOf(ctx);
  const before = await look(ctx, machine);
  const result = (change: "stopped" | "unchanged") =>
    daemonResult(machine, {
      change,
      running: undefined,
      installed: false,
      binary: undefined,
    });

  if (before.installed === undefined && before.state === undefined) {
    ui.line("done", NOT_RUNNING, [NOTHING_TO_STOP]);
    return done(result("unchanged"));
  }

  const { state } = before;
  await ui.step(STOPPING, async () => {
    const stopped = (await machine.autostart?.stop(state)) ?? "stopped";
    if (state === undefined || stopped === "not-the-hub") return;
    // Without a login entry nothing else stops it; with one, a hub that
    // outlives its service's stop gets the same signal.
    if (machine.platform !== "win32" && ctx.kill(state.pid, 0))
      ctx.kill(state.pid, "SIGTERM");
    const gone = await waitFor(ctx, STOP_TIMEOUT, () =>
      Promise.resolve(!ctx.kill(state.pid, 0)),
    );
    if (!gone) throw new DaemonStopFailedError(machine.platform, state.pid);
  });
  if (before.running) ui.line("done", STOPPED, [NOT_AT_LOGIN]);
  else ui.line("done", NOT_AT_LOGIN_NOW, [WASNT_RUNNING]);
  ui.blank();
  ui.note(STOPPED_NOTE);
  return done(result("stopped"));
}
