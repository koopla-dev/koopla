/**
 * What both commands read: koopla-shortcuts.json, the shortcuts on this Mac
 * and the koopla.json beside it (ADR-0039 §3).
 *
 * @module
 */
import { parseConfig, type ActionConfig, type Config } from "./config.js";
import { BridgeError, BridgeErrors } from "./errors.js";
import type { Files } from "./files.js";
import { firstVersion, type Manifest } from "./manifest.js";
import type { Shortcut } from "./shortcuts.js";

/**
 * Reads the config.
 *
 * @throws {BridgeError} `config_invalid`.
 */
export async function readConfig(
  files: Files,
  configPath: string,
): Promise<Config> {
  const text = await files.read(configPath);
  if (text === undefined) {
    throw new BridgeError(
      "config_invalid",
      `${configPath} doesn't exist. Write it first: it lists the actions to expose.`,
    );
  }
  return parseConfig(text, configPath);
}

/** The koopla.json on disk. */
export interface Contract {
  /** The file's content, or undefined when there is none. */
  readonly manifest: Manifest | undefined;
  /** Its version, or the first one for a file that isn't there. */
  readonly version: string;
}

/** Reads koopla.json. A file that isn't a manifest counts as none. */
export async function readContract(files: Files): Promise<Contract> {
  const text = await files.read("koopla.json");
  let parsed: unknown;
  try {
    parsed = text === undefined ? undefined : JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { manifest: undefined, version: firstVersion };
  }
  const manifest = parsed as Manifest;
  const version = manifest["version"];
  return {
    manifest,
    version: typeof version === "string" ? version : firstVersion,
  };
}

/**
 * Finds an action's shortcut among the ones on this Mac, by name.
 *
 * @throws {BridgeError} `shortcut_missing`.
 */
export function findShortcut(
  name: string,
  action: ActionConfig,
  listed: readonly Shortcut[],
  configPath: string,
): Shortcut {
  const shortcut = listed.find((s) => s.name === action.shortcut);
  if (shortcut === undefined) {
    throw new BridgeError(
      "shortcut_missing",
      `there is no shortcut named ${JSON.stringify(action.shortcut)} on this Mac. Use a name exactly as \`shortcuts list\` prints it, or fix ${configPath}.`,
      name,
    );
  }
  return shortcut;
}

/**
 * Checks that each action's shortcut is on this Mac.
 *
 * @throws {BridgeErrors} `shortcut_missing` for every one that isn't.
 */
export function requireShortcuts(
  config: Config,
  listed: readonly Shortcut[],
  configPath: string,
): void {
  const missing = Object.entries(config.actions).flatMap(([name, action]) => {
    try {
      findShortcut(name, action, listed, configPath);
      return [];
    } catch (error) {
      return error instanceof BridgeError ? [error] : [];
    }
  });
  if (missing.length > 0) {
    throw new BridgeErrors(missing);
  }
}

/**
 * @throws {BridgeError} `platform_unsupported` on anything but macOS.
 */
export function requireMac(platform: string, command: string): void {
  if (platform !== "darwin") {
    throw new BridgeError(
      "platform_unsupported",
      `koopla-shortcuts ${command} needs macOS: this is ${platform}. Shortcuts is how it reaches the apps on a Mac.`,
    );
  }
}
