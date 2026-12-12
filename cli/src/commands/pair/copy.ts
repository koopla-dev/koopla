// What pair says, built from facts (spec cli-pair). The session in index.ts
// decides when; this file decides the words.
import type { CompatFinding } from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import {
  BadArgumentError,
  count,
  t,
  type Span,
  type Text,
  type Warning,
} from "../../kit/index.js";
import {
  addressAdvice,
  hostOf,
  shortAddress,
  type AddressProblem,
  type Candidate,
} from "../../hub/index.js";
import type { EnvPlan, Replaced } from "./env-file.js";
import type { GitignorePlan } from "../shared/pairing-gitignore.js";

export const CODE_SAMPLE = "KPL-7Q4-M2X";

/** The header: "Pair shop with a hub", the whole line bold (§1). */
export function header(app: string): Text {
  return t.subject(`Pair ${app} with a hub`);
}

/**
 * "Hub address"'s hint, per source (§2.1). daemon: the hub is the local
 * daemon (ADR-0032 §7).
 */
export function hubHint(candidate: Candidate, daemon = false): string {
  const found = daemon
    ? `found the local hub on ${shortAddress(candidate.hub)}`
    : `found one running on ${shortAddress(candidate.hub)}`;
  switch (candidate.source) {
    case "default":
    case "answer":
      return found;
    case "env":
      return `${found}, from KOOPLA_HUB`;
    case "env_file":
      return `${found}, from .env.local`;
    case "flag":
      return "from --hub";
  }
}

/** Why a typed address isn't one (§5): "isn't a hub address · use http://…". */
export function addressReason(problem: AddressProblem): Text {
  return ["isn't a hub address", t.detail(addressAdvice(problem))];
}

/**
 * A code in its canonical form: upper case, spaces and hyphens dropped, KPL
 * optional (ADR-0016 §4). Anything that can't be one comes back trimmed.
 */
export function normaliseCode(value: string): string {
  let text = value.toUpperCase().replace(/[\s-]/gu, "");
  if (text.length === 9 && text.startsWith("KPL")) text = text.slice(3);
  return text.length === 6
    ? `KPL-${text.slice(0, 3)}-${text.slice(3)}`
    : value.trim();
}

/** Whether a value is a pairing code once normalised (the spec's pattern). */
export function isPairingCode(value: string): boolean {
  return checkHubAPI("PairingCodeText", normaliseCode(value)).length === 0;
}

/** Why a typed code isn't one (§5): "isn't a pairing code · codes look…". */
export function codeReason(): Text {
  return ["isn't a pairing code", t.detail(CODE_ADVICE)];
}

/** A --code that isn't one (§5): the value in the headline. */
export function badCode(value: string): BadArgumentError {
  return new BadArgumentError(
    "--code",
    [value, " isn't a pairing code"],
    "pair",
    sentence(CODE_ADVICE),
  );
}

const CODE_ADVICE = `codes look like ${CODE_SAMPLE}`;

/** Advice as a sentence: "Codes look like KPL-7Q4-M2X." */
function sentence(advice: string): string {
  return `${advice.charAt(0).toUpperCase()}${advice.slice(1)}.`;
}

/**
 * W-PLAIN-HTTP (§2.3, §9.7.4): the app's token coming back, or an MCP
 * server's bearer token going to the hub.
 */
export function plainHttpWarning(
  hub: string,
  token: "token" | "bearer token" = "token",
): Warning {
  return {
    code: "W-PLAIN-HTTP",
    message: `The ${token} will cross the network unencrypted`,
    context: [`plain HTTP to ${hostOf(hub)}`],
    fix: "Fine on a network you trust. Otherwise serve the hub over HTTPS first.",
    details: { hub },
  };
}

/** The rules line (§1, §3): paused counts the rules the version paused. */
export function rulesLine(
  app: string,
  version: string,
  using: number,
  paused: number,
): { readonly ok: boolean; readonly text: Text; readonly details: string[] } {
  if (using === 0)
    return { ok: true, text: `No rules use ${app} yet`, details: [] };
  const text: Text = [
    t.subject(String(using)),
    using === 1 ? ` rule uses ${app}` : ` rules use ${app}`,
  ];
  if (paused === 0)
    return {
      ok: true,
      text,
      details: [using === 1 ? "compatible" : "all compatible"],
    };
  return {
    ok: false,
    text,
    details: [`${String(paused)} paused by ${version}`],
  };
}

/**
 * What a finding changed, named as the rule meets it (§3): payload.total,
 * input.qty, or the whole event or action, event refund.created.
 */
export function findingField(finding: CompatFinding): string {
  const [kind, name, member] = finding.at
    .slice(1)
    .split("/")
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
  if (name === undefined) return finding.at;
  if (member === undefined)
    return `${kind === "events" ? "event" : "action"} ${name}`;
  return [member, ...finding.path].join(".");
}

/**
 * A finding's reason as the hub wrote it, with each "→" as the flowsTo
 * symbol, so plain mode prints "->" (OUTPUT.md §1): "number → string".
 */
export function findingReason(reason: string): (string | Span)[] {
  return reason
    .split("→")
    .flatMap((part, i) => (i === 0 ? [part] : [t.symbol("flowsTo"), part]))
    .filter((item) => item !== "");
}

/**
 * The map entries a rule uses a finding through (§3): "read by map.billTo"
 * for an event's field, "set by map.qty" for an action's. Undefined when it
 * uses it as a whole.
 */
export function findingUse(
  finding: CompatFinding,
  rule: string,
): string | undefined {
  const fields = finding.rules.find((r) => r.rule === rule)?.fields ?? [];
  if (fields.length === 0) return undefined;
  const verb = finding.at.endsWith("/input") ? "set by" : "read by";
  return `${verb} ${fields.map((f) => `map.${f}`).join(", ")}`;
}

/** "3 actions", "2 events". */
export function publishedDetails(actions: number, events: number): string[] {
  return [count(actions, "action"), count(events, "event")];
}

/** The token line's text and details (§4). */
export function tokenLine(
  file: string,
  env: EnvPlan,
  gitignore: GitignorePlan,
): { readonly text: Text; readonly details: string[] } {
  const verb =
    env.replaced.kind === "none" ? "token saved to " : "token replaced in ";
  return {
    text: [verb, t.subject(file)],
    details: [
      `as ${env.variables.join(" and ")}`,
      gitignore.change === "unchanged"
        ? "already in .gitignore"
        : gitignore.change === "created"
          ? "added to a new .gitignore"
          : "added to .gitignore",
    ],
  };
}

/** The aside under a replaced token, or undefined (§4). */
export function replacedAside(replaced: Replaced): Text | undefined {
  switch (replaced.kind) {
    case "none":
      return undefined;
    case "app-token":
      return [
        "The old token ",
        t.subject(replaced.prefix),
        " still works. Revoke it in Settings › Pairing.",
      ];
    case "other":
      return "The old KOOPLA_TOKEN wasn't an app token, so there's nothing to revoke.";
  }
}

/** W-ENV-SHADOWED for KOOPLA_TOKEN (§4.1). */
export function tokenShadowed(file: string): Warning {
  return {
    code: "W-ENV-SHADOWED",
    message: [
      t.subject("KOOPLA_TOKEN"),
      ` is also set in the environment, and wins over ${file}`,
    ],
    fix: [
      "The app will use that one, not the new token. Run ",
      t.command("unset KOOPLA_TOKEN"),
    ],
    details: { variable: "KOOPLA_TOKEN" },
  };
}

/** W-ENV-SHADOWED for a KOOPLA_HUB that points at another hub (§4.1). */
export function hubShadowed(value: string, hub: string): Warning {
  return {
    code: "W-ENV-SHADOWED",
    message: [
      t.subject("KOOPLA_HUB"),
      " in the environment points at ",
      t.link(value),
    ],
    fix: [
      `The app will connect there, not to ${shortAddress(hub)}. Run `,
      t.command("unset KOOPLA_HUB"),
    ],
    details: { variable: "KOOPLA_HUB", value },
  };
}

/** The closing hint (§1): the board's line once koopla dev exists. */
export function closing(devRegistered: boolean): Text {
  return devRegistered
    ? [
        "The SDK connects when your app starts. Run ",
        t.koopla("dev"),
        " to watch traffic.",
      ]
    : "The SDK connects when your app starts, so restart it if it's running.";
}

/**
 * Before "Pairing code" on the local daemon, when it refused its own token
 * file: why a code is asked after all (ADR-0032 §7).
 */
export function daemonTokenRefused(): Warning {
  return {
    code: "W-DAEMON-TOKEN-REFUSED",
    message: "The local hub didn't accept its operator-token file",
    fix: [
      "Run ",
      t.koopla("daemon", "start"),
      " to renew it, or enter a code from the dashboard",
    ],
  };
}

/** The first line after the exchange: the code someone gave, or the daemon's. */
export function codeLine(made: boolean): Text {
  return made ? "Made a code on the local hub" : "Code accepted";
}
