// The hub's answers as errors (ADR-0016 §8), with the copy of spec cli-pair
// §6. Each class builds its copy from facts. Every problem the client can
// meet maps here, so a later command adds its own beside these.
import type { CheckProblem, Problem } from "@koopla/spec/types";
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
 * a CliError: pair asks for a token, or says how to give one (ADR-0030 §8).
 */
export class ServerAuthorizationError extends Error {
  readonly reason: ServerAuthorization;
  /** The problem's detail, which carries the server's status. */
  readonly detail: string;
  constructor(reason: ServerAuthorization, detail: string) {
    super(`the MCP server wants authorization (${reason})`);
    this.name = "ServerAuthorizationError";
    this.reason = reason;
    this.detail = detail;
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
 * The MCP server needs a bearer token, or refused the one given, and pair
 * couldn't ask for one (ADR-0030 §8, spec cli-pair §9.7.5). The code isn't
 * spent.
 */
export class McpAuthorizationError extends CliError {
  readonly code = "E-MCP-AUTHORIZATION";
  constructor(
    facts: McpFacts,
    answer: ServerAuthorizationError,
    source: TokenSource,
  ) {
    const needs = answer.reason === "authorization";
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
      details: { reason: answer.reason, url: facts.server },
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
}

/** The error for a problem POST /api/v1/pairings answered with. */
export function pairingError(
  problem: Problem,
  facts: PairingFacts,
): CliError | ManifestRefusedError | ServerAuthorizationError {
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
      if (
        mcp !== undefined &&
        (problem.reason === "authorization" ||
          problem.reason === "authorization_refused")
      )
        return new ServerAuthorizationError(problem.reason, problem.detail);
      if (mcp !== undefined)
        return new McpUnreachableError(mcp, problem.detail);
      break;
    case "app_managed":
      if (mcp !== undefined) return new AppManagedError(mcp);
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
