/**
 * `koopla-openapi run`: joins the hub as an ordinary SDK app and turns each
 * call into a request to the upstream (ADR-0037 §6, §7).
 *
 * @module
 */
import {
  ActionError,
  koopla,
  type App,
  type Call,
  type KooplaOptions,
} from "@koopla/sdk";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { expand, type Environment } from "./config.js";
import { differences } from "./drift.js";
import { AdapterError, AdapterErrors } from "./errors.js";
import { buildRequest } from "./request.js";
import { answer, failure, reach } from "./response.js";
import {
  readContract,
  readSource,
  translateSource,
  type Contract,
  type Files,
} from "./source.js";
import type { Manifest, Route, Translation } from "./translate.js";

/** The hub's default wait for an action, in milliseconds (spec §3). */
export const defaultTimeoutMs = 10_000;

/** How long past the action's timeout the upstream gets: the hub gives up first. */
export const upstreamGraceMs = 1_000;

/** How often a document at a URL is read again. */
export const refreshMs = 5 * 60 * 1000;

export interface RunOptions {
  readonly files: Files;
  readonly fetch: typeof globalThis.fetch;
  readonly env: Environment;
  readonly configPath: string;
  /** Where the lines a person reads go. */
  readonly out: (line: string) => void;
  /** Stops serving, as SIGINT does. */
  readonly signal: AbortSignal;
  /** How often to read a document at a URL again. Default: 5 minutes. */
  readonly refreshMs?: number;
  /** Makes the SDK app. Default: `koopla` from `@koopla/sdk`. */
  readonly createApp?: (options: KooplaOptions) => App;
}

/**
 * Serves calls until `signal` aborts.
 *
 * @throws {AdapterError} `koopla_json_stale` when koopla.json no longer
 *   matches the document, at the start or on a later read; `env_missing`,
 *   `document_unreadable`, `config_invalid`.
 * @throws {AdapterErrors} when the document can't be translated.
 * @throws {KooplaError} from the SDK, such as an invalid token.
 */
export async function run(options: RunOptions): Promise<void> {
  const { files, out, env } = options;
  const source = await readSource(files, options.fetch, options.configPath);
  const contract = await readContract(files);
  const plan = verified(
    translateSource(source, contract.version),
    contract,
    source.config.openapi,
  );
  const { config } = source;
  const where = "koopla-openapi.json";
  const server = expand(plan.server, env, `${where}'s server`);
  const headers = Object.fromEntries(
    Object.entries(config.headers ?? {}).map(([name, value]) => [
      name,
      expand(value, env, `the header ${name} in ${where}`),
    ]),
  );

  const makeApp = options.createApp ?? koopla;
  const app = makeApp({
    name: config.app,
    manifest: plan.manifest,
    ...(env["KOOPLA_HUB"] ? { hub: env["KOOPLA_HUB"] } : {}),
    ...(env["KOOPLA_TOKEN"] ? { token: env["KOOPLA_TOKEN"] } : {}),
    logger: {
      warn: (message) => {
        out(`! ${message}`);
      },
      error: (message) => {
        out(`✕ ${message}`);
      },
    },
  });
  const width = Math.max(...[...plan.routes.keys()].map((name) => name.length));
  for (const [name, route] of plan.routes) {
    app.action(
      name,
      passThrough,
      handler(name, route, {
        server,
        headers,
        fetch: options.fetch,
        out,
        graceMs: upstreamGraceMs,
        width,
      }),
    );
  }

  let stale: AdapterError | AdapterErrors | undefined;
  const stopped = new AbortController();
  const stop = (): void => {
    stopped.abort();
  };
  options.signal.addEventListener("abort", stop, { once: true });
  const timer =
    source.documentURL === undefined
      ? undefined
      : setInterval(() => {
          void (async (): Promise<void> => {
            try {
              const again = await readSource(
                files,
                options.fetch,
                options.configPath,
              );
              verified(
                translateSource(again, contract.version),
                contract,
                source.config.openapi,
              );
            } catch (error) {
              if (
                error instanceof AdapterError &&
                error.code === "document_unreadable"
              ) {
                out(`! ${error.message}. Still serving.`);
                return;
              }
              stale = error as AdapterError | AdapterErrors;
              stop();
            }
          })();
        }, options.refreshMs ?? refreshMs);

  try {
    await app.connect();
    const count = plan.routes.size;
    out(
      `✓ ${config.app} ${contract.version} serves ${String(count)} action${count === 1 ? "" : "s"} of ${origin(server)}`,
    );
    await new Promise<void>((resolve) => {
      if (stopped.signal.aborted) resolve();
      stopped.signal.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true },
      );
    });
  } finally {
    clearInterval(timer);
    options.signal.removeEventListener("abort", stop);
    app.close();
  }
  if (stale !== undefined) {
    throw stale;
  }
}

/** A URL without its credentials, path and query: what a log may name. */
function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "the upstream";
  }
}

/** A translation that matches koopla.json, ready to serve. */
interface Plan {
  readonly manifest: Manifest;
  readonly routes: ReadonlyMap<string, Route>;
  readonly server: string;
}

/**
 * Checks for drift (ADR-0037 §7): the translation must say what koopla.json
 * says, without its version.
 *
 * @throws {AdapterErrors} when the document can't be translated.
 * @throws {AdapterError} `koopla_json_stale` when koopla.json differs or is
 *   missing.
 */
function verified(
  translation: Translation,
  contract: Contract,
  openapi: string,
): Plan {
  if (!translation.ok) {
    throw new AdapterErrors(translation.errors);
  }
  const { manifest } = contract;
  if (manifest === undefined) {
    throw new AdapterError(
      "koopla_json_stale",
      "koopla.json doesn't exist. Run koopla-openapi generate.",
    );
  }
  const drift = differences(translation.manifest, manifest);
  if (drift.length > 0) {
    throw new AdapterError(
      "koopla_json_stale",
      `koopla.json is out of date with ${openapi}: ${drift.join(", ")} changed. Run koopla-openapi generate, then start run again.`,
    );
  }
  return { manifest, routes: translation.routes, server: translation.server };
}

/** The SDK has already checked the input against koopla.json: the only schema there is. */
const passThrough: StandardSchemaV1 = {
  "~standard": {
    version: 1,
    vendor: "koopla-openapi",
    validate: (value) => ({ value }),
  },
};

export interface HandlerDeps {
  readonly server: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly fetch: typeof globalThis.fetch;
  readonly out: (line: string) => void;
  /** How long past the action's timeout the upstream gets. */
  readonly graceMs: number;
  /** The widest action name, so a run's lines line up. */
  readonly width: number;
}

/** The handler of one action: builds the request, sends it and maps the answer. */
export function handler(
  name: string,
  route: Route,
  deps: HandlerDeps,
): (input: unknown, call: Call) => Promise<unknown> {
  const timeoutMs = route.timeoutMs ?? defaultTimeoutMs;
  return async (input, call) => {
    const request = buildRequest(route, input, deps.server, deps.headers);
    const started = Date.now();
    const upstream = new AbortController();
    const timer = setTimeout(() => {
      upstream.abort();
    }, timeoutMs + deps.graceMs);
    const deadline = AbortSignal.any([call.signal, upstream.signal]);
    const log = (glyph: string, status: string): void => {
      // Never a body or a header value (ADR-0011 §5).
      deps.out(
        `${glyph} ${name.padEnd(deps.width)}  ${route.method} ${route.path}  ${status}  ${call.id}`,
      );
    };

    let status: number;
    let text: string;
    try {
      const res = await deps.fetch(request.url, {
        method: request.method,
        headers: { ...request.headers },
        ...(request.body === undefined ? {} : { body: request.body }),
        redirect: request.redirect,
        signal: deadline,
      });
      status = res.status;
      text = await res.text();
    } catch (error) {
      if (call.signal.aborted) {
        throw error;
      }
      const how = reach(error);
      if (how === "unknown" && !route.idempotent) {
        // The upstream may have run it. Answering would let the hub retry it,
        // so wait for the hub's own timeout, which it never retries.
        log("!", "no answer");
        await until(started + timeoutMs + deps.graceMs, call.signal);
      } else {
        log("✕", how === "not_reached" ? "not reached" : "no answer");
      }
      throw failure(route.operation, how);
    } finally {
      clearTimeout(timer);
    }
    try {
      const result = answer(route.operation, status, text);
      log("✓", String(status));
      return result;
    } catch (error) {
      if (error instanceof ActionError) {
        log("✕", String(status));
      }
      throw error;
    }
  };
}

/** Waits until `at` (a time in ms), or until the signal aborts. */
function until(at: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, at - Date.now()));
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
