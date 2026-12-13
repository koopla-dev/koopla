// What the token table says about an MCP server's bearer token, and the
// checks before one is sent (design/specs/dashboard-settings-server-credential.md,
// ADR-0030 §7, §9). The words live here, so the line, the panel and the live
// region can't disagree.
import type { McpSync, ServerCredential } from "@koopla/spec/types";
import type { ReactNode } from "react";
import { ApiError, NetworkError } from "../../api/errors.js";

/** BearerToken's longest value (ADR-0030 §7). */
const BEARER_MAX = 4096;

/**
 * An origin as the CLI shows an address (cli-pair.md §2.1): without its
 * scheme when it is https://, in full otherwise (credential spec §2).
 */
export function hostOf(origin: string): string {
  return origin.startsWith("https://")
    ? origin.slice("https://".length)
    : origin;
}

/** The origin of an app's url, or undefined when it has none. */
export function originOf(url: string): string | undefined {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * Why a value can't be a BearerToken, or undefined when it can (spec §3.2).
 * The value is already trimmed. No message repeats it.
 */
export function bearerProblem(value: string): string | undefined {
  if (value === "") return "Paste the bearer token first.";
  if (/^bearer\s/i.test(value))
    return 'Paste the token alone, without "Bearer " in front.';
  if (!/^[!-~]+$/.test(value))
    return "That isn't a bearer token: it has spaces or characters a header can't carry.";
  if (value.length > BEARER_MAX)
    return "That's longer than a bearer token can be (4,096 characters).";
  return undefined;
}

const count = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;

/** What the server listed (spec §3.4): "The server listed 3 tools, …". */
export function listedSentence(sync: McpSync): string {
  const tools = count(sync.tools, "tool", "tools");
  return sync.outcome === "unchanged"
    ? `The server listed its ${tools}, with no change.`
    : `The server listed ${tools}, published as ${sync.app}@${sync.version}.`;
}

/** The rules the sync paused, as a sentence (spec §3.4). */
export function pausedSentence(app: string, paused: number): string {
  return paused === 1
    ? `That version paused 1 rule that calls ${app}, and its events are held until it's fixed.`
    : `That version paused ${String(paused)} rules that call ${app}, and their events are held until they're fixed.`;
}

/** What the live region says once a bearer token is saved (spec §3.4). */
export function savedAnnouncement(app: string, sync: McpSync): string {
  const paused = sync.rules.paused.length;
  return [
    `Bearer token for ${app} saved.`,
    listedSentence(sync),
    ...(paused > 0 ? [pausedSentence(app, paused)] : []),
  ].join(" ");
}

/** The hub's text as one sentence: its own final full stop, then one. */
const sentence = (text: string) => `${text.trim().replace(/\.$/, "")}.`;

/** Queries a failed save refetches. */
type Refetch = readonly ("tokens" | "apps")[];

/** What a failed save does (spec §3.5). */
export type SaveFailure =
  /** 401: the shell signs out, as for every request. */
  | { kind: "signedOut" }
  /** 404: the token is gone; the panel closes. */
  | { kind: "gone" }
  | {
      kind: "message";
      message: ReactNode;
      /** Queries to refetch: a lost answer may have stored it. */
      refetch: Refetch;
    };

interface FailureContext {
  app: string;
  /** The app's current host, as hostOf writes it; undefined when unknown. */
  host: string | undefined;
  /** The kind of credential stored now, which stays; undefined for none. */
  stored: ServerCredential["kind"] | undefined;
}

/**
 * How a failed save ends (spec §3.5, §8.2): nothing was stored, and what
 * is stored now stays.
 */
export function saveEnding(stored: ServerCredential["kind"] | undefined) {
  switch (stored) {
    case undefined:
      return "Nothing was stored.";
    case "bearer":
      return "Nothing was stored, and the current token stays.";
    case "oauth":
      return "Nothing was stored, and the current sign-in stays.";
  }
}

/**
 * The error line for a failed save (spec §3.5). The problem's reason, not
 * its detail, picks the row (ADR-0030 §6). Hub text is rendered as text.
 */
export function saveFailure(
  err: Error,
  { app, host, stored }: FailureContext,
): SaveFailure {
  const ending = saveEnding(stored);
  const at =
    host === undefined ? (
      "the server"
    ) : (
      <bdi className="font-semibold">{host}</bdi>
    );
  const message = (text: ReactNode, refetch: Refetch = []) =>
    ({ kind: "message", message: text, refetch }) as const;

  if (err instanceof NetworkError)
    return message("Couldn't reach the hub. Try again.", ["tokens"]);
  if (!(err instanceof ApiError))
    // A 2xx the dashboard can't read: it may have been stored.
    return message(`Couldn't save the token: ${sentence(err.message)}`, [
      "tokens",
    ]);
  if (err.status === 401) return { kind: "signedOut" };
  const detail = err.problem?.detail ?? err.message;
  switch (err.code) {
    case "token_not_found":
      return { kind: "gone" };
    case "not_serving_token":
      return message(
        `This token no longer calls ${app}: the server was paired again or changed. ${ending}`,
        ["tokens", "apps"],
      );
    case "server_credential_invalid":
      return message(
        `The hub didn't accept this token: ${sentence(detail)} ${ending}`,
      );
    case "mcp_unreachable": {
      const reason = err.problem?.reason;
      if (reason === "authorization" || reason === "authorization_refused")
        return message(
          <>
            {host === undefined ? "The server" : at} refused this token. Check
            it with whoever runs the server. {ending}
          </>,
        );
      return message(
        <>
          The hub couldn't reach {at}: {sentence(detail)} {ending}
        </>,
      );
    }
    default:
      return message(
        `Couldn't save the token: ${sentence(err.message)} ${ending}`,
      );
  }
}
