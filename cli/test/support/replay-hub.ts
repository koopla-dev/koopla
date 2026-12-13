// A scripted hub for koopla replay's tests (ADR-0024 §10): the plan, the
// start and each read of the replay, on a clock that sleep moves. Its
// bodies are checked against hub-api.schema.json by scriptedHub, and so are
// the requests the command sends.
import type {
  CallAttempt,
  Replay,
  ReplayFailure,
  ReplayItem,
  ReplayProgress,
  ReplayRequest,
  RuleSet,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import { problem, scriptedHub, type Answer, type Route } from "./hub.js";
import { LOCAL } from "./rules-hub.js";

/** 2026-12-07T11:00:00Z, the clock every replay test starts at. */
export const NOW = Date.parse("2026-12-07T11:00:00.000Z");
export const REPLAY_ID = "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S";
export const RULE = "invoice-to-budget";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A distinct event id: evt_01KC2D4F6H8J0K2M4N6P8Q and 4 more characters. */
export function evt(i: number): string {
  let tail = "";
  for (let n = i, k = 0; k < 4; k++, n = Math.floor(n / 32))
    tail = (CROCKFORD[n % 32] ?? "0") + tail;
  return `evt_01KC2D4F6H8J0K2M4N6P8Q${tail}`;
}

/** A distinct call id: call_ and 16 hex characters. */
export const call = (i: number): string =>
  `call_4f2a91c07d3e${i.toString(16).padStart(4, "0")}`;

const minutesAgo = (n: number): string =>
  new Date(NOW - n * 60_000).toISOString();

/** A failed call the replay takes: budget.add_row for invoice-to-budget. */
export function item(i: number, more: Partial<ReplayItem> = {}): ReplayItem {
  return {
    call: call(i),
    event: evt(i),
    receivedAt: minutesAgo(120 - i * 10),
    rule: RULE,
    app: "budget",
    action: "add_row",
    ruleSet: { from: 8, to: 8 },
    reason: "not_retryable",
    attempts: 1,
    last: {
      attempt: 1,
      outcome: "output_invalid",
      startedAt: minutesAgo(120 - i * 10),
      durationMs: 64,
    },
    skip: null,
    ...more,
  };
}

/** The last attempt of a call that failed again. */
export function attempt(more: Partial<CallAttempt> = {}): CallAttempt {
  return {
    attempt: 2,
    startedAt: minutesAgo(0),
    durationMs: 38,
    outcome: "output_invalid",
    version: "3.1.0",
    ...more,
  };
}

/** A call of the replay that failed again. */
export function failure(
  i: number,
  more: Partial<ReplayFailure> = {},
): ReplayFailure {
  return {
    call: call(i),
    event: evt(i),
    app: "budget",
    action: "add_row",
    reason: "not_retryable",
    last: attempt(),
    ...more,
  };
}

/** One read of the replay: how its calls stand, or no answer. */
export type Read =
  | {
      readonly progress: Partial<ReplayProgress>;
      readonly failures?: readonly ReplayFailure[];
    }
  | Answer;

export interface ReplayScript {
  readonly url?: string;
  readonly name?: string;
  /** The plan's calls, or the plan's answer. */
  readonly plan: readonly ReplayItem[] | Answer;
  readonly missing?: readonly string[];
  /** The start's calls (the plan's by default), or its answer. */
  readonly start?: readonly ReplayItem[] | Answer;
  /** Each read in turn; the last repeats. By default all delivered. */
  readonly reads?: readonly Read[];
  /** GET /api/v1/apps/{app}, for the offline check. */
  readonly app?: Answer;
  /** GET /api/v1/events/{id}, for rule_not_matching's event. */
  readonly event?: Answer;
  /** GET /api/v1/rules/revisions/{n}, for current's "was". */
  readonly revisions?: Readonly<Record<number, RuleSet>>;
  readonly hub?: Answer;
}

export interface ReplayHub {
  readonly routes: Record<string, Route>;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

/** A hub that answers a replay as the script says. */
export function replayHub(script: ReplayScript): ReplayHub {
  const url = script.url ?? LOCAL;
  let at = NOW;
  let reads = 0;
  const checkedRequest = (body: unknown): ReplayRequest => {
    const problems = checkHubAPI("ReplayRequest", body);
    if (problems.length > 0)
      throw new Error(
        `the CLI sent a bad ReplayRequest: ${JSON.stringify(problems)}`,
      );
    return body as ReplayRequest;
  };
  const planned = Array.isArray(script.plan)
    ? (script.plan as readonly ReplayItem[])
    : [];
  const started = (request: ReplayRequest): Answer => {
    const start = script.start ?? planned;
    if (!Array.isArray(start)) return start as Answer;
    const calls = start as readonly ReplayItem[];
    const count = calls.filter((c) => c.skip === null).length;
    return {
      status: 201,
      body: {
        replay: replayBody(request, count, { pending: count }, []),
        calls: [...calls],
      },
    };
  };
  let request: ReplayRequest | undefined;
  const routes: Record<string, Route> = {
    [`${url}/api/v1/hub`]: script.hub ?? {
      status: 200,
      body: {
        name: script.name ?? "hub.local",
        version: "0.1.0",
        health: { status: "ok", checks: [] },
        you: { kind: "operator", role: "owner", member: null },
      },
    },
    [`${url}/api/v1/replays/plan`]: (r) => {
      const body = checkedRequest(r.body);
      if (!Array.isArray(script.plan)) return script.plan as Answer;
      return {
        status: 200,
        body: {
          at: new Date(at).toISOString(),
          against: body.against,
          calls: [...planned],
          missing: [...(script.missing ?? [])],
        },
      };
    },
    [`${url}/api/v1/replays`]: (r) => {
      request = checkedRequest(r.body);
      return started(request);
    },
    [`${url}/api/v1/replays/${REPLAY_ID}`]: () => {
      const list = script.reads ?? [{ progress: {} }];
      const read = list[Math.min(reads, list.length - 1)];
      reads++;
      if (read === undefined || !("progress" in read))
        return read ?? { fail: "refused" };
      const start = script.start ?? planned;
      const count = Array.isArray(start)
        ? (start as readonly ReplayItem[]).filter((c) => c.skip === null).length
        : 1;
      const progress = {
        pending: 0,
        sending: 0,
        failed: (read.failures ?? []).length,
        untracked: 0,
        ...read.progress,
      };
      const delivered =
        read.progress.delivered ??
        count -
          progress.pending -
          progress.sending -
          progress.failed -
          progress.untracked;
      return {
        status: 200,
        body: replayBody(
          request ?? { select: {}, against: "original" },
          count,
          { ...progress, delivered },
          read.failures ?? [],
        ),
      };
    },
  };
  if (script.app !== undefined)
    routes[`${url}/api/v1/apps/budget`] = script.app;
  const { event } = script;
  if (event !== undefined)
    for (const c of planned) routes[`${url}/api/v1/events/${c.event}`] = event;
  for (const [n, set] of Object.entries(script.revisions ?? {}))
    routes[`${url}/api/v1/rules/revisions/${n}`] = { status: 200, body: set };
  return {
    routes,
    now: () => at,
    sleep: (ms) => {
      at += ms;
      return Promise.resolve();
    },
  };
}

function replayBody(
  request: ReplayRequest,
  count: number,
  progress: Partial<ReplayProgress>,
  failures: readonly ReplayFailure[],
): Replay {
  return {
    id: REPLAY_ID,
    at: new Date(NOW).toISOString(),
    actor: "operator",
    token: "tok_5d1c0b7e9a2f4c11",
    against: request.against,
    select: request.select,
    count: Math.max(count, 1),
    progress: {
      pending: 0,
      sending: 0,
      delivered: 0,
      failed: 0,
      untracked: 0,
      ...progress,
    },
    failures: [...failures],
  };
}

/** A hub with the replay script, as a fresh fetch and clock per mode. */
export function replayInvocation(script: ReplayScript): {
  readonly fetch: () => ReturnType<typeof scriptedHub>["fetch"];
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
} {
  let hub = replayHub(script);
  return {
    fetch: () => {
      hub = replayHub(script);
      return scriptedHub(hub.routes).fetch;
    },
    now: () => hub.now(),
    sleep: (ms) => hub.sleep(ms),
  };
}

export const tooLarge: Answer = {
  status: 422,
  body: problem(422, "replay_too_large", "More than 1000 failed calls match."),
};
export const nothingToReplay: Answer = {
  status: 409,
  body: problem(409, "nothing_to_replay", "No failed call is left to replay."),
};
export const rulesChanged: Answer = {
  status: 409,
  body: problem(409, "rules_changed", "Rules were applied during the start.", {
    revision: 10,
  }),
};
