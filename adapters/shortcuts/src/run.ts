/**
 * `koopla-shortcuts run`: joins the hub as an ordinary SDK app and turns
 * each call into a shortcut, once the person at the Mac has agreed
 * (ADR-0039 §2, §5, §6).
 *
 * @module
 */
import { koopla, type App, type KooplaOptions } from "@koopla/sdk";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { ConsentStore } from "./consent.js";
import { BridgeError, BridgeErrors } from "./errors.js";
import type { Files } from "./files.js";
import { Gate } from "./gate.js";
import { handler } from "./handler.js";
import { buildManifest, differences } from "./manifest.js";
import type { Prompter } from "./prompt.js";
import type { Scratch } from "./scratch.js";
import { Serial } from "./serial.js";
import type { Shortcuts } from "./shortcuts.js";
import {
  readConfig,
  readContract,
  requireMac,
  requireShortcuts,
} from "./source.js";

/** The hub the SDK joins when `KOOPLA_HUB` is unset (`@koopla/sdk`'s own default). */
export const defaultHub = "http://localhost:7400";

export interface RunOptions {
  readonly files: Files;
  readonly shortcuts: Shortcuts;
  readonly prompter: Prompter;
  readonly store: ConsentStore;
  readonly scratch: Scratch;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `process.platform`: only `darwin` has Shortcuts. */
  readonly platform: string;
  readonly configPath: string;
  /** Where the lines a person reads go. */
  readonly out: (line: string) => void;
  /** Stops serving, as SIGINT does. */
  readonly signal: AbortSignal;
  /** Makes the SDK app. Default: `koopla` from `@koopla/sdk`. */
  readonly createApp?: (options: KooplaOptions) => App;
}

/**
 * Serves calls until `signal` aborts.
 *
 * @throws {BridgeError} `platform_unsupported`, `config_invalid`,
 *   `koopla_json_stale`, `consent_invalid`.
 * @throws {BridgeErrors} `shortcut_missing`, `manifest_invalid`.
 * @throws {KooplaError} from the SDK, such as an invalid token.
 */
export async function run(options: RunOptions): Promise<void> {
  const { files, out, env, configPath } = options;
  requireMac(options.platform, "run");
  const config = await readConfig(files, configPath);
  const contract = await readContract(files);
  const built = buildManifest(config, contract.version);
  if (!built.ok) {
    throw new BridgeErrors(built.errors);
  }
  const { manifest } = contract;
  if (manifest === undefined) {
    throw new BridgeError(
      "koopla_json_stale",
      "koopla.json doesn't exist. Run koopla-shortcuts generate.",
    );
  }
  const drift = differences(built.manifest, manifest);
  if (drift.length > 0) {
    throw new BridgeError(
      "koopla_json_stale",
      `koopla.json is out of date with ${configPath}: ${drift.join(", ")} changed. Run koopla-shortcuts generate, then start run again.`,
    );
  }
  requireShortcuts(config, await options.shortcuts.list(), configPath);
  // A broken consent file stops the start; later it only holds calls (§5.4).
  await options.store.entries();

  const hub = hubOf(env);
  const gate = new Gate({
    hub,
    app: config.app,
    store: options.store,
    prompter: options.prompter,
    out,
  });
  const serial = new Serial();
  const makeApp = options.createApp ?? koopla;
  const token = nonEmpty(env["KOOPLA_TOKEN"]);
  const app = makeApp({
    name: config.app,
    manifest,
    hub,
    ...(token === undefined ? {} : { token }),
    logger: {
      warn: (message) => {
        out(`! ${message}`);
      },
      error: (message) => {
        out(`✕ ${message}`);
      },
    },
  });
  const names = Object.keys(config.actions).sort();
  const width = Math.max(...names.map((name) => name.length));
  for (const name of names) {
    const action = config.actions[name];
    if (action !== undefined) {
      app.action(
        name,
        passThrough,
        handler(name, action, {
          shortcuts: options.shortcuts,
          gate,
          scratch: options.scratch,
          serial,
          out,
          width,
        }),
      );
    }
  }

  try {
    await app.connect();
    out(
      `✓ ${config.app} ${contract.version} serves ${String(names.length)} action${names.length === 1 ? "" : "s"} through Shortcuts`,
    );
    await new Promise<void>((resolve) => {
      if (options.signal.aborted) resolve();
      options.signal.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true },
      );
    });
  } finally {
    app.close();
  }
}

/** The hub's URL as `KOOPLA_HUB` gives it: the key of every decision (ADR-0039 §5.1). */
export function hubOf(
  env: Readonly<Record<string, string | undefined>>,
): string {
  return nonEmpty(env["KOOPLA_HUB"]) ?? defaultHub;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

/** The SDK has already checked the input against koopla.json: the only schema there is. */
const passThrough: StandardSchemaV1 = {
  "~standard": {
    version: 1,
    vendor: "koopla-shortcuts",
    validate: (value) => ({ value }),
  },
};
