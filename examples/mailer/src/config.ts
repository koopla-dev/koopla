import { isToolName, TOOL_NAMES, type ToolName } from "./tools.js";

/** How the mailer is reached: on stdin and stdout, or over HTTP. */
export type Listen = { kind: "stdio" } | { kind: "http"; port: number };

export interface Config {
  listen: Listen;
  /** The file every call is appended to, one JSON line each. */
  outbox: string;
  /** The tools to register, in the order given. */
  tools: readonly ToolName[];
  /**
   * The bearer token every HTTP request must carry, from `MAILER_BEARER`.
   * stdio ignores it.
   */
  bearer?: string;
  /**
   * The file each HTTP request is appended to once answered, from
   * `MAILER_REQUESTS`: one JSON line each, never the token.
   */
  requests?: string;
  /**
   * From `MAILER_OAUTH`: over HTTP, the mailer is also its own authorization
   * server, and `/mcp` wants its access tokens. ttl is how long one lasts,
   * in seconds, from `MAILER_OAUTH_TTL`. stdio ignores it.
   */
  oauth?: { ttl: number };
}

/** The command line or the environment is wrong. Its message says how. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const USAGE = "usage: node dist/main.js --stdio | --http <port>";
const DEFAULT_OAUTH_TTL = 3600;

/**
 * Reads the config from the arguments after the script and the environment:
 * `--stdio` or `--http <port>`, `MAILER_OUTBOX` (required), `MAILER_TOOLS`
 * (comma-separated, default every tool), and over HTTP `MAILER_BEARER` and
 * `MAILER_REQUESTS` (both optional; empty is unset), and `MAILER_OAUTH` with
 * `MAILER_OAUTH_TTL`. `MAILER_BEARER` and `MAILER_OAUTH` together are refused:
 * a server takes one kind of credential.
 */
export function readConfig(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Config {
  const outbox = env["MAILER_OUTBOX"];
  if (outbox === undefined || outbox === "") {
    throw new ConfigError(
      "MAILER_OUTBOX is not set: name the file each call is appended to.",
    );
  }
  const config: Config = {
    listen: readListen(args),
    outbox,
    tools: readTools(env),
  };
  const bearer = env["MAILER_BEARER"];
  if (bearer !== undefined && bearer !== "") {
    if (!/^[!-~]+$/.test(bearer)) {
      throw new ConfigError(
        "MAILER_BEARER must be visible ASCII characters with no spaces, as a header carries it.",
      );
    }
    config.bearer = bearer;
  }
  const requests = env["MAILER_REQUESTS"];
  if (requests !== undefined && requests !== "") config.requests = requests;
  if (readSwitch(env, "MAILER_OAUTH")) {
    if (config.bearer !== undefined) {
      throw new ConfigError(
        "MAILER_BEARER and MAILER_OAUTH are set: the mailer takes a static bearer token or its own OAuth tokens, not both.",
      );
    }
    config.oauth = { ttl: readTtl(env) };
  }
  return config;
}

/** An on or off variable: 1 or true is on; unset, empty, 0 or false is off. */
function readSwitch(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): boolean {
  const value = env[name] ?? "";
  if (value === "1" || value === "true") return true;
  if (value === "" || value === "0" || value === "false") return false;
  throw new ConfigError(`${name} takes 1 or true to turn it on, not ${value}.`);
}

function readTtl(env: Readonly<Record<string, string | undefined>>): number {
  const value = env["MAILER_OAUTH_TTL"];
  if (value === undefined || value === "") return DEFAULT_OAUTH_TTL;
  const ttl = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(ttl) || ttl < 1) {
    throw new ConfigError(
      `MAILER_OAUTH_TTL takes a whole number of seconds from 1, not ${value}.`,
    );
  }
  return ttl;
}

function readListen(args: readonly string[]): Listen {
  const [flag, value, ...rest] = args;
  if (flag === "--stdio" && value === undefined) return { kind: "stdio" };
  if (flag === "--http" && value !== undefined && rest.length === 0) {
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ConfigError(
        `--http takes a port from 1 to 65535, not ${value}.`,
      );
    }
    return { kind: "http", port };
  }
  throw new ConfigError(USAGE);
}

function readTools(
  env: Readonly<Record<string, string | undefined>>,
): readonly ToolName[] {
  const list = env["MAILER_TOOLS"];
  if (list === undefined || list.trim() === "") return TOOL_NAMES;
  const names = list.split(",").map((name) => name.trim());
  const tools: ToolName[] = [];
  for (const name of names) {
    if (!isToolName(name)) {
      throw new ConfigError(
        `MAILER_TOOLS names an unknown tool "${name}": use ${TOOL_NAMES.join(", ")}.`,
      );
    }
    if (!tools.includes(name)) tools.push(name);
  }
  return tools;
}
