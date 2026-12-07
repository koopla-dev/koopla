// The hub's answers as errors (ADR-0016 §8), with the copy of spec cli-pair
// §6. Each class builds its copy from facts. Every problem the client can
// meet maps here, so a later command adds its own beside these.
import type { CheckProblem, Problem } from "@koopla/spec/types";
import { BadArgumentError, CliError, t, type Try } from "../kit/index.js";
import { DEFAULT_HUB, portOf, type AddressProblem } from "./address.js";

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

const newCode = (label: string) => ({
  label: `${label} in ${SETTINGS}, then`,
  command: t.koopla("pair"),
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
  constructor(hub: string, pairingCode: string) {
    super({
      title: ["The hub at ", hub, " doesn't know ", pairingCode],
      why: "It may be mistyped, or from another hub. The code isn't spent.",
      tries: [newCode("check it, or get a new one")],
      details: { hub },
    });
  }
}

export class PairingCodeExpiredError extends CliError {
  readonly code = "E-PAIRING-CODE-EXPIRED";
  constructor(pairingCode: string) {
    super({
      title: [pairingCode, " has expired"],
      why: "A code lasts 10 minutes.",
      tries: [newCode("get a new one")],
    });
  }
}

export class PairingCodeUsedError extends CliError {
  readonly code = "E-PAIRING-CODE-USED";
  constructor(pairingCode: string) {
    super({
      title: [pairingCode, " was already used"],
      why: "A code pairs one app, once.",
      tries: [newCode("get a new one")],
    });
  }
}

export class TooManyAttemptsError extends CliError {
  readonly code = "E-TOO-MANY-ATTEMPTS";
  /** retryAfter: seconds, from the Retry-After header. */
  constructor(retryAfter: number, pairingCode: string) {
    super({
      title: `The hub is refusing codes for ${String(retryAfter)}s`,
      why: "Too many codes failed in the last minute. Yours isn't spent.",
      tries: [
        {
          label: "wait, then run it again",
          command: t.koopla("pair", "--code", pairingCode),
        },
      ],
      details: { retry_after: retryAfter },
    });
  }
}

export class ScopeMissingError extends CliError {
  readonly code = "E-SCOPE-MISSING";
  constructor(scope: string, app: string) {
    super({
      title: ["This code doesn't grant ", t.subject(scope)],
      why: `${app}'s koopla.json needs it. A token keeps its scopes for life.`,
      tries: [newCode("create a code that grants it")],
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
  readonly version: string;
  /** Seconds, from Retry-After. */
  readonly retryAfter: number | undefined;
}

/** The error for a problem POST /api/v1/pairings answered with. */
export function pairingError(
  problem: Problem,
  facts: PairingFacts,
): CliError | ManifestRefusedError {
  switch (problem.code) {
    case "pairing_code_invalid":
      return new PairingCodeInvalidError(facts.hub, facts.code);
    case "pairing_code_expired":
      return new PairingCodeExpiredError(facts.code);
    case "pairing_code_used":
      return new PairingCodeUsedError(facts.code);
    case "too_many_attempts":
      return new TooManyAttemptsError(
        facts.retryAfter ?? retryAfterOf(problem.detail) ?? 60,
        facts.code,
      );
    case "version_conflict":
      return new VersionConflictError(facts.app, facts.version, facts.code);
    case "manifest_invalid":
      return new ManifestRefusedError(problem.problems ?? []);
    case "forbidden":
      if (problem.scope !== undefined)
        return new ScopeMissingError(problem.scope, facts.app);
      break;
  }
  return new HubError(`The hub couldn't pair ${facts.app}`, problem, "pair");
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
