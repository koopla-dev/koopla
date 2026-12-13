/**
 * The Prompter port: asks the person at the Mac whether a rule may run a
 * shortcut (ADR-0039 §5.3). The real one runs a native dialog through
 * `osascript` with a fixed script, and every value reaches it in `argv`.
 *
 * @module
 */
import type { Exec } from "./exec.js";

/**
 * The command the dialog names for changing a decision later. It is one short
 * line, so the dialog never wraps it: it lists the decisions and the exact
 * commands to allow, deny or revoke one.
 */
export const consentCommand = "koopla-shortcuts consent";

/** What the dialog states. */
export interface Question {
  readonly rule: string;
  /** The hub's host, as the person knows it. */
  readonly host: string;
  /** The shortcut's name. */
  readonly shortcut: string;
  /** The command that leads to changing the decision later. */
  readonly command: string;
}

/**
 * What came of asking. `timeout` and `unavailable` record nothing, so the
 * next call asks again.
 */
export type Answer = "allow" | "deny" | "timeout" | "unavailable";

export interface Prompter {
  /** Never throws: a dialog that can't open is `unavailable`. */
  ask(question: Question): Promise<Answer>;
}

export const osascriptBinary = "/usr/bin/osascript";

/** How long the dialog waits for an answer, in seconds (ADR-0039 §5.2). */
export const dialogSeconds = 600;

/**
 * The script every dialog runs. It is one constant: a rule id, a shortcut
 * name or a host is never part of its text, only of `argv`, so none of them
 * can inject AppleScript.
 */
export const dialogScript = `on run argv
  set theRule to item 1 of argv
  set theHost to item 2 of argv
  set theShortcut to item 3 of argv
  set theCommand to item 4 of argv
  set theText to "Let the rule " & theRule & " run the shortcut " & theShortcut & " on this Mac?" & return & return & "The rule comes from the hub at " & theHost & ". It runs as you, with what the shortcut can reach." & return & return & "Koopla remembers your answer for this rule on this Mac. To change it later, run:" & return & theCommand
  try
    set theAnswer to display dialog theText with title "Koopla" with icon caution buttons {"Don't Allow", "Allow"} default button "Don't Allow" cancel button "Don't Allow" giving up after ${String(dialogSeconds)}
    if gave up of theAnswer then return "timeout"
    if button returned of theAnswer is "Allow" then return "allow"
    return "deny"
  on error number -128
    return "deny"
  end try
end run`;

/** The real prompter, over `/usr/bin/osascript`. */
export function osascriptPrompter(exec: Exec): Prompter {
  return {
    async ask(question) {
      try {
        const result = await exec(osascriptBinary, [
          "-e",
          dialogScript,
          "--",
          question.rule,
          question.host,
          question.shortcut,
          question.command,
        ]);
        if (result.code !== 0) {
          return "unavailable";
        }
        const text = result.stdout.trim();
        return text === "allow" || text === "deny" || text === "timeout"
          ? text
          : "unavailable";
      } catch {
        return "unavailable";
      }
    },
  };
}
