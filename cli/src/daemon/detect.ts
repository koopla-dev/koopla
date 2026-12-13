// "Is this hub the local daemon?" (ADR-0032 §7). The daemon serves the
// address every SDK and the CLI already try first, so finding it needs no
// new mechanism; what this answers is whether to hand that hub the daemon's
// operator token.
import type { LocalHub } from "@koopla/spec/types";
import { isLoopback } from "../hub/index.js";
import type { Kill } from "../router/index.js";
import { homeOf, isDaemonPlatform, type Home } from "./home.js";
import { readLocalHub, readOperatorToken } from "./state.js";

/** The local daemon, running now. */
export interface LocalDaemon {
  readonly home: Home;
  readonly state: LocalHub;
  /** Its operator token, or undefined when the file can't be read. */
  readonly token: string | undefined;
  /** Whether a normalised hub address reaches this daemon. */
  serves(hub: string): boolean;
}

export interface DaemonHost {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homedir: string;
  readonly kill: Kill;
}

/**
 * The local daemon when one runs: hub.json reads as a LocalHub and its pid
 * is alive. A stale hub.json after a crash fails the second test, so the
 * token never goes to whatever else then listens on the port. Undefined
 * on another platform or with a KOOPLA_HOME the daemon commands refuse.
 */
export async function localDaemon(
  host: DaemonHost,
): Promise<LocalDaemon | undefined> {
  if (!isDaemonPlatform(host.platform)) return undefined;
  let home: Home;
  try {
    home = homeOf(host.platform, host.env, host.homedir);
  } catch {
    return undefined;
  }
  const state = await readLocalHub(home);
  if (state === undefined || !host.kill(state.pid, 0)) return undefined;
  const token = await readOperatorToken(home);
  return { home, state, token, serves: (hub) => serves(state, hub) };
}

/**
 * A hub address reaches the daemon whose hub.json is state when it is
 * http:, on loopback, at the port of state's url.
 */
export function serves(state: LocalHub, hub: string): boolean {
  const url = URL.parse(hub);
  const own = URL.parse(state.url);
  if (url === null || own === null || url.protocol !== "http:") return false;
  return isLoopback(hub) && portOf(url) === portOf(own);
}

const portOf = (url: URL): string => url.port || "80";
