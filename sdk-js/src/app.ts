/**
 * koopla() and the App it returns: declarations, the connection to the hub
 * and publishing events (ADR-0011 §1, §4, §6). It wires the other modules.
 *
 * @module
 */
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { eventPayload } from "@koopla/spec/validate";
import { readManifestFile } from "#manifest-file";
import {
  checkConfig,
  readConfig,
  type Config,
  type KooplaOptions,
} from "./config.js";
import {
  DeclarationError,
  HubError,
  PayloadInvalidError,
  UnauthenticatedError,
} from "./errors.js";
import { HubClient, type EventReceipt } from "./hub.js";
import {
  prepareContract,
  publishedDocument,
  type Contract,
} from "./manifest.js";
import { isStandardSchema, parse } from "./schema.js";
import {
  serve,
  type Action,
  type Call,
  type CallKeys,
  type Connection,
} from "./serve.js";

/** How often a connected app tells the hub it is there (ADR-0005 §7). */
export const heartbeatMs = 30_000;

/** The keys are fetched again at most this often when none verifies (spec §7). */
export const keyRefreshMs = 60_000;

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
   * Checks koopla.json, publishes it, fetches the hub's call keys and starts
   * the heartbeat. One attempt; serving a call or publishing tries again.
   */
  connect(): Promise<void>;
  /** Serves the hub's calls. Bound, so it can be passed around. */
  readonly fetch: (request: Request) => Promise<Response>;
  /** Stops the heartbeat and marks the app disconnected. */
  close(): void;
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
  const env = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  return new KooplaApp(readConfig(options, env));
}

/** A connected app: what serving and publishing use. */
interface Connected extends Connection {
  readonly hub: HubClient;
}

/** What connect()'s local steps produce, kept once they pass. */
interface Prepared {
  readonly hub: HubClient;
  readonly contract: Contract;
  readonly document: Readonly<Record<string, unknown>>;
}

class KooplaApp implements App {
  readonly name: string;
  readonly fetch: (request: Request) => Promise<Response>;

  private readonly actions = new Map<string, Action>();
  private readonly events = new Map<string, StandardSchemaV1>();
  private locked = false;
  private prepared: Prepared | undefined;
  private connected: Connected | undefined;
  private connecting: Promise<Connected> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly config: Config) {
    this.name = config.name;
    this.fetch = serve({
      app: config.name,
      actions: this.actions,
      connection: () => this.connection(),
      logger: config.logger,
    });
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
    const { hub, contract } = await this.connection();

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
    await this.connection();
  }

  close(): void {
    this.stopHeartbeat();
    this.connected = undefined;
  }

  /**
   * The connection, once connected. Otherwise one attempt, which every
   * caller shares while it runs (ADR-0011 §4).
   */
  private connection(): Promise<Connected> {
    if (this.connected !== undefined) {
      return Promise.resolve(this.connected);
    }
    this.connecting ??= this.attempt().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async attempt(): Promise<Connected> {
    this.locked = true;
    const prepared = (this.prepared ??= await this.prepare());
    const { hub, contract, document } = prepared;
    await hub.publishManifest(document);
    const keys = new HubKeys(hub, await hub.callKeys(), this.config.logger);
    const connected = { hub, contract, keys };
    this.connected = connected;
    this.startHeartbeat(hub);
    return connected;
  }

  /** connect()'s local steps: the settings, koopla.json and the names. */
  private async prepare(): Promise<Prepared> {
    const settings = checkConfig(this.config);
    const doc = this.config.manifest ?? (await readManifestFile());
    const contract = prepareContract(doc, this.name, {
      actions: this.actions.keys(),
      events: this.events.keys(),
    });
    return {
      hub: new HubClient({
        hub: settings.hub,
        token: settings.token,
        hubFromDefault: this.config.hubFromDefault,
      }),
      contract,
      document: publishedDocument(contract, settings.url),
    };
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

  /** A heartbeat failure is logged, never thrown (ADR-0011 §4). */
  private heartbeatFailed(error: unknown): void {
    const { logger } = this.config;
    if (error instanceof UnauthenticatedError) {
      this.stopHeartbeat();
      logger.error(
        "The hub revoked KOOPLA_TOKEN, so the heartbeat stopped. Run koopla pair again.",
        { error },
      );
    } else if (
      error instanceof HubError &&
      error.problem.code === "app_not_found"
    ) {
      this.close();
      logger.warn(
        "The hub doesn't know this app any more. It publishes koopla.json again on the next call or publish.",
        { error },
      );
    } else {
      logger.warn("A heartbeat failed. The next one tries again.", { error });
    }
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
