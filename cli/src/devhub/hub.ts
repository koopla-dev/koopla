// The dev hub (ADR-0033 §2, §3): koopla dev owns one, a child process with
// a throwaway home, or joins the one another koopla dev owns. The pointer
// file decides which; a stale one is cleared and the create tried once
// more. No Ui: it returns what it found and raises typed errors, which
// commands/dev words. It reaches processes only through the host.
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { LocalHub } from "@koopla/spec/types";
import {
  findBinary,
  homeIn,
  homeOf,
  isDaemonPlatform,
  PlatformUnsupportedError,
  readLocalHub,
  readOperatorToken,
  type DaemonPlatform,
  type Home,
  type HubBinary,
} from "../daemon/index.js";
import { HubClient, TIMEOUTS } from "../hub/index.js";
import { CancelledError, HubUnreachableError } from "../kit/index.js";
import type {
  Child,
  Exec,
  Fetch,
  Kill,
  Sleep,
  Spawn,
} from "../router/index.js";
import { DevHubStartError } from "./errors.js";
import { readLoggedError } from "./log.js";
import {
  createPointer,
  deletePointer,
  pointerPath,
  readPointer,
  type DevHubPointer,
  type PointerRead,
} from "./pointer.js";

/** What devhub/ needs from the run: a slice of the command's context. */
export interface DevHubHost {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homedir: string;
  readonly cwd: string;
  readonly exec: Exec;
  readonly fetch: Fetch;
  readonly signal: AbortSignal;
  readonly now: () => number;
  readonly sleep: Sleep;
  readonly kill: Kill;
  readonly spawn: Spawn;
  /** This koopla dev's pid, which the pointer names. */
  readonly pid: number;
}

export interface OpenOptions {
  /** The folder koopla dev runs in, which a joining one shows. */
  readonly startedIn: string;
  /** Where session folders are made: the OS temp folder by default. */
  readonly tmpdir?: string;
}

/** A dev hub this koopla dev started, and stops. */
export interface OwnedDevHub {
  readonly kind: "own";
  /** As apps reach it: http://localhost:<port>. */
  readonly url: string;
  /** The operator token every request of the session uses. Never printed. */
  readonly token: string;
  /** The session folder, the hub's --home, deleted when it stops. */
  readonly home: string;
  /** hub.log in it: a hub that fails later says why there. */
  readonly log: string;
  /** 7400 answered, so the hub took another port: "7400 is in use". */
  readonly portTaken: boolean;
  /** The binary run, for W-VERSION-SKEW. */
  readonly binary: HubBinary;
  readonly child: Child;
  /** The pointer file this run created. */
  readonly pointer: string;
}

/** The dev hub another koopla dev owns. When it quits, the hub stops. */
export interface JoinedDevHub {
  readonly kind: "joined";
  readonly url: string;
  readonly token: string;
  /** The owner's folder. */
  readonly startedIn: string;
  readonly home: string;
}

export type DevHub = OwnedDevHub | JoinedDevHub;

export interface StopOutcome {
  /** It was still running 15 s after its stdin closed, so it was killed. */
  readonly killed: boolean;
}

/** The port the dev hub tries first: the SDK's default. */
export const DEV_PORT = 7400;

/** --name: what the dashboard and GET /api/v1/hub call it. */
export const DEV_HUB_NAME = "koopla dev";

/** Every session folder's name starts with it, then mkdtemp's six. */
export const SESSION_PREFIX = "koopla-dev-";

/** How long a start, a join, a stale hub's exit and a stop may take. */
export const WAIT = 15_000;

/** How often a wait looks again, in milliseconds. */
export const POLL = 100;

/**
 * Owns the dev hub, or joins it (ADR-0033 §3). Fails with
 * DevHubStartError, CancelledError, or daemon/'s errors for the platform,
 * KOOPLA_HOME and the binary.
 */
export async function openDevHub(
  host: DevHubHost,
  options: OpenOptions,
): Promise<DevHub> {
  if (!isDaemonPlatform(host.platform))
    throw new PlatformUnsupportedError(host.platform);
  const platform = host.platform;
  const file = pointerPath(
    platform,
    homeOf(platform, host.env, host.homedir).dir,
  );
  const temp = options.tmpdir ?? tmpdir();
  for (let attempt = 1; ; attempt++) {
    const session = await mkdtemp(join(temp, SESSION_PREFIX));
    let created = false;
    try {
      await chmod(session, 0o700);
      created = await createPointer(file, {
        pid: host.pid,
        home: session,
        startedIn: options.startedIn,
      });
    } finally {
      if (!created) await removeSession(session);
    }
    if (created) return own(host, platform, file, session);

    const read = await settledPointer(host, file);
    if (read.kind === "found" && host.kill(read.pointer.pid, 0))
      return joinHub(host, platform, read.pointer);
    if (attempt >= 2) throw new DevHubStartError({ kind: "pointer", file });
    await clearStale(host, platform, file, read);
  }
}

/**
 * Stops a dev hub this run owns: closes its stdin, waits up to 15 s, even
 * after Ctrl-C, then kills it. Then deletes the session folder and the
 * pointer, if it is still this run's.
 */
export async function stopDevHub(
  host: DevHubHost,
  hub: OwnedDevHub,
): Promise<StopOutcome> {
  const killed = await stopChild(host, hub.child);
  await removeSession(hub.home);
  await deletePointer(hub.pointer, { pid: host.pid });
  return { killed };
}

async function own(
  host: DevHubHost,
  platform: DaemonPlatform,
  pointer: string,
  session: string,
): Promise<OwnedDevHub> {
  const home = homeIn(platform, session);
  let child: Child | undefined;
  let exited: { readonly code: number | null } | undefined;
  try {
    const binary = await findBinary({ ...host, platform }, undefined);
    const portTaken = await isPortTaken(host);
    child = await spawnHub(host, binary.path, session, portTaken);
    const started = child;
    void started.exited.then((code) => {
      exited = { code };
    });
    const ready = await waitReady(
      host,
      home,
      (state) => state.pid === started.pid,
      () => exited !== undefined,
    );
    if (ready !== undefined)
      return {
        kind: "own",
        ...ready,
        home: session,
        log: home.log,
        portTaken,
        binary,
        child: started,
        pointer,
      };
    if (exited !== undefined)
      throw new DevHubStartError(
        { kind: "exited", exitCode: exited.code },
        await readLoggedError(home.log),
      );
    await stopChild(host, started);
    exited = { code: null };
    if (host.signal.aborted) throw cancelled(host);
    throw new DevHubStartError(
      { kind: "timeout" },
      await readLoggedError(home.log),
    );
  } catch (error) {
    if (child !== undefined && exited === undefined)
      await stopChild(host, child);
    await removeSession(session);
    await deletePointer(pointer, { pid: host.pid });
    throw error;
  }
}

async function joinHub(
  host: DevHubHost,
  platform: DaemonPlatform,
  pointer: DevHubPointer,
): Promise<JoinedDevHub> {
  const home = homeIn(platform, pointer.home);
  const ready = await waitReady(
    host,
    home,
    (state) => host.kill(state.pid, 0),
    () => false,
  );
  if (ready !== undefined)
    return {
      kind: "joined",
      ...ready,
      startedIn: pointer.startedIn,
      home: pointer.home,
    };
  if (host.signal.aborted) throw cancelled(host);
  throw new DevHubStartError(
    { kind: "timeout" },
    await readLoggedError(home.log),
  );
}

/**
 * Clears a pointer whose koopla dev isn't running: waits up to 15 s for its
 * hub, which --stop-with-stdin is already stopping, to exit, then deletes
 * its session folder and the pointer. It never kills: the hub stops itself.
 */
async function clearStale(
  host: DevHubHost,
  platform: DaemonPlatform,
  file: string,
  read: PointerRead,
): Promise<void> {
  if (read.kind === "missing") return;
  if (read.kind === "found") {
    const home = homeIn(platform, read.pointer.home);
    await waitFor(host, WAIT, async () => {
      const state = await readLocalHub(home);
      return state === undefined || !host.kill(state.pid, 0);
    });
    if (host.signal.aborted) throw cancelled(host);
    // Only ever a folder koopla dev made: the path comes from a file.
    if (basename(home.dir).startsWith(SESSION_PREFIX))
      await removeSession(home.dir);
  }
  await deletePointer(file, { text: read.text });
}

/**
 * The pointer, read again for up to a second while it isn't one: another
 * koopla dev may have created it and not yet written it.
 */
async function settledPointer(
  host: DevHubHost,
  file: string,
): Promise<PointerRead> {
  let read = await readPointer(file);
  await waitFor(host, 10 * POLL, async () => {
    read = await readPointer(file);
    return read.kind !== "invalid";
  });
  return read;
}

/** ADR-0016's probe of 127.0.0.1:7400: anything but refused means taken. */
async function isPortTaken(host: DevHubHost): Promise<boolean> {
  const client = new HubClient(`http://127.0.0.1:${String(DEV_PORT)}`, {
    fetch: host.fetch,
    signal: host.signal,
    command: "dev",
  });
  try {
    await client.probe({ timeout: TIMEOUTS.localProbe });
    return true;
  } catch (error) {
    if (host.signal.aborted) throw error;
    return !(
      error instanceof HubUnreachableError &&
      error.details["reason"] === "refused"
    );
  }
}

async function spawnHub(
  host: DevHubHost,
  bin: string,
  session: string,
  portTaken: boolean,
): Promise<Child> {
  const port = portTaken ? 0 : DEV_PORT;
  const args = [
    "--home",
    session,
    "--listen",
    `127.0.0.1:${String(port)}`,
    "--name",
    DEV_HUB_NAME,
    "--stop-with-stdin",
  ];
  try {
    return await host.spawn(bin, args, {
      cwd: session,
      detached: true,
      stdio: "stdin",
    });
  } catch (error) {
    throw new DevHubStartError({
      kind: "spawn",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

interface Ready {
  readonly url: string;
  readonly token: string;
}

/**
 * Up to 15 s for a hub in home that accept takes, answering the probe at
 * hub.json's url, with its operator token written. Undefined when it isn't
 * ready in time, when gone says it never will be, or on Ctrl-C.
 */
async function waitReady(
  host: DevHubHost,
  home: Home,
  accept: (state: LocalHub) => boolean,
  gone: () => boolean,
): Promise<Ready | undefined> {
  let ready: Ready | undefined;
  await waitFor(host, WAIT, async () => {
    if (gone()) return true;
    ready = await readyIn(host, home, accept);
    return ready !== undefined;
  });
  return ready;
}

async function readyIn(
  host: DevHubHost,
  home: Home,
  accept: (state: LocalHub) => boolean,
): Promise<Ready | undefined> {
  const state = await readLocalHub(home);
  if (state === undefined || !accept(state)) return undefined;
  try {
    await new HubClient(state.url, {
      fetch: host.fetch,
      signal: host.signal,
      command: "dev",
    }).probe({ timeout: TIMEOUTS.localProbe });
  } catch {
    return undefined;
  }
  const token = await readOperatorToken(home);
  if (token === undefined) return undefined;
  return { url: localUrl(state.url), token };
}

/** hub.json's bound address as apps reach it, so 7400 needs no KOOPLA_HUB. */
function localUrl(bound: string): string {
  const url = new URL(bound);
  return `http://localhost:${url.port === "" ? "80" : url.port}`;
}

/**
 * Closes the child's stdin and waits up to 15 s for it to exit, through a
 * Ctrl-C, then kills it. True when it had to be killed.
 */
async function stopChild(host: DevHubHost, child: Child): Promise<boolean> {
  let exited = false;
  void child.exited.then(() => {
    exited = true;
  });
  child.closeStdin();
  const stopped = await waitFor(host, WAIT, () => Promise.resolve(exited), {
    ignoreSignal: true,
  });
  if (stopped) return false;
  child.kill();
  await child.exited;
  return true;
}

/**
 * Looks until done says yes, every POLL ms, within ms. Counts its tries as
 * well as reading the clock, so a test's sleep can return at once. Stops
 * early on Ctrl-C unless ignoreSignal.
 */
async function waitFor(
  host: DevHubHost,
  ms: number,
  done: () => Promise<boolean>,
  options: { readonly ignoreSignal?: boolean } = {},
): Promise<boolean> {
  const start = host.now();
  for (let tries = Math.ceil(ms / POLL); ; tries--) {
    if (await done()) return true;
    if (tries <= 0 || host.now() - start >= ms) return false;
    if (options.ignoreSignal !== true && host.signal.aborted) return false;
    await host.sleep(POLL, options);
  }
}

async function removeSession(dir: string): Promise<void> {
  // Windows may hold a file of a hub that just exited for a moment.
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}

function cancelled(host: DevHubHost): CancelledError {
  return new CancelledError(
    host.signal.reason === "SIGTERM" ? "SIGTERM" : "SIGINT",
  );
}
