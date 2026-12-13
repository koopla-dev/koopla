/**
 * Reads and checks koopla-shortcuts.json (ADR-0039 §3).
 *
 * @module
 */
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import schema from "../config.schema.json" with { type: "json" };
import { BridgeError } from "./errors.js";

/** The name of the config, beside which `koopla.json` is written. */
export const configFile = "koopla-shortcuts.json";

/** The wait for a shortcut when the config gives none (ADR-0039 §3). */
export const defaultTimeoutMs = 30_000;

/** One action of the config. */
export interface ActionConfig {
  readonly shortcut: string;
  readonly description?: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly output?: Readonly<Record<string, unknown>> | boolean;
  readonly idempotent?: boolean;
  readonly timeoutMs?: number;
}

/** koopla-shortcuts.json, once checked. */
export interface Config {
  readonly app: string;
  readonly group?: string;
  readonly actions: Readonly<Record<string, ActionConfig>>;
}

// strict: false keeps Ajv quiet about "$id" and "title" in the schema file.
const validate = new Ajv2020({
  allErrors: true,
  strict: false,
}).compile<Config>(schema);

/**
 * Parses and checks the text of koopla-shortcuts.json.
 *
 * @throws {BridgeError} `config_invalid`, with every problem in its message.
 */
export function parseConfig(text: string, path: string = configFile): Config {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new BridgeError(
      "config_invalid",
      `${path} is not JSON: ${(error as Error).message}`,
    );
  }
  if (validate(value)) {
    return value;
  }
  const problems = (validate.errors ?? []).map(describe);
  throw new BridgeError(
    "config_invalid",
    `${path} is not valid:\n${problems.map((p) => `  ${p}`).join("\n")}`,
  );
}

function describe(error: ErrorObject): string {
  const at = error.instancePath === "" ? "/" : error.instancePath;
  if (error.keyword === "additionalProperties") {
    const name = (error.params as { additionalProperty: string })
      .additionalProperty;
    return `${at}: "${name}" is not a setting`;
  }
  return `${at}: ${error.message ?? "is not valid"}`;
}
