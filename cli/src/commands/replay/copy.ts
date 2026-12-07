// What koopla replay says, built from facts (spec cli-replay). The session
// decides when; this file decides the words. A failed call's reason uses
// the dashboard's words (spec dashboard-events §1 and §5), copied here
// because the CLI never imports the dashboard.
import type {
  CallAttempt,
  CallOutcome,
  ReplayAgainst,
  ReplayFailure,
  ReplayItem,
  ReplaySkip,
} from "@koopla/spec/types";
import { count, shellQuote, t, type Span, type Text } from "../../kit/index.js";

/** A delivery's reason for failing. */
export type FailReason = NonNullable<ReplayItem["reason"]>;
/** A skip's code. */
export type SkipCode = ReplaySkip["code"];

/** Why a call failed, short, by its outcome (dashboard-events §1). */
export const OUTCOME_WHY: Readonly<Record<Exclude<CallOutcome, "ok">, string>> =
  {
    output_invalid: "schema mismatch",
    input_invalid: "input invalid",
    app_error: "app error",
    bad_response: "bad response",
    timeout: "timeout",
    unreachable: "unreachable",
    refused: "refused",
    interrupted: "interrupted",
  };

/**
 * Why a call failed, short: the reason decides, and for the reasons an
 * attempt's outcome explains, the outcome does. Without one, "failed", as
 * the dashboard says.
 */
export function whyOf(
  reason: FailReason,
  outcome: CallOutcome | undefined,
): string {
  switch (reason) {
    case "mapping_error":
      return "map failed";
    case "expired":
      return "expired";
    case "outcome_unknown":
      return "outcome unknown";
    case "rule_removed":
      return "rule removed";
    case "not_retryable":
    case "attempts_exhausted":
      return outcome === undefined || outcome === "ok"
        ? "failed"
        : OUTCOME_WHY[outcome];
  }
}

const STATUS_TEXT: Readonly<Record<number, string>> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
};

/** Why the hub refused a call (dashboard-events §5). */
export const REFUSED: Readonly<
  Record<NonNullable<CallAttempt["reason"]>, string>
> = {
  app_not_found: "app not found",
  not_serving: "app isn't serving calls",
  transport_unsupported: "transport not supported",
  action_not_found: "action not in its manifest",
  url_not_allowed: "the hub won't call its URL",
};

/** "38 ms", "1.2 s" from 1,000 ms, and "12 s" from 10 s (dashboard §5). */
export function millis(ms: number): string {
  if (ms < 1_000) return `${String(Math.round(ms))} ms`;
  if (ms < 10_000) return `${(Math.floor(ms / 100) / 10).toFixed(1)} s`;
  return `${String(Math.round(ms / 1_000))} s`;
}

const version = (v: string | undefined): string =>
  v === undefined ? "" : ` v${v}`;

/** "{last attempt}": how one attempt ended (dashboard-events §5). */
export function attemptWords(a: CallAttempt): string {
  const took = millis(a.durationMs);
  switch (a.outcome) {
    case "ok": {
      const status = a.httpStatus ?? 200;
      const text = STATUS_TEXT[status];
      return `${String(status)}${text === undefined ? "" : ` ${text}`} in ${took}`;
    }
    case "output_invalid":
      return `output breaks contract${version(a.version)}`;
    case "input_invalid":
      return `input breaks contract${version(a.version)} · not sent`;
    case "app_error":
      return `app error${a.errorCode === undefined ? "" : ` ${String(a.errorCode)}`} in ${took}`;
    case "bad_response":
      return a.httpStatus === undefined
        ? `bad response in ${took}`
        : `bad response (HTTP ${String(a.httpStatus)}) in ${took}`;
    case "timeout":
      return `timed out after ${took}`;
    case "unreachable":
      return "unreachable";
    case "interrupted":
      return "interrupted by a hub restart";
    case "refused":
      return a.reason === undefined
        ? "refused"
        : `refused: ${REFUSED[a.reason]}`;
  }
}

/** How a call that failed again ended, long (§4.2). */
export function failureWords(f: ReplayFailure): Text {
  switch (f.reason) {
    case "expired":
      return "expired after 72 h";
    case "outcome_unknown":
      return [
        "outcome unknown",
        t.detail("not retried, the action isn't idempotent"),
      ];
    default:
      return f.last === null
        ? whyOf(f.reason, undefined)
        : attemptWords(f.last);
  }
}

/** "with the rules as they ran", "with the current rules, revision 9" (§2). */
export function againstWords(against: ReplayAgainst, revision: number): string {
  return against === "original"
    ? "with the rules as they ran"
    : `with the current rules, revision ${String(revision)}`;
}

/** The plan's title (§1). */
export function planTitle(hub: string, words: string): Text {
  return [`Replay on ${hub}`, t.detail(words)];
}

/** "3 to replay · 1 skipped" (§1). */
export function planSummary(replay: number, skipped: number): Text {
  return [
    t.detail(`${String(replay)} to replay`),
    ...(skipped > 0 ? [t.detail(`${String(skipped)} skipped`)] : []),
  ];
}

/** "Replay 3 calls on hub.local?" (§1). */
export const confirmQuestion = (calls: number, hub: string): string =>
  `Replay ${count(calls, "call")} on ${hub}?`;

/** The find line (§1). */
export function foundText(calls: number, hub: string): Text {
  return [
    "Found ",
    t.subject(String(calls)),
    ` ${calls === 1 ? "failed call" : "failed calls"} on ${hub}`,
  ];
}

/** The find line's details: where they came from, and the oldest (§1). */
export function foundDetails(
  events: readonly string[],
  oldest: string,
): Text[] {
  const [only] = events;
  if (events.length === 1 && only !== undefined)
    return [t.detail(`from ${only}`)];
  return [
    t.detail(`from ${count(events.length, "event")}`),
    t.detail(`oldest ${oldest}`),
  ];
}

/** "Nothing to replay" and why (§5.1). */
export function nothingDetail(
  why:
    | { readonly kind: "filter"; readonly hub: string }
    | { readonly kind: "ids"; readonly ids: readonly string[] }
    | { readonly kind: "skipped"; readonly calls: number }
    | { readonly kind: "at-start" },
): string {
  switch (why.kind) {
    case "filter":
      return `no failed calls on ${why.hub} match`;
    case "ids": {
      const [only] = why.ids;
      return why.ids.length === 1 && only !== undefined
        ? `${only} has no failed calls`
        : `none of these ${String(why.ids.length)} ids has a failed call`;
    }
    case "skipped":
      return why.calls === 1
        ? "it can't be replayed as asked"
        : "none of them can be replayed as asked";
    case "at-start":
      return "these calls stopped failing after the plan";
  }
}

export const NOTHING = "Nothing to replay";
export const NOTHING_REPLAYED = "Nothing replayed";
export const FINDING = "Finding failed calls";
export const STARTING = "Starting the replay";

/** The closing hint after nothing to replay, or a "no" (§5). */
export function docsHint(): Text {
  return [
    t.detail("Docs koopla.dev/docs/cli/replay"),
    t.detail("add --json for machine-readable output"),
  ];
}

/** The audit line (§1): who it was logged as. auditLink is where to read it. */
export const AUDIT_LINE: Text = [
  t.detail("Logged in the audit log as"),
  " ",
  t.subject("the operator"),
];

export const auditLink = (hub: string): string => `${hub}/audit?kind=replay`;

/** The start line (§1). */
export function startedText(id: string): Text {
  return ["Started replay ", t.subject(id)];
}

/**
 * The start line's detail: the count, and why it differs from the plan's
 * (§1): calls that failed after the plan, or were replayed by someone else.
 */
export function startedDetail(
  calls: number,
  added: number,
  gone: number,
): Text[] {
  return [
    t.detail(count(calls, "call")),
    ...(added > 0 ? [t.detail(`${String(added)} failed after the plan`)] : []),
    ...(gone > 0
      ? [
          t.detail(
            `${String(gone)} ${gone === 1 ? "was" : "were"} replayed by someone else`,
          ),
        ]
      : []),
  ];
}

/** "Not waiting · follow them at …" (§4.4). */
export function notWaiting(url: string): Text {
  return ["Not waiting", t.detail("follow them at"), " ", t.link(url)];
}

/** The wait's spinner label, rewritten as reads arrive (§4). */
export function waitingLabel(
  calls: number,
  progress:
    | {
        readonly delivered: number;
        readonly failed: number;
        readonly running: number;
        readonly untracked: number;
      }
    | undefined,
): string {
  const head = `Waiting for ${count(calls, "call")}`;
  if (progress === undefined) return head;
  const parts = [
    [progress.delivered, "delivered"],
    [progress.failed, "failed again"],
    [progress.running, "sending"],
    [progress.untracked, "no longer tracked"],
  ] as const;
  const shown = parts
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${String(n)} ${what}`);
  return shown.length === 0 ? head : `${head}  ${shown.join(" · ")}`;
}

/** "↻ Can't reach hub.local, trying again (2 of 3)" (§4). */
export const readRetry = (hub: string, attempt: number, of: number): string =>
  `Can't reach ${hub}, trying again (${String(attempt)} of ${String(of)})`;

/** "Delivered 3 of 3 calls in 1.2s", or without the time (§4.1, §4.2). */
export function deliveredText(
  delivered: number,
  of: number,
  took: string | undefined,
): Text {
  return [
    "Delivered ",
    t.subject(String(delivered)),
    ` of ${count(of, "call")}`,
    ...(took === undefined ? [] : [" in ", t.subject(took)]),
  ];
}

/** W-REPLAY-RUNNING's line (§4.3). */
export function stillRunning(running: number): string {
  return `${count(running, "call")} ${running === 1 ? "is" : "are"} still running after 30s`;
}

export const lostTouch = (hub: string): string =>
  `Lost touch with ${hub} while waiting`;

/** W-REPLAY-RUNNING's detail, when the hub can tell (§4.3). */
export const offlineDetail = (app: string): string =>
  `${app} is offline, so they're queued`;

/** W-REPLAY-RUNNING's fix (§4.3). */
export function runningFix(url: string, offline: boolean): Text {
  return [
    offline
      ? "They go out when it's back, without this command. Follow them at "
      : "They go on without this command. Follow them at ",
    t.link(url),
  ];
}

/** E-REPLAY-FAILED's headline (§4.2). */
export const failedAgain = (n: number): string =>
  `${String(n)} replayed ${n === 1 ? "call" : "calls"} failed again`;

export const FAILED_WHY =
  "The cause may not be fixed yet. Each call is kept, with every attempt.";

/** "… and 14 more" (§4.2, §3). */
export const andMore = (n: number): string => `… and ${String(n)} more`;

/** A skipped call's line under its warning: its event and action (§3). */
export function skippedCall(item: ReplayItem): Text {
  return t.detail(`${item.event}  ${item.app}.${item.action}`);
}

/** "… and 12 more · add --json to list them" (§3). */
export const moreSkipped = (n: number): Text =>
  t.detail(`${andMore(n)} · add --json to list them`);

const callsCant = (n: number): string =>
  `${count(n, "call")} can't be replayed`;

/** What a skip's warning says, for n calls of one code and rule (§3). */
export function skipMessage(
  code: SkipCode,
  n: number,
  facts: { readonly rule: string; readonly event: string | undefined },
): Text {
  switch (code) {
    case "no_input":
      return `${callsCant(n)} with the rules as they ran`;
    case "rule_not_active":
      return [
        callsCant(n),
        ": rule ",
        t.subject(facts.rule),
        " isn't active any more",
      ];
    case "rule_not_matching":
      return [
        callsCant(n),
        ": rule ",
        t.subject(facts.rule),
        ` no longer listens for ${facts.event ?? "their event"}`,
      ];
    case "map_failed":
      return [
        callsCant(n),
        ": the current map of ",
        t.subject(facts.rule),
        ` fails on ${n === 1 ? "its event" : "their events"}`,
      ];
    case "changed":
      return `${count(n, "call")} changed after the plan, so ${n === 1 ? "it wasn't" : "they weren't"} replayed`;
  }
}

/** A skip's fix, with the command to run when there is one (§3). */
export function skipFix(
  code: SkipCode,
  n: number,
  command: Span | undefined,
  problem: string | undefined,
): Text {
  const them = n === 1 ? "it" : "them";
  switch (code) {
    case "no_input":
      return [
        `${n === 1 ? "Its" : "Their"} rule's map failed, so nothing was ever sent. Replay ${them} with the current rules: `,
        ...(command === undefined ? [] : [command]),
      ];
    case "rule_not_active":
    case "rule_not_matching":
      return [
        `Replay ${them} with the rules as they ran: `,
        ...(command === undefined ? [] : [command]),
      ];
    case "map_failed":
      return `${problem === undefined ? "" : `${problem}. `}Fix the map and apply it, then replay again.`;
    case "changed":
      return `Someone may have replayed ${them} first. Nothing more to do.`;
  }
}

/** A map problem as the fix shows it: "$.total: must be a number" (§3). */
export function problemWords(problem: {
  readonly at: string;
  readonly message: string;
}): string {
  const path = problem.at
    .split("/")
    .slice(1)
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"))
    .map((s) => (/^\d+$/u.test(s) ? `[${s}]` : `.${s}`))
    .join("");
  return `$${path}: ${problem.message}`;
}

/** A koopla command whose text is written out, such as "replay evt_…". */
export function kooplaText(args: readonly string[]): Span {
  return {
    role: "koopla",
    text: args.map((a) => (a.includes("…") ? a : shellQuote(a))).join(" "),
  };
}
