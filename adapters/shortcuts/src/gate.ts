/**
 * The consent gate: one call, the decisions and the dialog → run, wait or
 * refuse (ADR-0039 §5.2). It never decides anything itself.
 *
 * @module
 */
import { ConsentStore, type ConsentKey } from "./consent.js";
import { BridgeError } from "./errors.js";
import { consentCommand, type Prompter } from "./prompt.js";
import type { Shortcut } from "./shortcuts.js";

/** What the gate says to do with a call. */
export type Verdict = "run" | "pending" | "denied";

export interface GateOptions {
  /** The hub's URL as `KOOPLA_HUB` gives it. */
  readonly hub: string;
  readonly app: string;
  readonly store: ConsentStore;
  readonly prompter: Prompter;
  /** Where the lines a person reads go. */
  readonly out: (line: string) => void;
}

export interface GateRequest {
  /** The rule that made the call. None: nothing a person could have agreed to. */
  readonly rule: string | undefined;
  readonly action: string;
  readonly shortcut: Shortcut;
}

export class Gate {
  /** The keys whose dialog is open. */
  private readonly open = new Set<string>();

  constructor(private readonly options: GateOptions) {}

  /**
   * Looks the call up. With no decision it opens a dialog, unless one is
   * already open for the key, and answers `pending` without waiting for it:
   * nothing has run, so the hub's retry is safe.
   */
  async check(request: GateRequest): Promise<Verdict> {
    const { rule, action, shortcut } = request;
    if (rule === undefined) {
      return "denied";
    }
    const { hub, app, store, out } = this.options;
    const key: ConsentKey = {
      hub,
      app,
      rule,
      action,
      shortcut: shortcut.identifier,
    };
    let decision;
    try {
      decision = await store.lookup(key);
    } catch (error) {
      if (error instanceof BridgeError) {
        out(`! ${error.message}`);
        return "pending";
      }
      throw error;
    }
    if (decision === "allow") return "run";
    if (decision === "deny") return "denied";

    const id = JSON.stringify(key);
    if (!this.open.has(id)) {
      this.open.add(id);
      void this.ask(key, id, shortcut.name);
    }
    return "pending";
  }

  private async ask(key: ConsentKey, id: string, name: string): Promise<void> {
    const { store, prompter, out } = this.options;
    const allowCommand = `koopla-shortcuts consent allow ${key.rule} ${key.action}`;
    try {
      const answer = await prompter.ask({
        rule: key.rule,
        host: hostOf(key.hub),
        shortcut: name,
        command: consentCommand,
      });
      if (answer === "allow" || answer === "deny") {
        await store.record(key, answer, "dialog", name);
      } else if (answer === "timeout") {
        out(
          `! Nobody answered about rule ${key.rule}. It asks again on its next call.`,
        );
      } else {
        out(
          `! Can't ask about rule ${key.rule} on this Mac. Run ${allowCommand} to allow it.`,
        );
      }
    } catch (error) {
      out(`✕ ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.open.delete(id);
    }
  }
}

/** The hub's host and port, or the text itself when it isn't a URL. */
export function hostOf(hub: string): string {
  try {
    return new URL(hub).host;
  } catch {
    return hub;
  }
}
