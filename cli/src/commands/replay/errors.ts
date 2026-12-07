// koopla replay's errors (spec cli-replay §4.2 and §6). Each class builds its
// copy from facts.
import type { ReplayFailure } from "@koopla/spec/types";
import {
  CliError,
  t,
  type ListGroup,
  type Span,
  type Text,
  type Try,
} from "../../kit/index.js";
import {
  andMore,
  FAILED_WHY,
  failedAgain,
  failureWords,
  kooplaText,
} from "./copy.js";

/** What the person typed, as far as an error's examples need it. */
interface Typed {
  readonly app?: string | undefined;
  readonly rule?: string | undefined;
  readonly since?: string | undefined;
  readonly until?: string | undefined;
}

/** The example values of tries, when the person gave none (§6). */
const EXAMPLE = {
  app: "budget",
  rule: "invoice-to-budget",
  since: "3h",
  until: "2h",
} as const;

export type ArgumentProblem =
  | { readonly kind: "nothing-named" }
  | { readonly kind: "all-and-more" }
  | { readonly kind: "bad-id"; readonly id: string; readonly input: Typed }
  | { readonly kind: "too-many-ids"; readonly count: number }
  | {
      readonly kind: "bad-time";
      readonly flag: "--since" | "--until";
      readonly value: string;
    }
  | {
      readonly kind: "since-after-until";
      readonly since: string;
      readonly until: string;
    }
  | { readonly kind: "bad-against"; readonly value: string };

/** An argument or flag koopla replay can't use: E-BAD-ARGUMENT (§6). */
export class ReplayArgumentError extends CliError {
  readonly code = "E-BAD-ARGUMENT";
  constructor(problem: ArgumentProblem) {
    super(argumentParts(problem));
  }
}

function argumentParts(problem: ArgumentProblem) {
  switch (problem.kind) {
    case "nothing-named":
      return {
        title: "Name the calls to replay",
        why: "koopla replay takes event or call ids, or a filter, so it never replays everything by accident.",
        tries: [
          { label: "one event", command: kooplaText(["replay", "evt_…"]) },
          {
            label: "the failed calls to an app",
            command: kooplaText(["replay", "--app", EXAMPLE.app]),
          },
          {
            label: "every failed call",
            command: kooplaText(["replay", "--all"]),
          },
        ],
        details: { argument: "<id>" },
      };
    case "all-and-more":
      return {
        title: [t.subject("--all"), " can't be combined with ids or filters"],
        why: "--all already takes every failed call on the hub.",
        tries: [{ label: "replay only what you named: drop --all" }],
        details: { argument: "--all" },
      };
    case "bad-id":
      return {
        title: [t.subject(problem.id), " isn't an event or call id"],
        why: "Ids start with evt_ or call_. The Events page shows both.",
        tries: [
          {
            label: "filter instead",
            command: kooplaText([
              "replay",
              "--app",
              problem.input.app ?? EXAMPLE.app,
            ]),
          },
        ],
        details: { argument: "<id>", id: problem.id },
      };
    case "too-many-ids":
      return {
        title: `Too many ids: ${String(problem.count)}`,
        why: "koopla replay takes up to 100 at a time.",
        tries: [
          {
            label: "filter by app, rule or time instead",
            command: t.command("--app, --rule, --since"),
          },
        ],
        details: { argument: "<id>", count: problem.count },
      };
    case "bad-time":
      return {
        title: [t.subject(problem.value), " isn't a time"],
        why: `${problem.flag} takes a time like 2026-12-07T10:00:00Z, or a duration back from now: 30m, 2h or 3d.`,
        details: { argument: problem.flag, value: problem.value },
      };
    case "since-after-until":
      return {
        title: [t.subject("--since"), " is later than ", t.subject("--until")],
        why: `Nothing can arrive after ${problem.since} and before ${problem.until}.`,
        details: { argument: "--since" },
      };
    case "bad-against":
      return {
        title: [
          t.subject("--against"),
          ` takes original or current, not ${problem.value}`,
        ],
        why: "original replays with the rules as they ran. current replays with the rules the hub runs now.",
        details: { argument: "--against", value: problem.value },
      };
  }
}

/**
 * More than 1,000 failed calls match: E-REPLAY-TOO-LARGE (§6). Its tries
 * add the filters the person didn't use, after the ones they did.
 */
export class ReplayTooLargeError extends CliError {
  readonly code = "E-REPLAY-TOO-LARGE";
  constructor(typed: Typed) {
    const used = (["app", "rule", "since", "until"] as const).flatMap(
      (name) => {
        const value = typed[name];
        return value === undefined || value === "" ? [] : [`--${name}`, value];
      },
    );
    // The flags not used, after the ones that were (§6). The first try
    // says what to do; the rest only say by what.
    const unused: (readonly [string, readonly string[]])[] = [
      ...(typed.app === undefined
        ? [["app", ["--app", EXAMPLE.app]] as const]
        : []),
      ...(typed.rule === undefined
        ? [["rule", ["--rule", EXAMPLE.rule]] as const]
        : []),
      ...(typed.since === undefined && typed.until === undefined
        ? [
            [
              "time",
              ["--since", EXAMPLE.since, "--until", EXAMPLE.until],
            ] as const,
          ]
        : []),
    ];
    const tries = unused.map(([by, more], i): Try => ({
      label: `${i === 0 ? "narrow it " : ""}by ${by}`,
      command: t.command([...used, ...more].join(" ")),
    }));
    super({
      title: "More than 1000 failed calls match",
      why: "A replay takes up to 1000 calls, so you can check what runs before it does.",
      tries:
        tries.length > 0
          ? tries
          : [
              {
                label: "narrow the time window",
                command: t.command(used.join(" ")),
              },
            ],
      details: { limit: 1000 },
    });
  }
}

/** What E-REPLAY-FAILED lists (§4.2). */
export interface FailedAgain {
  /** How many calls failed again: the replay's progress.failed. */
  readonly count: number;
  /** Up to 10, newest first. */
  readonly failures: readonly ReplayFailure[];
  /** Where to see why: the first failure's event, or the Events page. */
  readonly seeWhy: string;
  /** The command again: only the failures run. */
  readonly again: Span;
}

/** Replayed calls failed again: E-REPLAY-FAILED, exit 1 (§4.2). */
export class ReplayFailedError extends CliError {
  readonly code = "E-REPLAY-FAILED";
  constructor(facts: FailedAgain) {
    const more = facts.count - facts.failures.length;
    const groups: ListGroup[] = facts.failures.map((f) => ({
      title: [t.subject(`${f.app}.${f.action}`), "  ", t.detail(f.event)],
      items: [failureWords(f)],
    }));
    if (more > 0) groups.push({ title: t.detail(andMore(more)), items: [] });
    super({
      title: failedAgain(facts.count),
      why: FAILED_WHY,
      groups,
      tries: [
        { label: "see why", command: t.link(facts.seeWhy) },
        { label: "fix the cause, then", command: facts.again },
      ],
      details: { failed: facts.count },
    });
  }
}

/** Rules kept changing while the start mapped: E-RULES-CHANGED (§6). */
export class ReplayRulesChangedError extends CliError {
  readonly code = "E-RULES-CHANGED";
  constructor(hub: string, again: Span) {
    super({
      title: `The rules on ${hub} kept changing during the replay`,
      why: "It mapped the calls 3 times, and someone applied rules each time. Nothing was replayed.",
      tries: [{ label: "run it again", command: again }],
      details: { hub },
    });
  }
}

/** The headline of E-HUB-ERROR for a replay (§6). */
export const couldntReplay = (hub: string): string =>
  `${hub} couldn't replay the calls`;

/** E-HUB-UNREACHABLE's copy when the start timed out (§6). */
export function startTimedOut(
  hub: string,
  again: Span,
): {
  readonly title: Text;
  readonly why: string;
  readonly tries: readonly Try[];
  readonly details: { readonly source: string };
} {
  return {
    title: `${hub} didn't answer in time`,
    why: "The replay may have started.",
    tries: [{ label: "run it again, it's safe", command: again }],
    details: { source: "start" },
  };
}
