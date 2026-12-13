// The hub's answers as errors (ADR-0016 §8), with the copy of spec cli-pair
// §6. Each class builds its copy from facts. Every problem the client can
// meet maps here, so a later command adds its own beside these.
import type { CheckProblem, Consent, Problem } from "@koopla/spec/types";
import {
  BadArgumentError,
  CliError,
  t,
  type Span,
  type Try,
} from "../kit/index.js";
import {
  DEFAULT_HUB,
  isLoopback,
  portOf,
  siteOf,
  type AddressProblem,
} from "./address.js";

const SETTINGS = "Settings › Pairing";

/**
 * The koopla command an error is about: its name, such as "pair", which is
 * also what to run again, or a name and the arguments to run again, such
 * as "rules apply" and ["rules", "apply", "my rules/"].
 */
export type CommandLine =
  string | { readonly name: string; readonly argv: readonly string[] };

export const commandName = (command: CommandLine): string =>
  typeof command === "string" ? command : command.name;

export const commandArgv = (command: CommandLine): readonly string[] =>
  typeof command === "string" ? [command] : command.argv;

/** pair as the user runs it again, before the code: ["pair"] for an app. */
const PAIR: readonly string[] = ["pair"];

const newCode = (label: string, again: readonly string[]) => ({
  label: `${label} in ${SETTINGS}, then`,
  command: t.koopla(...again),
});

const ADDRESS_ADVICE: Readonly<Record<AddressProblem, string>> = {
  malformed: "use http:// or https://",
  scheme: "use http:// or https://",
  credentials: "use http:// or https://, with no user name or password",
  query: "use http:// or https://, with no query",
  fragment: "use http:// or https://, with no fragment",
};

/** What a good address looks like, for a problem: "use http:// or https://". */
export const addressAdvice = (problem: AddressProblem): string =>
  ADDRESS_ADVICE[problem];

/**
 * An address given by --hub or KOOPLA_HUB that isn't one (spec cli-pair
 * §5): the value in the headline, the advice as the why. command: the
 * command whose help to suggest.
 */
export function badAddress(
  name: string,
  value: string,
  problem: AddressProblem,
  command: string,
): BadArgumentError {
  const advice = ADDRESS_ADVICE[problem];
  return new BadArgumentError(
    name,
    [value, " isn't a hub address"],
    command,
    `${advice.charAt(0).toUpperCase()}${advice.slice(1)}.`,
  );
}

/** Something answered at the address, but not as a Koopla hub. */
export class NotAHubError extends CliError {
  readonly code = "E-NOT-A-HUB";
  /**
   * answer: the status, or where a redirect points; command: the koopla
   * command that was looking, such as "pair".
   */
  constructor(
    hub: string,
    answer:
      | { readonly kind: "status"; readonly status: number }
      | { readonly kind: "redirect"; readonly to: string },
    command: CommandLine,
  ) {
    super({
      title: [hub, " isn't a Koopla hub"],
      why:
        answer.kind === "status"
          ? `It answered ${String(answer.status)} where a hub asks for a token.`
          : `It redirects to ${answer.to}, and ${commandName(command)} doesn't follow redirects.`,
      tries: notAHubTries(hub, command),
      details:
        answer.kind === "status"
          ? { hub, status: answer.status }
          : { hub, redirect: answer.to },
    });
  }
}

/**
 * Where to look instead: the local hub, or, when that is the address that
 * answered, what runs on its port and another hub (spec cli-pair §6).
 */
function notAHubTries(hub: string, command: CommandLine): Try[] {
  const argv = commandArgv(command);
  if (hub !== DEFAULT_HUB)
    return [
      {
        label: "use the hub's address",
        command: t.koopla(...argv, "--hub", DEFAULT_HUB),
      },
    ];
  return [
    { label: `check what runs on port ${portOf(hub)}` },
    {
      label: "or use another hub",
      command: t.koopla(...argv, "--hub", "https://hub.acme.internal"),
    },
  ];
}

export class PairingCodeInvalidError extends CliError {
  readonly code = "E-PAIRING-CODE-INVALID";
  /** again: the command line to run again, before --code. */
  constructor(hub: string, pairingCode: string, again = PAIR) {
    super({
      title: ["The hub at ", hub, " doesn't know ", pairingCode],
      why: "It may be mistyped, or from another hub. The code isn't spent.",
      tries: [newCode("check it, or get a new one", again)],
      details: { hub },
    });
  }
}

export class PairingCodeExpiredError extends CliError {
  readonly code = "E-PAIRING-CODE-EXPIRED";
  constructor(pairingCode: string, again = PAIR) {
    super({
      title: [pairingCode, " has expired"],
      why: "A code lasts 10 minutes.",
      tries: [newCode("get a new one", again)],
    });
  }
}

export class PairingCodeUsedError extends CliError {
  readonly code = "E-PAIRING-CODE-USED";
  constructor(pairingCode: string, again = PAIR) {
    super({
      title: [pairingCode, " was already used"],
      why: "A code pairs one app, once.",
      tries: [newCode("get a new one", again)],
    });
  }
}

export class TooManyAttemptsError extends CliError {
  readonly code = "E-TOO-MANY-ATTEMPTS";
  /** retryAfter: seconds, from the Retry-After header. */
  constructor(retryAfter: number, pairingCode: string, again = PAIR) {
    super({
      title: `The hub is refusing codes for ${String(retryAfter)}s`,
      why: "Too many codes failed in the last minute. Yours isn't spent.",
      tries: [
        {
          label: "wait, then run it again",
          command: t.koopla(...again, "--code", pairingCode),
        },
      ],
      details: { retry_after: retryAfter },
    });
  }
}

export class ScopeMissingError extends CliError {
  readonly code = "E-SCOPE-MISSING";
  /** mcp: the code pairs that MCP server, whose tools the hub calls with it. */
  constructor(scope: string, app: string, mcp?: McpFacts) {
    super({
      title: ["This code doesn't grant ", t.subject(scope)],
      why: `${mcp === undefined ? `${app}'s koopla.json needs it.` : `The hub calls ${app}'s tools with it.`} A token keeps its scopes for life.`,
      tries: [
        newCode(
          "create a code that grants it",
          mcp === undefined ? PAIR : mcpArgv(mcp),
        ),
      ],
      details: { scope },
    });
  }
}

export class VersionConflictError extends CliError {
  readonly code = "E-VERSION-CONFLICT";
  constructor(app: string, version: string, pairingCode: string) {
    super({
      title: `The hub already has ${app}@${version}, and it's different`,
      why: "A published version can't change. The code isn't spent.",
      tries: [
        {
          label: "bump version in koopla.json, then",
          command: t.koopla("pair", "--code", pairingCode),
        },
      ],
      details: { app, version },
    });
  }
}

/** What an MCP pairing is about, for its errors' copy (spec cli-pair §9). */
export interface McpFacts {
  /** The server's address, as sent. */
  readonly server: string;
  readonly app: string;
  /** The code as sent, in its canonical form. */
  readonly code: string;
}

/** pair --mcp with the same answers, before --code. */
export const mcpArgv = ({
  server,
  app,
}: Pick<McpFacts, "server" | "app">): readonly string[] => [
  "pair",
  "--mcp",
  server,
  "--app",
  app,
];

/**
 * The hub couldn't list the server's tools: mcp_unreachable (ADR-0025 §7).
 * detail: the problem's, which says why. The code isn't spent.
 */
export class McpUnreachableError extends CliError {
  readonly code = "E-MCP-UNREACHABLE";
  constructor(facts: McpFacts, detail: string) {
    const plain =
      new URL(facts.server).protocol === "http:" && !isLoopback(facts.server);
    super({
      title: ["The hub can't reach the MCP server at ", facts.server],
      why: `${sentence(detail)} The code isn't spent.`,
      tries: [
        {
          label: "check that the server answers there from where the hub runs",
        },
        ...(plain
          ? [
              {
                label: "for plain HTTP to another host, start the hub with",
                command: t.command("koopla-hub --allow-http-apps"),
              },
            ]
          : []),
        {
          label: "then run it again",
          command: t.koopla(...mcpArgv(facts), "--code", facts.code),
        },
      ],
      details: {
        server: facts.server,
        problem: { code: "mcp_unreachable", detail },
      },
    });
  }
}

/** Why an MCP server wouldn't list its tools to the hub (ADR-0030 §6). */
export type ServerAuthorization = "authorization" | "authorization_refused";

/**
 * The MCP server answered 401 or 403 when the hub listed its tools:
 * mcp_unreachable with the reason authorization (the hub sent no bearer
 * token) or authorization_refused (it sent one). The code isn't spent. Not
 * a CliError: pair asks how the hub should sign in, or for a token, or says
 * how to give one (ADR-0030 §8, ADR-0034 §12).
 */
export class ServerAuthorizationError extends Error {
  readonly reason: ServerAuthorization;
  /** The problem's detail, which carries the server's status. */
  readonly detail: string;
  /**
   * The issuer of an authorization server the hub can sign in to, for the
   * reason authorization: then a browser sign-in is a way in too.
   */
  readonly authorizationServer: string | undefined;
  constructor(
    reason: ServerAuthorization,
    detail: string,
    authorizationServer?: string,
  ) {
    super(`the MCP server wants authorization (${reason})`);
    this.name = "ServerAuthorizationError";
    this.reason = reason;
    this.detail = detail;
    this.authorizationServer = authorizationServer;
  }
}

/**
 * How pair could have given the token, for E-MCP-AUTHORIZATION's tries:
 * from --bearer-stdin, or not at all because the run can't ask (--json,
 * --yes or no terminal).
 */
export type TokenSource = "stdin" | "json" | "yes" | "no-terminal";

/** What --bearer-stdin is piped, in a try: the token from a variable. */
export const PIPED_TOKEN = 'printf %s "$MCP_TOKEN"';

/** pair --mcp with its answers and --bearer-stdin, the token piped in. */
function pipedPair(facts: McpFacts): Span {
  return {
    ...t.koopla(...mcpArgv(facts), "--code", facts.code, "--bearer-stdin"),
    pipe: PIPED_TOKEN,
  };
}

/**
 * The MCP server needs a bearer token or a sign-in, or refused the token
 * given, and pair couldn't ask (ADR-0030 §8, ADR-0034 §12, spec cli-pair
 * §9.7.5, §9.8.4). The code isn't spent.
 */
export class McpAuthorizationError extends CliError {
  readonly code = "E-MCP-AUTHORIZATION";
  constructor(
    facts: McpFacts,
    answer: ServerAuthorizationError,
    source: TokenSource,
  ) {
    const details = {
      reason: answer.reason,
      url: facts.server,
      authorizationServer: answer.authorizationServer ?? null,
    };
    const needs = answer.reason === "authorization";
    if (needs && answer.authorizationServer !== undefined) {
      // A browser is the first way in when the server names where it
      // signs in (§9.8.4).
      super({
        title: ["The MCP server at ", facts.server, " needs a sign-in"],
        why: `${sentence(answer.detail)} It signs in at ${siteOf(answer.authorizationServer)}. The code isn't spent.`,
        tries: [
          {
            label: "sign in with a browser",
            command: t.koopla(
              ...mcpArgv(facts),
              "--code",
              facts.code,
              "--oauth",
            ),
          },
          { label: "or pipe a bearer token in", command: pipedPair(facts) },
        ],
        details,
      });
      return;
    }
    const ask =
      source === "json"
        ? "or run it without --json in a terminal, and pair asks for the token"
        : source === "yes"
          ? "or run it without --yes in a terminal, and pair asks for the token"
          : "or run it in a terminal, and pair asks for the token";
    super({
      title: [
        "The MCP server at ",
        facts.server,
        needs ? " needs a bearer token" : " refused the bearer token",
      ],
      why: `${sentence(answer.detail)} The code isn't spent.`,
      tries: needs
        ? [
            { label: "pipe the token in", command: pipedPair(facts) },
            ...(source === "stdin" ? [] : [{ label: ask }]),
          ]
        : [
            { label: "check the token with whoever runs the server" },
            { label: "then pipe it in again", command: pipedPair(facts) },
          ],
      details,
    });
  }
}

/** Why the hub can't sign in to an MCP server: oauth_unavailable's reasons. */
export type OAuthUnavailable =
  | "no_metadata"
  | "metadata_invalid"
  | "no_pkce"
  | "no_registration"
  | "registration_refused"
  | "unreachable";

const OAUTH_UNAVAILABLE: ReadonlySet<string> = new Set<OAuthUnavailable>([
  "no_metadata",
  "metadata_invalid",
  "no_pkce",
  "no_registration",
  "registration_refused",
  "unreachable",
]);

const isOAuthUnavailable = (reason: string): reason is OAuthUnavailable =>
  OAUTH_UNAVAILABLE.has(reason);

/**
 * The hub can't sign in to the MCP server's authorization server:
 * oauth_unavailable (ADR-0034 §4). The code isn't spent. Not a CliError:
 * pair words it, knowing how the run came to sign in.
 */
export class OAuthUnavailableError extends Error {
  readonly reason: OAuthUnavailable;
  /** The problem's detail, which metadata_invalid repeats. */
  readonly detail: string;
  /** The authorization server's issuer, when the hub got that far. */
  readonly authorizationServer: string | undefined;
  constructor(
    reason: OAuthUnavailable,
    detail: string,
    authorizationServer?: string,
  ) {
    super(`the hub can't sign in to the MCP server (${reason})`);
    this.name = "OAuthUnavailableError";
    this.reason = reason;
    this.detail = detail;
    this.authorizationServer = authorizationServer;
  }
}

/**
 * How the run came to sign in, for what to try instead: --oauth, without
 * or in a terminal, or yes to "Sign in with a browser?".
 */
export type SignInRoute = "flag" | "flag-in-terminal" | "choice";

/** Why the hub can't sign in, as a sentence, for each reason (§9.8.4). */
function unavailableWhy(answer: OAuthUnavailableError): string {
  const at =
    answer.authorizationServer === undefined
      ? undefined
      : siteOf(answer.authorizationServer);
  const it = at ?? "The server's authorization server";
  switch (answer.reason) {
    case "no_metadata":
      return "The server answered 401, but publishes no OAuth details the hub could find.";
    case "metadata_invalid":
      return `The server's OAuth details aren't valid: ${answer.detail.trim().replace(/\.$/u, "")}.`;
    case "no_pkce":
      return `${it} doesn't offer PKCE with S256, and the hub won't sign in without it.`;
    case "no_registration":
      return `${it} doesn't let the hub register itself, and the hub can't sign in any other way yet.`;
    case "registration_refused":
      return `${it} refused to register the hub.`;
    case "unreachable":
      return `The hub couldn't reach ${at ?? "the server's authorization server"}.`;
  }
}

/**
 * The hub can't sign in to the MCP server, so a browser is no way in
 * (ADR-0034 §12, spec cli-pair §9.8.4). E-MCP-AUTHORIZATION, as the other
 * ways the server's authorization stops a pairing. The code isn't spent.
 */
export class McpSignInUnavailableError extends CliError {
  readonly code = "E-MCP-AUTHORIZATION";
  constructor(
    facts: McpFacts,
    answer: OAuthUnavailableError,
    route: SignInRoute,
  ) {
    const instead =
      route === "choice"
        ? "or run it again, and answer no to use a bearer token"
        : route === "flag-in-terminal"
          ? "or run it again without --oauth, and answer no to use a bearer token"
          : undefined;
    super({
      title: ["The hub can't sign in to the MCP server at ", facts.server],
      why: `${unavailableWhy(answer)} The code isn't spent.`,
      tries: [
        {
          label: "if the server takes a bearer token, pipe it in",
          command: pipedPair(facts),
        },
        ...(instead === undefined ? [] : [{ label: instead }]),
      ],
      details: {
        reason: answer.reason,
        url: facts.server,
        authorizationServer: answer.authorizationServer ?? null,
      },
    });
  }
}

/** Why a sign-in ended without access: consent_failed's reasons. */
export type SignInFailure = NonNullable<Consent["reason"]>;

const SIGN_IN_FAILURES: ReadonlySet<string> = new Set<SignInFailure>([
  "denied",
  "refused",
  "token_request_failed",
  "tools_unlisted",
  "expired",
]);

const isSignInFailure = (reason: string): reason is SignInFailure =>
  SIGN_IN_FAILURES.has(reason);

/**
 * The sign-in the pairing waited for ended without access: consent_failed
 * (ADR-0034 §5, §6). The code isn't spent. Not a CliError: pair words it
 * with the authorization server it signed in at.
 */
export class ConsentFailedError extends Error {
  readonly reason: SignInFailure;
  /** The authorization server's error code, for refused. */
  readonly error: string | undefined;
  constructor(reason: SignInFailure, error?: string) {
    super(`the sign-in failed (${reason})`);
    this.name = "ConsentFailedError";
    this.reason = reason;
    this.error = error;
  }
}

/**
 * The browser sign-in for an MCP server was denied, refused, or didn't
 * finish (ADR-0034 §12, spec cli-pair §9.8.3). issuer: the authorization
 * server it was at. The code isn't spent, so the try runs the same command
 * with --oauth.
 */
export class McpSignInError extends CliError {
  readonly code = "E-MCP-SIGN-IN";
  constructor(facts: McpFacts, issuer: string, failure: ConsentFailedError) {
    const at = siteOf(issuer);
    const server = siteOf(facts.server);
    const error = failure.reason === "refused" ? failure.error : undefined;
    const whys: Readonly<Record<SignInFailure, string>> = {
      denied: `You denied access at ${at}.`,
      refused: `${at} refused the sign-in${error === undefined ? "" : ` (${error})`}.`,
      token_request_failed: `${at} didn't give the hub a token after the sign-in.`,
      tools_unlisted: `The hub signed in, but ${server} didn't list its tools with that access.`,
      expired:
        "The sign-in wasn't finished within 10 minutes, or the hub restarted.",
    };
    const ask = { label: `check with whoever runs ${server}` };
    const before: Readonly<Record<SignInFailure, readonly Try[]>> = {
      denied: [],
      refused: [ask],
      token_request_failed: [ask],
      tools_unlisted: [
        {
          label: `check that the account you signed in with can use ${facts.app}'s tools`,
        },
      ],
      expired: [],
    };
    super({
      title: `The sign-in for ${facts.app} didn't finish`,
      why: `${whys[failure.reason]} The code isn't spent.`,
      tries: [
        ...before[failure.reason],
        {
          label: "run it again",
          command: t.koopla(...mcpArgv(facts), "--code", facts.code, "--oauth"),
        },
        ...(failure.reason === "expired"
          ? [
              {
                label: `if the code has expired too, get a new one in ${SETTINGS}`,
              },
            ]
          : []),
      ],
      details: {
        reason: failure.reason,
        error: error ?? null,
        url: facts.server,
        issuer,
      },
    });
  }
}

/** The hub's MCP config declares the app: app_managed (ADR-0025 §7). */
export class AppManagedError extends CliError {
  readonly code = "E-APP-MANAGED";
  constructor(facts: McpFacts) {
    super({
      title: ["The hub's MCP config already declares ", t.subject(facts.app)],
      why: `The hub runs ${facts.app} itself, so only its operator changes it. The code isn't spent.`,
      tries: [
        {
          label: "pair this server under another app id",
          command: t.koopla(
            "pair",
            "--mcp",
            facts.server,
            "--code",
            facts.code,
          ),
        },
      ],
      details: { app: facts.app, server: facts.server },
    });
  }
}

/** Text as a sentence: trimmed, with a full stop when it has none. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Any other problem, or an answer that isn't one. */
export class HubError extends CliError {
  readonly code = "E-HUB-ERROR";
  /**
   * title: what failed, "The hub couldn't pair shop"; problem: the hub's
   * code and detail; command: the koopla command to run again.
   */
  constructor(
    title: string,
    problem: { readonly code: string; readonly detail: string },
    command: CommandLine,
  ) {
    super({
      title,
      why: `${problem.detail} (${problem.code})`,
      tries: [
        { label: "run it again", command: t.koopla(...commandArgv(command)) },
      ],
      details: { problem: { code: problem.code, detail: problem.detail } },
    });
  }
}

/**
 * The hub refused the manifest: manifest_invalid. Not a CliError: the
 * command that sent the manifest says what to do (ADR-0016 §8).
 */
export class ManifestRefusedError extends Error {
  readonly problems: readonly CheckProblem[];
  constructor(problems: readonly CheckProblem[]) {
    super("the hub refused the manifest");
    this.name = "ManifestRefusedError";
    this.problems = problems;
  }
}

/** What a pairing problem is about, for its copy. */
export interface PairingFacts {
  readonly hub: string;
  /** The code as sent, in its canonical form: KPL-7Q4-M2X. */
  readonly code: string;
  readonly app: string;
  /** koopla.json's version; undefined for an MCP server, whose the hub picks. */
  readonly version: string | undefined;
  /** The MCP server's address, for the mcp form (ADR-0025 §7). */
  readonly server: string | undefined;
  /** Seconds, from Retry-After. */
  readonly retryAfter: number | undefined;
  /** The command to run again, for any other problem. */
  readonly command: CommandLine;
  /** The request signs the hub in with OAuth (ADR-0034 §6). */
  readonly signIn: boolean;
}

/** The error for a problem POST /api/v1/pairings answered with. */
export function pairingError(
  problem: Problem,
  facts: PairingFacts,
):
  | CliError
  | ManifestRefusedError
  | ServerAuthorizationError
  | OAuthUnavailableError
  | ConsentFailedError {
  const mcp: McpFacts | undefined =
    facts.server === undefined
      ? undefined
      : { server: facts.server, app: facts.app, code: facts.code };
  const again = mcp === undefined ? commandArgv(facts.command) : mcpArgv(mcp);
  switch (problem.code) {
    case "pairing_code_invalid":
      return new PairingCodeInvalidError(facts.hub, facts.code, again);
    case "pairing_code_expired":
      return new PairingCodeExpiredError(facts.code, again);
    case "pairing_code_used":
      return new PairingCodeUsedError(facts.code, again);
    case "too_many_attempts":
      return new TooManyAttemptsError(
        facts.retryAfter ?? retryAfterOf(problem.detail) ?? 60,
        facts.code,
        again,
      );
    case "version_conflict":
      if (facts.version !== undefined)
        return new VersionConflictError(facts.app, facts.version, facts.code);
      break;
    case "manifest_invalid":
      if (mcp === undefined)
        return new ManifestRefusedError(problem.problems ?? []);
      break;
    case "forbidden":
      if (problem.scope !== undefined)
        return new ScopeMissingError(problem.scope, facts.app, mcp);
      break;
    case "mcp_unreachable":
      // A sign-in answers a 401 itself, so only a request without one is
      // asked how to authorize (ADR-0034 §6).
      if (
        mcp !== undefined &&
        !facts.signIn &&
        (problem.reason === "authorization" ||
          problem.reason === "authorization_refused")
      )
        return new ServerAuthorizationError(
          problem.reason,
          problem.detail,
          problem.reason === "authorization"
            ? problem.authorizationServer
            : undefined,
        );
      if (mcp !== undefined)
        return new McpUnreachableError(mcp, problem.detail);
      break;
    case "app_managed":
      if (mcp !== undefined) return new AppManagedError(mcp);
      break;
    case "oauth_unavailable":
      if (
        facts.signIn &&
        problem.reason !== undefined &&
        isOAuthUnavailable(problem.reason)
      )
        return new OAuthUnavailableError(
          problem.reason,
          problem.detail,
          problem.authorizationServer,
        );
      break;
    case "consent_failed":
      if (
        facts.signIn &&
        problem.reason !== undefined &&
        isSignInFailure(problem.reason)
      )
        return new ConsentFailedError(problem.reason, problem.error);
      break;
  }
  // pairing_request_invalid lands here too: pair checks the app id and the
  // address against the spec before sending, so only a hub on another
  // version of the spec answers it, and its detail and code say what it
  // refused.
  return new HubError(`The hub couldn't pair ${facts.app}`, problem, {
    name: "pair",
    argv: again,
  });
}

/** "Try again in 42 seconds." → 42, when Retry-After is missing. */
function retryAfterOf(detail: string): number | undefined {
  const seconds = /(\d+) seconds?/u.exec(detail)?.[1];
  return seconds === undefined ? undefined : Number(seconds);
}

/**
 * The hub refused the token: 401 unauthenticated. Not a CliError: the
 * command knows which token it sent and where it came from (ADR-0017 §2).
 */
/**
 * A problem the hub answered that the command words itself, such as the
 * link routes' (ADR-0035 §8): its code, status and Retry-After. title says
 * what failed, for an E-HUB-ERROR when the command has no words of its own.
 */
export class HubProblemError extends Error {
  constructor(
    readonly title: string,
    readonly problem: Problem,
    readonly status: number,
    readonly retryAfter: number | undefined,
  ) {
    super(`${title}: ${problem.code}`);
    this.name = "HubProblemError";
  }
}

export class TokenRefusedError extends Error {
  readonly hub: string;
  constructor(hub: string) {
    super("the hub refused the token");
    this.name = "TokenRefusedError";
    this.hub = hub;
  }
}

/**
 * The hub accepted the token but not for this request: 403 forbidden, for
 * a scope it lacks or another app than the one it is for (ADR-0021 §2).
 * Not a CliError: the command knows the token.
 */
export class ForbiddenError extends Error {
  /** The scope the token lacks. */
  readonly scope: string | undefined;
  /** The app the token is for, when it isn't the one asked about. */
  readonly app: string | undefined;
  constructor(scope: string | undefined, app: string | undefined) {
    super("the hub refused the token for this request");
    this.name = "ForbiddenError";
    this.scope = scope;
    this.app = app;
  }
}

/**
 * The hub refused a rule set: rules_invalid. Its problems point into the
 * request, such as /rules/3/rule/map/billTo. Not a CliError: the command
 * maps them to its files (ADR-0017 §3).
 */
export class RulesRefusedError extends Error {
  readonly problems: readonly CheckProblem[];
  constructor(problems: readonly CheckProblem[]) {
    super("the hub refused the rules");
    this.name = "RulesRefusedError";
    this.problems = problems;
  }
}

/**
 * A plan's apply lost a race: rules_changed, with the revision now active,
 * or contracts_changed. Not a CliError: the command retries or words it
 * (ADR-0017 §5).
 */
export class RulesConflictError extends Error {
  readonly conflict: "rules_changed" | "contracts_changed";
  /** The active revision, for rules_changed. */
  readonly revision: number | undefined;
  constructor(
    conflict: "rules_changed" | "contracts_changed",
    revision?: number,
  ) {
    super(conflict.replace("_", " "));
    this.name = "RulesConflictError";
    this.conflict = conflict;
    this.revision = revision;
  }
}

/**
 * The error for a problem a rules endpoint answered with. failed is the
 * headline for any other: "hub.local couldn't apply the rules".
 */
export function rulesError(
  problem: Problem,
  hub: string,
  failed: string,
  command: CommandLine,
): Error {
  switch (problem.code) {
    case "unauthenticated":
      return new TokenRefusedError(hub);
    case "rules_invalid":
      return new RulesRefusedError(problem.problems ?? []);
    case "rules_changed":
      return new RulesConflictError("rules_changed", problem.revision);
    case "contracts_changed":
      return new RulesConflictError("contracts_changed");
  }
  return new HubError(failed, problem, command);
}

/** The problems a replay command words itself (ADR-0024 §10). */
export type ReplayConflict =
  "replay_too_large" | "nothing_to_replay" | "rules_changed";

/**
 * The hub refused a replay for a reason the command words: more than 1,000
 * calls match, nothing was left to replay at the start, or rules kept
 * changing while it mapped. Not a CliError: the command knows the flags to
 * suggest (ADR-0024 §10).
 */
export class ReplayRefusedError extends Error {
  readonly conflict: ReplayConflict;
  constructor(conflict: ReplayConflict) {
    super(conflict.replaceAll("_", " "));
    this.name = "ReplayRefusedError";
    this.conflict = conflict;
  }
}

/**
 * The error for a problem a replay endpoint answered with. failed is the
 * headline for any other: "hub.local couldn't replay the calls".
 */
export function replayError(
  problem: Problem,
  hub: string,
  failed: string,
  command: CommandLine,
): Error {
  switch (problem.code) {
    case "unauthenticated":
      return new TokenRefusedError(hub);
    case "replay_too_large":
    case "nothing_to_replay":
    case "rules_changed":
      return new ReplayRefusedError(problem.code);
  }
  return new HubError(failed, problem, command);
}
