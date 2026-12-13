// What Settings says about an OAuth sign-in for an MCP server
// (dashboard-settings-server-credential.md §8, ADR-0034 §7, §13). The words
// live here, so the panel, its failures and the live region can't disagree.
// The page says "sign in"; "consent" is the API's word and never shows.
import type { Consent, ServerCredential } from "@koopla/spec/types";
import type { ReactNode } from "react";
import { ApiError, NetworkError } from "../../api/errors.js";
import { hostOf, originOf } from "./credential.js";

/** What a sign-in's words depend on. */
export interface SignInContext {
  app: string;
  /** The MCP server's current host, as hostOf writes it; undefined when unknown. */
  host: string | undefined;
  /** The credential stored when the panel opened. */
  stored: ServerCredential | null;
}

/** An authorization server's host, from its issuer (spec §8). */
export function issuerHost(issuer: string): string {
  return hostOf(originOf(issuer) ?? issuer);
}

/**
 * Whether the row offers a bearer token once the panel closes: every state
 * but needs_consent (spec §8.2, §8.3's note on "If it takes a bearer token").
 */
export function offersBearer(stored: ServerCredential | null): boolean {
  return stored?.kind !== "oauth" || stored.state !== "needs_consent";
}

/** What happened to the stored credential: every failure ends with it. */
export function storedEnding(stored: ServerCredential | null): string {
  if (stored === null) return "Nothing was stored.";
  return stored.kind === "oauth"
    ? "The current sign-in stays."
    : "The current bearer token stays.";
}

/** The ready line's last sentence, by the current credential (spec §8.3). */
export function currentStays(stored: ServerCredential | null): string {
  if (stored === null) return "";
  return stored.kind === "oauth"
    ? " The current sign-in stays until the new one works."
    : " The current bearer token stays until it works.";
}

/** What the live region says when a sign-in finishes (spec §8.3). */
export const signedInAnnouncement = (app: string) =>
  `Signed in to ${app} with OAuth.`;

const Strong = ({ children }: { children: string }) => (
  <bdi className="font-semibold">{children}</bdi>
);

/** The hub's text as one sentence: its own final full stop, then one. */
const sentence = (text: string) => `${text.trim().replace(/\.$/, "")}.`;

/** The MCP server, bold, or "the server" / "The server". */
function server(host: string | undefined, start: boolean): ReactNode {
  if (host !== undefined) return <Strong>{host}</Strong>;
  return start ? "The server" : "the server";
}

/** The authorization server, bold, or its fallback words (spec §8.3). */
function authServer(issuer: string | undefined, start: boolean): ReactNode {
  if (issuer !== undefined) return <Strong>{issuerHost(issuer)}</Strong>;
  return start
    ? "The server's authorization server"
    : "the server's authorization server";
}

/** The sign-in didn't finish in time, or the hub forgot it (spec §8.3). */
export function expiredMessage(ctx: SignInContext): ReactNode {
  return `The sign-in wasn't finished in time, or the hub restarted. ${storedEnding(ctx.stored)}`;
}

/** The error line for a sign-in the hub says failed (spec §8.3, phase 4). */
export function consentFailure(
  consent: Consent,
  ctx: SignInContext,
): ReactNode {
  const ending = storedEnding(ctx.stored);
  const as = <Strong>{issuerHost(consent.issuer)}</Strong>;
  switch (consent.reason) {
    case "denied":
      return (
        <>
          You denied access at {as}. {ending}
        </>
      );
    case "refused":
      return (
        <>
          {as} refused the sign-in
          {consent.error !== null && (
            <>
              {" "}
              (<code className="font-mono">{consent.error}</code>)
            </>
          )}
          . {ending}
        </>
      );
    case "token_request_failed":
      return (
        <>
          {as} didn't give the hub a token after the sign-in. {ending}
        </>
      );
    case "tools_unlisted":
      return (
        <>
          The hub signed in, but {server(ctx.host, false)} didn't list its tools
          with that access. Check that the account can use them. {ending}
        </>
      );
    case "expired":
    case null:
      return expiredMessage(ctx);
  }
}

/** Queries a failure refetches. */
type Refetch = readonly ("tokens" | "apps")[];

/** What a failed request does (spec §8.3, phase 4). */
export type SignInFailure =
  /** 401: the shell signs out, as for every request. */
  | { kind: "signedOut" }
  /** 404 token_not_found: the token is gone; the panel closes. */
  | { kind: "gone" }
  | { kind: "message"; message: ReactNode; refetch: Refetch };

const message = (text: ReactNode, refetch: Refetch = []): SignInFailure => ({
  kind: "message",
  message: text,
  refetch,
});

/**
 * The error line for POST /api/v1/tokens/{id}/consents (spec §8.3). The
 * problem's reason, never its detail, picks the row; hub text is text.
 */
export function startFailure(err: Error, ctx: SignInContext): SignInFailure {
  const ending = storedEnding(ctx.stored);
  const bearer = offersBearer(ctx.stored);
  if (err instanceof NetworkError)
    return message("Couldn't reach the hub. Try again.");
  const generic = message(
    `Couldn't start the sign-in: ${sentence(err.message)} ${ending}`,
  );
  if (!(err instanceof ApiError)) return generic;
  if (err.status === 401) return { kind: "signedOut" };
  const detail = sentence(err.problem?.detail ?? err.message);
  const issuer = err.problem?.authorizationServer;
  switch (err.code) {
    case "token_not_found":
      return { kind: "gone" };
    case "not_serving_token":
      return message(
        `This token no longer calls ${ctx.app}: the server was paired again or changed. ${ending}`,
        ["tokens", "apps"],
      );
    case "mcp_unreachable":
      return message(
        <>
          The hub couldn't reach {server(ctx.host, false)}: {detail} {ending}
        </>,
      );
    case "oauth_unavailable":
      switch (err.problem?.reason) {
        case "no_metadata":
          return message(
            <>
              {server(ctx.host, true)} answered without the OAuth details the
              hub needs, so it can't sign in.
              {bearer && " If it takes a bearer token, use one."} {ending}
            </>,
          );
        case "metadata_invalid":
          return message(
            <>
              {ctx.host === undefined ? (
                "The server's"
              ) : (
                <>
                  <Strong>{ctx.host}</Strong>'s
                </>
              )}{" "}
              OAuth details aren't valid: {detail} {ending}
            </>,
          );
        case "no_pkce":
          return message(
            <>
              {authServer(issuer, true)} doesn't offer PKCE with S256, and the
              hub won't sign in without it. {ending}
            </>,
          );
        case "no_registration":
          return message(
            <>
              {authServer(issuer, true)} doesn't let the hub register itself,
              and the hub can't sign in any other way yet.
              {bearer && " If the server takes a bearer token, use one."}{" "}
              {ending}
            </>,
          );
        case "registration_refused":
          return message(
            <>
              {authServer(issuer, true)} refused to register the hub. {ending}
            </>,
          );
        case "unreachable":
          return message(
            <>
              The hub couldn't reach {authServer(issuer, false)}. {ending}
            </>,
          );
        default:
          return generic;
      }
    default:
      return generic;
  }
}

/**
 * The error line for GET /api/v1/consents/{id} while waiting (spec §8.3):
 * a 404 is the hub forgetting it, which reads as expired.
 */
export function readFailure(err: Error, ctx: SignInContext): SignInFailure {
  if (err instanceof NetworkError)
    // The sign-in may have finished: the tokens say so.
    return message("Couldn't reach the hub. Try again.", ["tokens"]);
  if (err instanceof ApiError && err.status === 401)
    return { kind: "signedOut" };
  if (err instanceof ApiError && err.code === "consent_not_found")
    return message(expiredMessage(ctx));
  return message(
    `Couldn't start the sign-in: ${sentence(err.message)} ${storedEnding(ctx.stored)}`,
    ["tokens"],
  );
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A URL's address with every loopback name as one (cli-pair.md §9.8.1). */
function address(url: URL): string {
  const host = LOOPBACK.has(url.hostname) ? "loopback" : url.hostname;
  return `${url.protocol}//${host}:${url.port}`;
}

/** Where the browser goes after a sign-in, when it isn't where this dashboard is. */
export interface CallbackElsewhere {
  /** The redirect's host and port, such as 127.0.0.1:7400. */
  goes: string;
  /** The dashboard's host and port, such as hub.acme.internal. */
  here: string;
  /** The redirect is on the hub's own machine. */
  loopback: boolean;
}

/**
 * Whether the browser may be sent where the hub isn't (spec §8.3's address
 * note): the consent's redirectUri isn't at the dashboard's origin, with
 * 127.0.0.1, localhost and [::1] on one port counting as one. Undefined
 * when it is the same address, or the redirect can't be read.
 */
export function callbackElsewhere(
  redirectUri: string,
  dashboard: string,
): CallbackElsewhere | undefined {
  let goes: URL;
  let here: URL;
  try {
    goes = new URL(redirectUri);
    here = new URL(dashboard);
  } catch {
    return undefined;
  }
  if (address(goes) === address(here)) return undefined;
  return {
    goes: goes.host,
    here: here.host,
    loopback: LOOPBACK.has(goes.hostname),
  };
}
