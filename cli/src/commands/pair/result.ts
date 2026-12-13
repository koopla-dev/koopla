// pair's --json result (ADR-0016 §8, ADR-0025 §7), for both forms.
import type { McpSync, Pairing, ServerCredential } from "@koopla/spec/types";
import type { JsonObject } from "../../kit/index.js";
import type { Result } from "../../router/index.js";
import { pausedJson } from "./errors.js";
import type { EnvPlan } from "./env-file.js";
import type { GitignorePlan } from "../shared/pairing-gitignore.js";

/** The --json result. Public API from P3. */
export type PairResult = Result & {
  readonly app: string;
  readonly version: string;
  readonly hub: { readonly url: string; readonly name: string };
  readonly published: { readonly actions: number; readonly events: number };
  readonly rules: {
    readonly using: number;
    readonly compatible: number;
    /** The rules the new version paused, as the hub reports them. */
    readonly paused: readonly JsonObject[];
  };
  readonly token: {
    readonly id: string;
    readonly prefix: string;
    readonly scopes: readonly string[];
  };
  /** null for an MCP server: no secret comes back, so no file is written. */
  readonly env_file: {
    readonly path: string;
    readonly change: EnvPlan["change"];
    readonly variables: readonly string[];
    readonly replaced: string | null;
  } | null;
  /** null for an MCP server, as env_file. */
  readonly gitignore: {
    readonly path: string;
    readonly change: GitignorePlan["change"];
  } | null;
  /** The MCP server's first sync, as the hub reports it; null for an app. */
  readonly mcp: {
    readonly url: string;
    readonly outcome: McpSync["outcome"];
    /** The version current before, or null for the app's first. */
    readonly previous: string | null;
    /** How many tools the server lists, kept or skipped. */
    readonly tools: number;
    readonly skipped: readonly {
      readonly tool: string;
      readonly code: string;
      readonly message: string;
    }[];
    readonly relaxed: readonly {
      readonly tool: string;
      readonly at: string;
      readonly message: string;
    }[];
    /**
     * The credential the hub stored for the server with this pairing, as
     * its token reports it: "bearer", "oauth" for a sign-in's grant, or
     * null for none. Never its value.
     */
    readonly credential: ServerCredential["kind"] | null;
  } | null;
  readonly dashboard: string;
};

/** The members both forms take from the hub's 201, in the result's order. */
export function pairedResult(
  app: string,
  hub: string,
  pairing: Pick<Pairing, "manifest" | "hub" | "rules" | "token">,
): Pick<
  PairResult,
  "app" | "version" | "hub" | "published" | "rules" | "token"
> {
  const { using, paused } = pairing.rules;
  return {
    app,
    version: pairing.manifest.version,
    hub: { url: hub, name: pairing.hub.name },
    published: {
      actions: pairing.manifest.actions,
      events: pairing.manifest.events,
    },
    rules: {
      using,
      compatible: using - paused.length,
      paused: paused.map(pausedJson),
    },
    token: {
      id: pairing.token.id,
      prefix: pairing.token.prefix,
      scopes: pairing.token.scopes,
    },
  };
}

/**
 * PairResult's mcp, from the sync the pairing ran and the credential its
 * token holds.
 */
export function mcpResult(
  url: string,
  sync: McpSync,
  credential: ServerCredential | null,
): NonNullable<PairResult["mcp"]> {
  return {
    url,
    outcome: sync.outcome,
    previous: sync.previous,
    tools: sync.tools,
    skipped: sync.skipped.map(({ tool, code, message }) => ({
      tool,
      code,
      message,
    })),
    relaxed: sync.relaxed.map(({ tool, at, message }) => ({
      tool,
      at,
      message,
    })),
    credential: credential?.kind ?? null,
  };
}
