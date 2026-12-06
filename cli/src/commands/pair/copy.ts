// What pair says, built from facts (spec cli-pair). The session in index.ts
// decides when; this file decides the words.
import { checkHubAPI } from "@koopla/spec/validate";
import { count, t, type Text, type Warning } from "../../kit/index.js";
import {
  hostOf,
  shortAddress,
  type AddressProblem,
  type Candidate,
} from "../../hub/index.js";
import type { EnvPlan, Replaced } from "./env-file.js";
import type { GitignorePlan } from "./gitignore.js";

export const CODE_SAMPLE = "KPL-7Q4-M2X";

/** The header: "Pair shop with a hub", the word and the app bold (§1). */
export function header(app: string): Text {
  return [t.subject("Pair"), " ", t.subject(app), " with a hub"];
}

/** "Hub address"'s hint, per source (§2.1). */
export function hubHint(candidate: Candidate): string {
  const found = `found one running on ${shortAddress(candidate.hub)}`;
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

/** Why an address isn't one (§5): "isn't a hub address · use http://…". */
export function addressReason(problem: AddressProblem): Text {
  const scheme = "use http:// or https://";
  const advice: Record<AddressProblem, string> = {
    malformed: scheme,
    scheme,
    credentials: `${scheme}, with no user name or password`,
    query: `${scheme}, with no query`,
    fragment: `${scheme}, with no fragment`,
  };
  return ["isn't a hub address", t.detail(advice[problem])];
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

/** Why a code isn't one, checked against the spec's pattern, or undefined. */
export function codeReason(value: string): Text | undefined {
  return checkHubAPI("PairingCodeText", normaliseCode(value)).length === 0
    ? undefined
    : ["isn't a pairing code", t.detail(`codes look like ${CODE_SAMPLE}`)];
}

/** W-PLAIN-HTTP (§2.3). */
export function plainHttpWarning(hub: string): Warning {
  return {
    code: "W-PLAIN-HTTP",
    message: "The token will cross the network unencrypted",
    context: [`plain HTTP to ${hostOf(hub)}`],
    fix: "Fine on a network you trust. Otherwise serve the hub over HTTPS first.",
    details: { hub },
  };
}

/** The rules line (§1, §3). */
export function rulesLine(
  app: string,
  version: string,
  using: number,
  broken: number,
): { readonly ok: boolean; readonly text: Text; readonly details: string[] } {
  if (using === 0)
    return { ok: true, text: `No rules use ${app} yet`, details: [] };
  const text: Text = [
    t.subject(String(using)),
    using === 1 ? ` rule uses ${app}` : ` rules use ${app}`,
  ];
  if (broken === 0)
    return {
      ok: true,
      text,
      details: [using === 1 ? "compatible" : "all compatible"],
    };
  return {
    ok: false,
    text,
    details: [
      `${String(broken)} ${broken === 1 ? "breaks" : "break"} with ${version}`,
    ],
  };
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
