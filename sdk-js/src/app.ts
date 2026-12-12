/**
 * koopla() and the App it returns: declarations, the connection to the hub,
 * its state, and publishing events (ADR-0011 §1, §4, §6). An http app
 * connects with one attempt at a time; a websocket app keeps its connection
 * open until close(), reconnecting with backoff (ADR-0031 §7). It wires the
 * other modules.
 *
 * @module
 */
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { eventPayload } from "@koopla/spec/validate";
import { readManifestFile } from "#manifest-file";
import { Calls, type Action, type Call } from "./call.js";
import {
  checkAppURL,
  checkConfig,
  readConfig,
  type Config,
  type KooplaOptions,
} from "./config.js";
import {
  ConfigError,
  DeclarationError,
  ForbiddenError,
  HubError,
  KooplaError,
  ManifestInvalidError,
  ManifestMismatchError,
  PayloadInvalidError,
  UnauthenticatedError,
  VersionConflictError,
} from "./errors.js";
import { HubClient, type EventReceipt } from "./hub.js";
import {
  prepareContract,
  publishedDocument,
  transportKind,
  type Contract,
  type TransportKind,
} from "./manifest.js";
import { isStandardSchema, parse } from "./schema.js";
import { serve, type CallKeys, type Connection } from "./serve.js";
import {
  Session,
  socketConstructor,
  timing as specTiming,
  type SessionEnd,
  type Timing,
} from "./socket.js";

/** How often a connected app tells the hub it is there (ADR-0005 §7). */
export const heartbeatMs = 30_000;

/** The keys are fetched again at most this often when none verifies (spec §7). */
export const keyRefreshMs = 60_000;

/**
 * Where the app's connection to its hub stands (ADR-0031 §7):
 *
 * - idle: nothing has connected yet
 * - connecting: an attempt is running
 * - online: the last attempt succeeded; for a websocket app, its connection
 *   is open
 * - offline: the last attempt failed, or a websocket app's connection
 *   closed. An http app tries again on its next call or publish, and a
 *   websocket app after its backoff
 * - closed: close() ran, or a websocket app met an error that retrying
 *   can't fix
 */
export type ConnectionState =
  "idle" | "connecting" | "online" | "offline" | "closed";

/**
 * How long a websocket app waits before its next attempt, after failures
 * attempts in a row: 1 s doubling up to 60 s, times random in [0.5, 1)
 * (ADR-0031 §2).
 */
export function backoffMs(
  failures: number,
  random: () => number = Math.random,
): number {
  return Math.min(1000 * 2 ** failures, 60_000) * (0.5 + random() / 2);
}

/** The timers behind a websocket app. Tests shorten them. */
export interface Timers extends Timing {
  readonly backoffMs: (failures: number) => number;
}

/** An app that joins a hub. */
export interface App {
  /** The app id. */
  readonly name: string;
  /**
   * Declares an action other apps can call. The schema types and parses the
   * input, which koopla.json's contract also checks.
   *
   * @throws {DeclarationError} for a duplicate name, a schema without
   *   ~standard, or a call after connect() started.
   */
  action<S extends StandardSchemaV1>(
    name: string,
    input: S,
    handler: (input: StandardSchemaV1.InferOutput<S>, call: Call) => unknown,
  ): void;
  /**
   * Declares an event this app publishes, and returns a handle that
   * publishes it with a typed payload.
   *
   * @throws {DeclarationError} as action does.
   */
  event<S extends StandardSchemaV1>(name: string, payload: S): Event<S>;
  /**
   * Publishes a declared event. The payload is checked at run time, by the
   * event's schema and then by the contract.
   */
  publish(event: string, payload: unknown): Promise<EventReceipt>;
  /**
   * Checks koopla.json and publishes it. An http app then fetches the hub's
   * call keys and starts the heartbeat: one attempt, and serving a call or
   * publishing tries again. A websocket app opens its connection, and keeps
   * it open until close(), reconnecting after any failure retrying can fix.
   * Either way it settles with the first attempt.
   */
  connect(): Promise<void>;
  /**
   * Serves the hub's calls to an http app. Bound, so it can be passed
   * around. A websocket app takes its calls on its connection instead.
   */
  readonly fetch: (request: Request) => Promise<Response>;
  /**
   * Stops the heartbeat, or closes a websocket app's connection and stops
   * reconnecting, and marks the app disconnected.
   */
  close(): void;
  /** Where the app's connection to its hub stands. */
  readonly connection: ConnectionState;
  /**
   * Calls listener on every change of `connection`, with the error behind
   * "offline" or "closed". Returns a function that removes the listener.
   */
  onConnection(
    listener: (state: ConnectionState, error?: KooplaError) => void,
  ): () => void;
}

/** A declared event. */
export interface Event<S extends StandardSchemaV1> {
  readonly name: string;
  publish(payload: StandardSchemaV1.InferInput<S>): Promise<EventReceipt>;
}

/**
 * Creates an app. It reads KOOPLA_TOKEN, KOOPLA_HUB and KOOPLA_APP_URL now,
 * and checks them on connect(), so it never throws for a missing variable.
 */
export function koopla(options: KooplaOptions): App {
  return createApp(options, { ...specTiming, backoffMs });
}

/** koopla() with its websocket timers set, which tests shorten. */
export function createApp(options: KooplaOptions, timers: Timers): App {
  const env = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  return new KooplaApp(readConfig(options, env), timers);
}

/** A connected app: what serving and publishing use. */
interface Connected extends Connection {
  readonly hub: HubClient;
}

/** What connect()'s local steps produce, kept once they pass. */
interface Prepared {
  readonly hub: HubClient;
  readonly contract: Contract;
  readonly kind: TransportKind;
  readonly document: Readonly<Record<string, unknown>>;
}

/** A websocket app's reconnecting loop, from connect() to close(). */
interface Loop {
  stopped: boolean;
  session: Session | undefined;
  /** Ends the current backoff at once. */
  wake: (() => void) | undefined;
}

/** The errors retrying can't fix: a websocket app stops on them. */
const fatalErrors = [
  ConfigError,
  ManifestInvalidError,
  ManifestMismatchError,
  VersionConflictError,
  UnauthenticatedError,
  ForbiddenError,
];

function isFatal(error: KooplaError): boolean {
  return fatalErrors.some((type) => error instanceof type);
}

class KooplaApp implements App {
  readonly name: string;
  readonly fetch: (request: Request) => Promise<Response>;

  private readonly actions = new Map<string, Action>();
  private readonly events = new Map<string, StandardSchemaV1>();
  private readonly calls: Calls;
  private readonly listeners = new Set<
    (state: ConnectionState, error?: KooplaError) => void
  >();
  private state: ConnectionState = "idle";
  private locked = false;
  /** koopla.json's transport kind, once it was read: it decides failures. */
  private declaredKind: unknown;
  private prepared: Prepared | undefined;
  // An http app's connection.
  private connected: Connected | undefined;
  private connecting: Promise<Connected> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  // A websocket app's connection.
  private loop: Loop | undefined;
  private published = false;

  constructor(
    private readonly config: Config,
    private readonly timers: Timers,
  ) {
    this.name = config.name;
    this.calls = new Calls({
      app: config.name,
      actions: this.actions,
      logger: config.logger,
    });
    this.fetch = serve({
      app: config.name,
      calls: this.calls,
      connection: () => this.httpConnection(),
      logger: config.logger,
    });
  }

  get connection(): ConnectionState {
    return this.state;
  }

  onConnection(
    listener: (state: ConnectionState, error?: KooplaError) => void,
  ): () => void {
    // A wrapper, so the same function can be added twice and removed once.
    const entry = (state: ConnectionState, error?: KooplaError): void => {
      listener(state, error);
    };
    this.listeners.add(entry);
    return () => {
      this.listeners.delete(entry);
    };
  }

  action<S extends StandardSchemaV1>(
    name: string,
    input: S,
    handler: (input: StandardSchemaV1.InferOutput<S>, call: Call) => unknown,
  ): void {
    this.declare("action", name, input, this.actions);
    this.actions.set(name, {
      schema: input,
      handler,
    });
  }

  event<S extends StandardSchemaV1>(name: string, payload: S): Event<S> {
    this.declare("event", name, payload, this.events);
    this.events.set(name, payload);
    return { name, publish: (value) => this.publish(name, value) };
  }

  async publish(event: string, payload: unknown): Promise<EventReceipt> {
    const schema = this.events.get(event);
    if (schema === undefined) {
      throw new DeclarationError(
        event,
        `${event} isn't declared. Declare it with app.event before publishing it.`,
      );
    }
    const { hub, contract } = await this.publisher();

    const parsed = await parse(schema, payload);
    if (!parsed.ok) {
      throw new PayloadInvalidError(event, parsed.problems);
    }
    let sent: unknown;
    try {
      sent = JSON.parse(JSON.stringify(parsed.value ?? null)) as unknown;
    } catch (error) {
      throw new PayloadInvalidError(event, [
        {
          code: "schema",
          at: "",
          message: `the payload can't be serialised as JSON: ${String(error)}`,
        },
      ]);
    }
    const problems = contract.check(eventPayload(event), sent);
    if (problems.length > 0) {
      throw new PayloadInvalidError(event, problems);
    }
    return hub.publishEvent(this.name, event, sent);
  }

  async connect(): Promise<void> {
    const prepared = await this.prepareOrFail();
    if (prepared.kind === "http") {
      await this.httpConnection();
      return;
    }
    if (this.loop !== undefined && this.state === "online") {
      return;
    }
    const outcome = this.nextOutcome(prepared.hub);
    this.startLoop(prepared);
    await outcome;
  }

  close(): void {
    this.stopHeartbeat();
    this.connected = undefined;
    const loop = this.loop;
    if (loop !== undefined) {
      this.loop = undefined;
      loop.stopped = true;
      loop.session?.close();
      loop.wake?.();
    }
    this.setState("closed");
  }

  private setState(state: ConnectionState, error?: KooplaError): void {
    if (state === this.state) {
      return;
    }
    this.state = state;
    for (const listener of [...this.listeners]) {
      try {
        listener(state, error);
      } catch (thrown) {
        this.config.logger.error("An onConnection listener threw", {
          error: thrown,
        });
      }
    }
  }

  /**
   * An http app's connection, once connected. Otherwise one attempt, which
   * every caller shares while it runs (ADR-0011 §4).
   */
  private httpConnection(): Promise<Connected> {
    if (this.connected !== undefined) {
      return Promise.resolve(this.connected);
    }
    this.connecting ??= this.attempt().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async attempt(): Promise<Connected> {
    const prepared = await this.prepareOrFail();
    if (prepared.kind !== "http") {
      throw new ConfigError(
        "transport",
        `${this.name} is a websocket app: it takes the hub's calls on its connection, which connect() opens, and never through app.fetch.`,
      );
    }
    const { hub, contract, document } = prepared;
    this.setState("connecting");
    try {
      await hub.publishManifest(document);
      const keys = new HubKeys(hub, await hub.callKeys(), this.config.logger);
      const connected = { hub, contract, keys };
      this.connected = connected;
      this.startHeartbeat(hub);
      this.setState("online");
      return connected;
    } catch (error) {
      this.setState("offline", asKooplaError(error, hub));
      throw error;
    }
  }

  /**
   * What publish() needs. An http app connects for it. A websocket app
   * publishes its manifest if nothing has yet, and never waits for its
   * connection, which carries only calls (ADR-0031 §7).
   */
  private async publisher(): Promise<Prepared> {
    const prepared = (this.prepared ??= await this.prepare());
    if (prepared.kind === "http") {
      await this.httpConnection();
    } else if (!this.published) {
      await prepared.hub.publishManifest(prepared.document);
      this.published = true;
    }
    return prepared;
  }

  /**
   * connect()'s local steps, kept once they pass. A failure leaves an http
   * app offline, as any failed attempt does, and a websocket app closed:
   * retrying can't fix it.
   */
  private async prepareOrFail(): Promise<Prepared> {
    this.locked = true;
    try {
      return (this.prepared ??= await this.prepare());
    } catch (error) {
      if (error instanceof KooplaError) {
        this.setState(
          this.declaredKind === "websocket" ? "closed" : "offline",
          error,
        );
      }
      throw error;
    }
  }

  /** connect()'s local steps: koopla.json, the settings and the names. */
  private async prepare(): Promise<Prepared> {
    this.locked = true;
    const doc = this.config.manifest ?? (await readManifestFile());
    this.declaredKind = declaredKind(doc);
    const settings = checkConfig(this.config);
    const contract = prepareContract(doc, this.name, {
      actions: this.actions.keys(),
      events: this.events.keys(),
    });
    const kind = transportKind(contract);
    let url: string | undefined;
    if (kind === "http") {
      url = checkAppURL(this.config.url);
    } else if (this.config.url !== undefined) {
      this.config.logger.warn(
        "koopla.json's transport is websocket, which has no URL, so KOOPLA_APP_URL and the url option are ignored",
      );
    }
    return {
      hub: new HubClient({
        hub: settings.hub,
        token: settings.token,
        hubFromDefault: this.config.hubFromDefault,
      }),
      contract,
      kind,
      document: publishedDocument(contract, url),
    };
  }

  /**
   * Settles with the next attempt of a websocket app: when its connection
   * opens, or with the error that left it offline or closed.
   */
  private nextOutcome(hub: HubClient): Promise<void> {
    return new Promise((resolve, reject) => {
      const off = this.onConnection((state, error) => {
        if (state === "online") {
          off();
          resolve();
        } else if (state === "offline" || state === "closed") {
          off();
          reject(
            error ??
              hub.unreachable(
                undefined,
                "the app was closed before its connection opened",
              ),
          );
        }
      });
    });
  }

  /** Starts a websocket app's loop, unless it runs. */
  private startLoop(prepared: Prepared): void {
    if (this.loop !== undefined) {
      return;
    }
    const WebSocket = socketConstructor();
    if (WebSocket === undefined) {
      this.setState(
        "closed",
        new ConfigError(
          "transport",
          "This runtime has no global WebSocket, which a websocket app needs. Run it on Node 22.4 or later, or in Electron's main process.",
        ),
      );
      return;
    }
    const loop: Loop = { stopped: false, session: undefined, wake: undefined };
    this.loop = loop;
    void this.run(loop, prepared, WebSocket);
  }

  /**
   * A websocket app's loop (ADR-0031 §7): publish, open, serve until the
   * connection ends, wait, and again, until close() or a fatal error.
   */
  private async run(
    loop: Loop,
    prepared: Prepared,
    WebSocket: NonNullable<ReturnType<typeof socketConstructor>>,
  ): Promise<void> {
    const { hub, contract, document } = prepared;
    const { logger } = this.config;
    let failures = 0;
    while (!stopped(loop)) {
      this.setState("connecting");
      let end: Omit<SessionEnd, "answeredPing">;
      try {
        await hub.publishManifest(document);
        this.published = true;
        const session = await this.openSession(WebSocket, hub, contract);
        if (stopped(loop)) {
          session.close();
          return;
        }
        loop.session = session;
        this.setState("online");
        const ended = await session.ended;
        loop.session = undefined;
        if (ended.answeredPing) {
          failures = 0;
        }
        end = ended;
      } catch (error) {
        const failure = asKooplaError(error, hub);
        end = { error: failure, fatal: isFatal(failure) };
      }
      if (stopped(loop)) {
        return;
      }
      if (end.fatal) {
        this.loop = undefined;
        loop.stopped = true;
        logger.error(
          "The connection to the hub stopped, and won't be opened again until the app connects anew",
          { error: end.error },
        );
        this.setState("closed", end.error);
        return;
      }
      const wait = this.timers.backoffMs(failures);
      failures += 1;
      logger.warn(
        `The connection to the hub is down. It tries again in ${String(Math.ceil(wait / 1000))} s`,
        { error: end.error },
      );
      this.setState("offline", end.error);
      await sleep(loop, wait);
    }
  }

  private openSession(
    WebSocket: NonNullable<ReturnType<typeof socketConstructor>>,
    hub: HubClient,
    contract: Contract,
  ): Promise<Session> {
    const { logger } = this.config;
    return Session.open(WebSocket, {
      url: hub.socketURL(this.name),
      token: hub.token,
      logger,
      timing: this.timers,
      unreachable: (why) => hub.unreachable(undefined, why),
      onCall: async (body, signal) => {
        const outcome = await this.calls.run(body, contract, signal);
        if (outcome.kind === "replayed") {
          logger.warn(
            `Attempt ${String(outcome.attempt)} of the call ${outcome.id} has already run, so it was dropped`,
            { call: outcome.id, attempt: outcome.attempt },
          );
          return undefined;
        }
        return new TextDecoder().decode(outcome.body);
      },
    });
  }

  private startHeartbeat(hub: HubClient): void {
    this.stopHeartbeat();
    const timer = setInterval(() => {
      hub.heartbeat(this.name).catch((error: unknown) => {
        this.heartbeatFailed(error);
      });
    }, heartbeatMs);
    // Never keeps the process alive.
    (timer as { unref?: () => void }).unref?.();
    this.heartbeat = timer;
  }

  private stopHeartbeat(): void {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  /** An http app's heartbeat failure is logged, never thrown (ADR-0011 §4). */
  private heartbeatFailed(error: unknown): void {
    const { logger } = this.config;
    if (error instanceof UnauthenticatedError) {
      this.disconnect(error);
      logger.error(
        "The hub revoked KOOPLA_TOKEN, so the heartbeat stopped. Run koopla pair again.",
        { error },
      );
    } else if (
      error instanceof HubError &&
      error.problem.code === "app_not_found"
    ) {
      this.disconnect(error);
      logger.warn(
        "The hub doesn't know this app any more. It publishes koopla.json again on the next call or publish.",
        { error },
      );
    } else {
      logger.warn("A heartbeat failed. The next one tries again.", { error });
    }
  }

  /** Leaves an http app offline: its next call or publish connects again. */
  private disconnect(error: KooplaError): void {
    this.stopHeartbeat();
    this.connected = undefined;
    this.setState("offline", error);
  }

  private declare(
    kind: "action" | "event",
    name: string,
    schema: unknown,
    declared: ReadonlyMap<string, unknown>,
  ): void {
    if (this.locked) {
      throw new DeclarationError(
        name,
        `The ${kind} ${name} is declared after connect() started. Declare every action and event first.`,
      );
    }
    if (declared.has(name)) {
      throw new DeclarationError(
        name,
        `The ${kind} ${name} is declared twice.`,
      );
    }
    if (!isStandardSchema(schema)) {
      throw new DeclarationError(
        name,
        `The schema of the ${kind} ${name} isn't a Standard Schema, such as one from Zod, Valibot or ArkType.`,
      );
    }
  }
}

/** The hub's call keys, fetched again at most once a minute. */
class HubKeys implements CallKeys {
  private refreshedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly hub: HubClient,
    private keys: readonly string[],
    private readonly logger: Config["logger"],
  ) {}

  current(): readonly string[] {
    return this.keys;
  }

  async refresh(): Promise<boolean> {
    const now = Date.now();
    if (now - this.refreshedAt < keyRefreshMs) {
      return false;
    }
    this.refreshedAt = now;
    try {
      this.keys = await this.hub.callKeys();
      return true;
    } catch (error) {
      this.logger.warn("Can't fetch the hub's call keys again", { error });
      return false;
    }
  }
}

/**
 * Whether close() stopped the loop. A function, because close() sets it
 * while the loop awaits.
 */
function stopped(loop: Loop): boolean {
  return loop.stopped;
}

/** A websocket app's backoff, which close() ends at once. */
function sleep(loop: Loop, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      loop.wake = undefined;
      resolve();
    }
    loop.wake = done;
  });
}

/** koopla.json's transport kind as written, before it is checked. */
function declaredKind(doc: unknown): unknown {
  const transport = (doc as { transport?: unknown } | null | undefined)
    ?.transport;
  return (transport as { kind?: unknown } | null | undefined)?.kind;
}

/** An error as the KooplaError a state carries. */
function asKooplaError(error: unknown, hub: HubClient): KooplaError {
  return error instanceof KooplaError
    ? error
    : hub.unreachable(undefined, `the SDK failed: ${String(error)}`);
}
