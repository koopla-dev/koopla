/**
 * Reads and checks koopla-openapi.json, and fills in its ${NAME}s
 * (ADR-0037 §4).
 *
 * @module
 */
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import schema from "../config.schema.json" with { type: "json" };
import { AdapterError } from "./errors.js";

/** One action of the config. */
export interface ActionConfig {
  readonly operation: string;
  readonly description?: string;
  readonly idempotent?: boolean;
  readonly timeoutMs?: number;
}

/** koopla-openapi.json, once checked. */
export interface Config {
  readonly app: string;
  readonly group?: string;
  readonly openapi: string;
  readonly server?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly actions: Readonly<Record<string, ActionConfig>>;
}

/** The environment a run reads ${NAME} from. */
export type Environment = Readonly<Record<string, string | undefined>>;

// strict: false keeps Ajv quiet about "$id" and "title" in the schema file.
const validate = new Ajv2020({
  allErrors: true,
  strict: false,
}).compile<Config>(schema);

/**
 * Checks a parsed koopla-openapi.json.
 *
 * @throws {AdapterError} `config_invalid`, with every problem in its message.
 */
export function checkConfig(value: unknown): Config {
  if (validate(value)) {
    return value;
  }
  const problems = (validate.errors ?? []).map(describe);
  throw new AdapterError(
    "config_invalid",
    `koopla-openapi.json is not valid:\n${problems.map((p) => `  ${p}`).join("\n")}`,
  );
}

/**
 * Parses and checks the text of koopla-openapi.json.
 *
 * @throws {AdapterError} `config_invalid`.
 */
export function parseConfig(text: string): Config {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new AdapterError(
      "config_invalid",
      `koopla-openapi.json is not JSON: ${(error as Error).message}`,
    );
  }
  return checkConfig(value);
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

const template = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** The names a text reads from the environment, in order of appearance. */
export function templateNames(text: string): string[] {
  return Array.from(text.matchAll(template), (m) => m[1] ?? "");
}

/**
 * Replaces each ${NAME} with its value in env.
 *
 * @throws {AdapterError} `env_missing`, naming the variable and `where`, for
 *   a name that is unset or empty.
 */
export function expand(text: string, env: Environment, where: string): string {
  return text.replace(template, (_, name: string) => {
    const value = env[name];
    if (value === undefined || value === "") {
      throw new AdapterError(
        "env_missing",
        `${name} is not set, and ${where} reads it. Set it in the environment or in .env.local.`,
      );
    }
    return value;
  });
}
