// The words of a rule check failure (spec cli-rules §6, §7): where a hub
// problem points in the rules sent, read from its rule, and what a file
// the parser can't read says. rules apply words them as E-RULES-INVALID and
// E-RULE-SYNTAX, and koopla dev as a file that didn't load (ADR-0036 §7).
import type { Unreadable } from "../../rules/index.js";

const RULE_AT = /^\/rules\/(\d+)\/rule(\/.*)?$/u;

/** A hub problem's pointer, split: which rule sent, and where in it. */
export interface InRule {
  /** The rule's index in the request's rules. */
  readonly index: number;
  /** The pointer into that rule: "" for the rule itself. */
  readonly at: string;
}

/**
 * Where a pointer of the hub's into the request lands: /rules/3/rule/map/billTo
 * is /map/billTo in the request's fourth rule. Undefined for a pointer that
 * isn't into one rule.
 */
export function inRule(at: string): InRule | undefined {
  const match = RULE_AT.exec(at);
  return match === null
    ? undefined
    : { index: Number(match[1]), at: match[2] ?? "" };
}

/**
 * A pointer of the hub's into the request, read from its rule:
 * /rules/3/rule/map/billTo is /map/billTo. Any other stays as it is.
 */
export function ruleAt(at: string): string {
  const relative = inRule(at)?.at ?? at;
  return relative === "" ? "/" : relative;
}

/** What a file the parser can't read says after its line and column (§7). */
export function unreadableMessage(file: Unreadable): string {
  return file.kind === "syntax"
    ? cleaned(file.message)
    : `holds ${String(file.count)} rules, and a rule file holds one`;
}

/** The parser's words after a location: first letter lower case, no period. */
function cleaned(message: string): string {
  const line = message.split("\n")[0]?.trim().replace(/\.$/u, "") ?? "";
  return line.charAt(0).toLowerCase() + line.slice(1);
}
