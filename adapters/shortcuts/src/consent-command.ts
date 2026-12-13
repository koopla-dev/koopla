/**
 * `koopla-shortcuts consent`: what the person at the Mac has decided, and
 * deciding from the terminal (ADR-0039 §5.4).
 *
 * @module
 */
import type { Config } from "./config.js";
import type { ConsentStore } from "./consent.js";
import { UsageError } from "./errors.js";
import { hostOf } from "./gate.js";
import type { Shortcuts } from "./shortcuts.js";
import { findShortcut, requireMac } from "./source.js";

export type ConsentAction = "list" | "allow" | "deny" | "revoke";

export interface ConsentOptions {
  readonly command: ConsentAction;
  /** The rule and the action, for `allow`, `deny` and `revoke`. */
  readonly rule?: string;
  readonly action?: string;
  readonly config: Config;
  readonly configPath: string;
  readonly store: ConsentStore;
  readonly shortcuts: Shortcuts;
  /** `process.platform`: `allow` and `deny` need Shortcuts to name the shortcut. */
  readonly platform: string;
  /** The hub's URL as `KOOPLA_HUB` gives it. */
  readonly hub: string;
  readonly out: (line: string) => void;
}

/**
 * @throws {UsageError} for a rule or action missing, or an action the config
 *   doesn't list.
 * @throws {BridgeError} `platform_unsupported`, `consent_invalid`.
 * @throws {BridgeErrors} `shortcut_missing`.
 */
export async function consent(options: ConsentOptions): Promise<void> {
  const { command, store, config, hub, out } = options;
  if (command === "list") {
    const entries = (await store.entries()).filter(
      (entry) => entry.app === config.app,
    );
    if (entries.length === 0) {
      out(
        `No decisions for ${config.app} on this Mac yet. A rule asks the first time it acts here.`,
      );
      return;
    }
    for (const e of entries) {
      out(
        `${e.decision === "allow" ? "✓ allow" : "✕ deny "}  ${e.rule}  ${e.action}  ${e.name ?? e.shortcut}  ${hostOf(e.hub)}  ${e.decidedAt.slice(0, 16).replace("T", " ")} UTC, ${e.via}`,
      );
    }
    out("");
    out("To change a decision, run:");
    for (const verb of ["allow", "deny", "revoke"]) {
      out(`  koopla-shortcuts consent ${verb} <rule> <action>`);
    }
    return;
  }

  const { rule, action } = options;
  if (rule === undefined || action === undefined) {
    throw new UsageError(`consent ${command} needs a rule and an action`);
  }
  const configured = config.actions[action];
  if (configured === undefined) {
    throw new UsageError(
      `${options.configPath} has no action "${action}". It has: ${Object.keys(config.actions).sort().join(", ")}`,
    );
  }

  if (command === "revoke") {
    const removed = await store.revoke({ hub, app: config.app, rule, action });
    out(
      removed === 0
        ? `! No decision for rule ${rule} and ${action} on this Mac.`
        : `✓ Revoked. Rule ${rule} asks again the next time it runs ${action}.`,
    );
    return;
  }

  requireMac(options.platform, `consent ${command}`);
  const shortcut = findShortcut(
    action,
    configured,
    await options.shortcuts.list(),
    options.configPath,
  );
  await store.record(
    { hub, app: config.app, rule, action, shortcut: shortcut.identifier },
    command,
    "terminal",
    shortcut.name,
  );
  out(
    command === "allow"
      ? `✓ Allowed. Rule ${rule} may run ${shortcut.name} (${action}) on this Mac.`
      : `✓ Denied. Rule ${rule} may not run ${shortcut.name} (${action}) on this Mac.`,
  );
}
