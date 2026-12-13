/**
 * `koopla-shortcuts generate`: the config and this Mac's shortcuts →
 * koopla.json (ADR-0039 §3).
 *
 * @module
 */
import { BridgeError, BridgeErrors } from "./errors.js";
import type { Files } from "./files.js";
import { buildManifest, canonical, differences } from "./manifest.js";
import type { Shortcut, Shortcuts } from "./shortcuts.js";
import {
  readConfig,
  readContract,
  requireMac,
  requireShortcuts,
} from "./source.js";

export interface GenerateOptions {
  readonly files: Files;
  readonly shortcuts: Shortcuts;
  /** `process.platform`: only `darwin` has Shortcuts. */
  readonly platform: string;
  /** The path of koopla-shortcuts.json, relative to `files`. */
  readonly configPath: string;
  /** Write nothing, and fail when koopla.json would change. */
  readonly check: boolean;
  /** Where the lines a person reads go. */
  readonly out: (line: string) => void;
}

/**
 * Writes koopla.json, or with `check` only checks it. `version` stays as it
 * is: the first run writes 0.1.0, and a later run that changes the contract
 * warns until a person bumps it (ADR-0014 §5).
 *
 * @throws {BridgeErrors} when a shortcut is missing or the manifest breaks the spec.
 * @throws {BridgeError} `platform_unsupported`, `config_invalid`,
 *   `actions_missing`, or with `check` `koopla_json_stale`.
 */
export async function generate(options: GenerateOptions): Promise<void> {
  const { files, out, configPath } = options;
  requireMac(options.platform, "generate");
  const config = await readConfig(files, configPath);
  const listed = await options.shortcuts.list();
  if (Object.keys(config.actions).length === 0) {
    throw new BridgeError("actions_missing", suggest(listed, configPath));
  }
  requireShortcuts(config, listed, configPath);

  const contract = await readContract(files);
  const built = buildManifest(config, contract.version);
  if (!built.ok) {
    throw new BridgeErrors(built.errors);
  }
  const { manifest } = built;
  const previous = contract.manifest;
  const same =
    previous !== undefined && canonical(manifest) === canonical(previous);
  const names = Object.keys(config.actions).sort();
  const described = `${config.app} ${contract.version}, ${plural(names.length, "action")} from ${configPath}`;

  if (options.check) {
    if (!same) {
      throw new BridgeError(
        "koopla_json_stale",
        previous === undefined
          ? "koopla.json doesn't exist. Run koopla-shortcuts generate."
          : `koopla.json is out of date with ${configPath}: ${differences(manifest, previous).join(", ")} changed. Run koopla-shortcuts generate.`,
      );
    }
    out(`✓ koopla.json is up to date: ${described}`);
  } else if (same) {
    out(`✓ koopla.json is up to date: ${described}`);
  } else {
    await files.write("koopla.json", `${JSON.stringify(manifest, null, 2)}\n`);
    if (previous !== undefined) {
      out(
        `! koopla.json changed but version is still ${contract.version}. If a hub already has ${contract.version}, bump it (major if callers break; koopla test tells you).`,
      );
    }
    out(`✓ Wrote koopla.json: ${described}`);
  }

  const width = Math.max(...names.map((n) => n.length));
  for (const name of names) {
    out(`  ${name.padEnd(width)}  ${config.actions[name]?.shortcut ?? ""}`);
  }
}

function suggest(listed: readonly Shortcut[], configPath: string): string {
  const lines = listed.map(
    (s) => `  ${(actionName(s.name) ?? "(write a name)").padEnd(32)}${s.name}`,
  );
  return [
    `${configPath} lists no actions. Add the shortcuts to expose under "actions", for example:`,
    ...(lines.length === 0 ? ["  (this Mac has no shortcuts)"] : lines),
  ].join("\n");
}

/** Writes a name in snake_case (ADR-0025 §3.1), or undefined when it isn't one. */
export function actionName(text: string): string | undefined {
  const name = text
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  return /^[a-z]/.test(name) && name.length <= 64 ? name : undefined;
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}
