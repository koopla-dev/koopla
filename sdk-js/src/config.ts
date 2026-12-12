/**
 * Options and environment variables → the app's settings (ADR-0011 §3).
 * Pure: the caller passes the environment in.
 *
 * @module
 */
import { ConfigError } from "./errors.js";

/** Where the SDK logs. console by default. */
export interface Logger {
  warn(message: string, details?: object): void;
  error(message: string, details?: object): void;
}

export interface KooplaOptions {
  /** The app id: koopla.json's "app". */
  readonly name: string;
  /** The parsed koopla.json. Default: ./koopla.json, read on connect. */
  readonly manifest?: unknown;
  /** The hub's URL. Default: KOOPLA_HUB, then http://localhost:7400. */
  readonly hub?: string;
  /** The app's token. Default: KOOPLA_TOKEN. */
  readonly token?: string;
  /**
   * Where the hub calls the app. Default: KOOPLA_APP_URL. Replaces
   * transport.url. A websocket app has no URL, so it ignores it with a
   * warning.
   */
  readonly url?: string;
  /** Default: console. */
  readonly logger?: Logger;
}

/** The address the Docs and "koopla pair" artboards use. */
export const defaultHub = "http://localhost:7400";

export type Environment = Readonly<Record<string, string | undefined>>;

/** The settings, before connect() checks them. */
export interface Config {
  readonly name: string;
  readonly manifest: unknown;
  readonly hub: string;
  /** Whether hub is the default, so an unreachable hub can name KOOPLA_HUB. */
  readonly hubFromDefault: boolean;
  readonly token: string | undefined;
  readonly url: string | undefined;
  readonly logger: Logger;
}

/**
 * Reads each setting from its option, then its environment variable, then
 * its default. An empty variable counts as unset. It never throws.
 */
export function readConfig(
  options: KooplaOptions,
  env: Environment | undefined,
): Config {
  const fromEnv = (name: string): string | undefined => {
    const value = env?.[name];
    return value === "" ? undefined : value;
  };
  const hub = options.hub ?? fromEnv("KOOPLA_HUB");
  return {
    name: options.name,
    manifest: options.manifest,
    hub: hub ?? defaultHub,
    hubFromDefault: hub === undefined,
    token: options.token ?? fromEnv("KOOPLA_TOKEN"),
    url: options.url ?? fromEnv("KOOPLA_APP_URL"),
    logger: options.logger ?? console,
  };
}

/** The settings connect() needs, checked. */
export interface Connectable {
  readonly hub: URL;
  readonly token: string;
}

/**
 * Checks the settings connect() needs. The app's URL is checked on its own,
 * by checkAppURL, once koopla.json says the app has one.
 *
 * @throws {ConfigError} for a missing token, or a hub URL that isn't an
 *   absolute http: or https: URL.
 */
export function checkConfig(config: Config): Connectable {
  if (config.token === undefined || config.token === "") {
    throw new ConfigError(
      "token",
      "No token: set KOOPLA_TOKEN, which koopla pair saves to .env.local, or pass token.",
    );
  }
  const hub = httpURL(config.hub, "hub", "KOOPLA_HUB");
  return { hub, token: config.token };
}

/**
 * Checks an http app's URL, when one is set.
 *
 * @throws {ConfigError} for a URL that isn't an absolute http: or https: URL.
 */
export function checkAppURL(url: string | undefined): string | undefined {
  if (url !== undefined) {
    httpURL(url, "url", "KOOPLA_APP_URL");
  }
  return url;
}

function httpURL(text: string, setting: "hub" | "url", variable: string): URL {
  let url: URL | undefined;
  try {
    url = new URL(text);
  } catch {
    url = undefined;
  }
  if (url?.protocol !== "http:" && url?.protocol !== "https:") {
    throw new ConfigError(
      setting,
      `${variable} is "${text}", which isn't an absolute http: or https: URL.`,
    );
  }
  return url;
}
