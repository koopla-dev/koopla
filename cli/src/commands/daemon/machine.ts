// What the three daemon commands look at (ADR-0032 §6): the platform, the
// home, the login entry, hub.json and whether localhost:7400 answers as a
// hub. Each command says what the daemon is doing now, so each can be run
// twice.
import type { LocalHub } from "@koopla/spec/types";
import {
  autostartOf,
  homeOf,
  isDaemonPlatform,
  PlatformUnsupportedError,
  readLocalHub,
  type Autostart,
  type DaemonPlatform,
  type Home,
  type Installed,
} from "../../daemon/index.js";
import { DEFAULT_HUB, HubClient, TIMEOUTS } from "../../hub/index.js";
import { HubUnreachableError } from "../../kit/index.js";
import type { Context, FlagSpecs } from "../../router/index.js";

/** The machine the daemon runs on. */
export interface Machine {
  readonly platform: DaemonPlatform;
  readonly home: Home;
  /** The login entry, or undefined without one (Linux with no systemd). */
  readonly autostart: Autostart | undefined;
}

/** What the daemon is doing now. */
export interface Look {
  /** The login entry the OS has. */
  readonly installed: Installed | undefined;
  /** hub.json, when its pid is alive. */
  readonly state: LocalHub | undefined;
  /** state, and localhost:7400 answers as a hub. */
  readonly running: boolean;
}

/** The daemon's address: the one every SDK and the CLI try first. */
export const DAEMON_URL = DEFAULT_HUB;

export async function machineOf<F extends FlagSpecs>(
  ctx: Context<F>,
): Promise<Machine> {
  if (!isDaemonPlatform(ctx.platform))
    throw new PlatformUnsupportedError(ctx.platform);
  const home = homeOf(ctx.platform, ctx.env, ctx.homedir);
  const autostart = await autostartOf(ctx.platform, ctx, home);
  return { platform: ctx.platform, home, autostart };
}

export async function look<F extends FlagSpecs>(
  ctx: Context<F>,
  machine: Machine,
): Promise<Look> {
  const installed = await machine.autostart?.read();
  const state = await aliveState(ctx, machine.home);
  const running = state !== undefined && (await portOwner(ctx)) === "hub";
  return { installed, state, running };
}

/** hub.json, when it names a live process. */
export async function aliveState<F extends FlagSpecs>(
  ctx: Context<F>,
  home: Home,
): Promise<LocalHub | undefined> {
  const state = await readLocalHub(home);
  return state !== undefined && ctx.kill(state.pid, 0) ? state : undefined;
}

/** Who serves localhost:7400: nothing, a Koopla hub, or another program. */
export type PortOwner = "free" | "hub" | "other";

/** Probes localhost:7400 as ADR-0016 §2 does. */
export async function portOwner<F extends FlagSpecs>(
  ctx: Context<F>,
): Promise<PortOwner> {
  const client = new HubClient(DAEMON_URL, {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command: { name: "daemon", argv: ["daemon"] },
  });
  try {
    await client.probe({ timeout: TIMEOUTS.localProbe });
    return "hub";
  } catch (error) {
    if (
      error instanceof HubUnreachableError &&
      error.details["reason"] === "refused"
    )
      return "free";
    if (ctx.signal.aborted) throw error;
    return "other";
  }
}

/** How often a wait looks again, in milliseconds. */
export const POLL = 250;

/**
 * Looks until done says yes, every POLL ms, at most within ms. Counts its
 * tries rather than reading the clock, so a test's sleep can return at
 * once.
 */
export async function waitFor<F extends FlagSpecs>(
  ctx: Context<F>,
  ms: number,
  done: () => Promise<boolean>,
): Promise<boolean> {
  for (let tries = Math.ceil(ms / POLL); ; tries--) {
    if (await done()) return true;
    if (tries <= 0 || ctx.signal.aborted) return false;
    await ctx.sleep(POLL);
  }
}
