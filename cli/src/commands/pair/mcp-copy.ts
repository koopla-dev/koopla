// What pair --mcp says, built from facts (spec cli-pair §9). mcp.ts decides
// when; this file decides the words.
import type { ManifestSummary, McpSync } from "@koopla/spec/types";
import { count, t, type Text, type Warning } from "../../kit/index.js";
import type { BearerProblem } from "./bearer.js";
import { APP_ID_ADVICE } from "./errors.js";

/** The header (§9.1): the app id isn't known yet when it prints. */
export const MCP_HEADER: Text = t.subject("Pair an MCP server with a hub");

/** "App id"'s hint (§9.1): where its default came from, or what it takes. */
export function appHint(
  flag: boolean,
  suggested: string | undefined,
  server: string,
): string {
  if (flag) return "from --app";
  if (suggested !== undefined) return `from ${new URL(server).hostname}`;
  return "lowercase letters, digits and hyphens";
}

/** Why a typed app id isn't one (§9.1): "isn't an app id · use…". */
export function appReason(): Text {
  return ["isn't an app id", t.detail(APP_ID_ADVICE)];
}

/**
 * The published line (§9.1): "Published mailer@1.0.0  2 actions from 3
 * tools", or "Already published …" when the tools give the current version.
 */
export function publishedLine(
  app: string,
  manifest: ManifestSummary,
  sync: McpSync,
): { readonly text: Text; readonly details: string[] } {
  return {
    text: [
      sync.outcome === "published" ? "Published " : "Already published ",
      t.subject(`${app}@${manifest.version}`),
    ],
    details: [
      `${count(manifest.actions, "action")} from ${count(sync.tools, "tool")}`,
    ],
  };
}

/** W-MCP-TOOL-SKIPPED (§9.2): a tool that isn't an action, and the hub's why. */
export function skippedWarning(skip: McpSync["skipped"][number]): Warning {
  return {
    code: "W-MCP-TOOL-SKIPPED",
    message: [t.subject(skip.tool), " isn't an action"],
    items: [skip.message],
    fix: skippedFix(1),
    details: { tool: skip.tool, skip: skip.code, reason: skip.message },
  };
}

/** The one fix line under the skipped tools (§9.2). */
export function skippedFix(n: number): Text {
  return n === 1
    ? "Rules can't call it. Fix it on the server, and the next sync adds it."
    : "Rules can't call them. Fix them on the server, and the next sync adds them.";
}

/** W-MCP-PATTERN-DROPPED (§9.2): where, and the checker's why. */
export function relaxedWarning(relaxed: McpSync["relaxed"][number]): Warning {
  return {
    code: "W-MCP-PATTERN-DROPPED",
    message: [t.subject(relaxed.tool), " has a pattern the hub can't check"],
    items: [relaxed.at, relaxed.message],
    fix: relaxedFix(1),
    at: relaxed.at,
    details: { tool: relaxed.tool, reason: relaxed.message },
  };
}

/** The one fix line under the dropped patterns (§9.2). */
export function relaxedFix(n: number): Text {
  return n === 1
    ? "The server still checks it. A portable pattern lets the hub check it too."
    : "The server still checks them. Portable patterns let the hub check them too.";
}

/** The closing hint (§9.1): the hub syncs the tools from now on. */
export function mcpClosing(app: string): Text {
  return `The hub checks ${app}'s tools every 30 seconds and publishes each change.`;
}

/**
 * The server as the bearer token's copy names it (§9.7.1): its host when
 * it's https://, its whole origin otherwise, as §2.1 writes addresses.
 */
export function serverHost(server: string): string {
  const url = new URL(server);
  return url.protocol === "https:" ? url.host : url.origin;
}

/** The aside before the prompt (§9.7.1): why it asks, and that it's free. */
export function bearerAside(server: string): Text {
  return [
    t.subject(serverHost(server)),
    " needs a bearer token. The code isn't spent.",
  ];
}

/** The secret prompt (§9.7.1). */
export const BEARER_PROMPT = {
  message: "Bearer token",
  hint: "nothing shows as you type",
} as const;

/** Why a typed token isn't one, asked again in place (§9.7.2). */
export function bearerReason(problem: BearerProblem): Text {
  switch (problem) {
    case "empty":
      return ["No token given", t.detail("paste it, or press Ctrl-C to stop")];
    case "prefixed":
      return ['That has "Bearer " in front', t.detail("paste the token alone")];
    case "invalid":
      return [
        "That isn't a bearer token",
        t.detail("it has spaces or characters a header can't carry"),
      ];
    case "too_long":
      return [
        "That's too long for a bearer token",
        t.detail("it can be up to 4,096 characters"),
      ];
  }
}

/** The server refused the token the hub sent, asked again in place (§9.7.2). */
export function refusedReason(server: string): Text {
  return [
    t.subject(serverHost(server)),
    " refused that token",
    t.detail("check it and paste it again"),
  ];
}

/** The paired block's credential row (§9.7.1): never the token itself. */
export const CREDENTIAL_ROW: Text = [
  "bearer token",
  t.detail("sealed by the hub"),
];
