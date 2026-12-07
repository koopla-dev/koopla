// koopla replay: runs failed calls again (ADR-0024 §10, spec cli-replay). It
// follows rules apply's session: find the hub and the token, plan, show the
// plan, ask, start, then wait for the result. Nothing is replayed before
// the yes.
import type {
  Replay,
  ReplayItem,
  ReplayPlan,
  ReplayStarted,
} from "@koopla/spec/types";
import { readEnvFile } from "../../env-file.js";
import {
  HubClient,
  ReplayRefusedError,
  TIMEOUTS,
  unreachableContext,
  type Candidate,
  type RequestOptions,
} from "../../hub/index.js";
import {
  count,
  duration,
  t,
  type JsonObject,
  type JsonValue,
  type Row,
  type Span,
  type Text,
  type Ui,
  type Warning,
} from "../../kit/index.js";
import {
  asOperator,
  operatorOf,
  warnPlainHttp,
  type TokenSource,
} from "../../operator.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
  type Result,
} from "../../router/index.js";
import { ago } from "../rules/copy.js";
import {
  againstWords,
  AUDIT_LINE,
  auditLink,
  confirmQuestion,
  deliveredText,
  docsHint,
  FINDING,
  foundDetails,
  foundText,
  kooplaText,
  lostTouch,
  NOTHING,
  NOTHING_REPLAYED,
  nothingDetail,
  notWaiting,
  offlineDetail,
  planSummary,
  planTitle,
  problemWords,
  runningFix,
  skipFix,
  skipMessage,
  skippedCall,
  moreSkipped,
  startedDetail,
  startedText,
  STARTING,
  stillRunning,
  waitingLabel,
  whyOf,
  failureWords,
  type SkipCode,
} from "./copy.js";
import {
  couldntReplay,
  ReplayFailedError,
  ReplayRulesChangedError,
  ReplayTooLargeError,
  startTimedOut,
} from "./errors.js";
import { commandArgs, selectionOf, type ReplayInput } from "./select.js";
import { running, waitFor } from "./wait.js";

/** How many skipped calls a warning lists by id (§3). */
const SKIPPED_SHOWN = 5;

const flags = {
  app: {
    type: "string",
    value: "<app>",
    help: "Only failed calls that involve this app",
  },
  rule: {
    type: "string",
    value: "<rule>",
    help: "Only failed calls for this rule",
  },
  since: {
    type: "string",
    value: "<when>",
    help: "Events received since: a time, or 30m, 2h or 3d",
  },
  until: {
    type: "string",
    value: "<when>",
    help: "Events received before: a time, or 30m, 2h or 3d",
  },
  all: { type: "boolean", help: "Every failed call on the hub" },
  against: {
    type: "string",
    value: "<rules>",
    help: "original (default): the rules as they ran. current: the rules the hub runs now",
  },
  "no-wait": {
    type: "boolean",
    help: "Start the replay, then exit without the result",
  },
  hub: {
    type: "string",
    value: "<url>",
    help: "The hub to replay on (default: KOOPLA_HUB, .env.local, then localhost:7400)",
  },
} as const;

type Flags = typeof flags;

export const replay = defineCommand({
  path: ["replay"],
  group: "hub",
  summary: "Run failed calls again",
  args: [{ name: "id", help: "Event or call ids, up to 100", repeats: true }],
  flags,
  run: async (ctx) => session(ctx),
});

/** The hub, as the session reaches it. */
interface Connection {
  readonly client: HubClient;
  readonly hub: string;
  readonly candidate: Candidate;
  /** The koopla arguments to run again, for an address that's down. */
  readonly argv: readonly string[];
  readonly tokenSource: TokenSource;
  /** The hub's name: hub.local. */
  readonly name: string;
}

async function session(ctx: Context<Flags>) {
  const { ui } = ctx;
  const input: ReplayInput = {
    ids: ctx.args,
    app: ctx.flags.app,
    rule: ctx.flags.rule,
    since: ctx.flags.since,
    until: ctx.flags.until,
    all: ctx.flags.all === true,
    against: ctx.flags.against,
    hub: ctx.flags.hub,
  };
  // 1. The selection, then the hub and the token, before anything prints.
  const { request, ids } = selectionOf(input, ctx.now(), ctx.env["TZ"]);
  const again = kooplaText(commandArgs(input));
  const connection = await connect(ctx, input);
  const { client, hub, name } = connection;
  const base = {
    hub,
    against: request.against,
    select: request.select as JsonObject,
  };

  // 2. The plan, under "Finding failed calls".
  const plan = await ui.step(FINDING, () =>
    asOperator(connection, () =>
      refused(input, again, name, () =>
        client.replayPlan(request, {
          timeout: TIMEOUTS.replay,
          unreachable: unreachableOf(connection),
          failed: couldntReplay(name),
        }),
      ),
    ),
  );
  const result = (parts: {
    readonly replay?: Replay;
    readonly calls?: readonly ReplayItem[];
    readonly waited?: Replay | undefined;
  }): Result => ({
    ...base,
    replay: parts.replay?.id ?? null,
    replayed: parts.replay?.count ?? 0,
    calls: (parts.calls ?? plan.calls).map(callJson),
    missing: [...plan.missing],
    progress: parts.waited === undefined ? null : progressJson(parts.waited),
    failures:
      parts.waited === undefined
        ? null
        : parts.waited.failures.map(failureJson),
  });

  // 3. Nothing found, or the find line, the skips and the plan.
  if (plan.calls.length === 0) {
    ui.line("done", NOTHING, [
      nothingDetail(
        ids.length > 0 ? { kind: "ids", ids } : { kind: "filter", hub: name },
      ),
    ]);
    ui.note(docsHint());
    return done(result({}));
  }
  ui.line(
    "done",
    foundText(plan.calls.length, name),
    foundLine(plan, ctx.now()),
    {
      spaced: true,
    },
  );
  const fixes = await warnSkips(ui, connection, input, plan.calls, false);
  const toReplay = plan.calls.filter((c) => c.skip === null);
  if (toReplay.length === 0) {
    ui.next(fixes, { said: true });
    ui.blank();
    ui.line("done", NOTHING, [
      nothingDetail({ kind: "skipped", calls: plan.calls.length }),
    ]);
    ui.note(docsHint());
    return done(result({}));
  }
  await showPlan(ui, connection, plan, toReplay);
  const yes = await ui.confirm({
    message: confirmQuestion(toReplay.length, name),
    default: false,
  });
  if (!yes) {
    ui.next(fixes, { said: true });
    ui.blank();
    ui.aside(NOTHING_REPLAYED, { quiet: true });
    ui.note(docsHint());
    return done(result({}));
  }

  // 4. The start: the hub selects again.
  ui.blank();
  const startedAt = ctx.now();
  let started: ReplayStarted;
  try {
    started = await ui.step(STARTING, () =>
      asOperator(connection, () =>
        refused(input, again, name, () =>
          client.startReplay(request, {
            timeout: TIMEOUTS.replay,
            unreachable: (reason) =>
              reason === "timeout"
                ? startTimedOut(name, again)
                : unreachableOf(connection)(reason),
            failed: couldntReplay(name),
          }),
        ),
      ),
    );
  } catch (error) {
    if (
      error instanceof ReplayRefusedError &&
      error.conflict === "nothing_to_replay"
    ) {
      ui.next(fixes, { said: true });
      ui.line("done", NOTHING, [nothingDetail({ kind: "at-start" })]);
      ui.note(docsHint());
      return done(result({}));
    }
    throw error;
  }
  const replayed = started.calls.filter((c) => c.skip === null);
  const planned = new Set(toReplay.map((c) => c.call));
  const took = new Set(replayed.map((c) => c.call));
  ui.line(
    "done",
    startedText(started.replay.id),
    startedDetail(
      started.replay.count,
      replayed.filter((c) => !planned.has(c.call)).length,
      toReplay.filter((c) => !took.has(c.call)).length,
    ),
    { spaced: true },
  );
  const changedFixes = await warnSkips(
    ui,
    connection,
    input,
    started.calls,
    true,
  );
  const startedResult = (waited?: Replay): Result =>
    result({ replay: started.replay, calls: started.calls, waited });
  const follow = followUrl(hub, input, replayed);

  // 5. --no-wait, or the wait and its result.
  if (ctx.flags["no-wait"] === true) {
    ui.next([...fixes, ...changedFixes], { said: true });
    ui.aside(notWaiting(follow), { quiet: true });
    ui.note(AUDIT_LINE, { link: auditLink(hub) });
    return done(startedResult());
  }
  const waited = await ui.step(
    waitingLabel(started.replay.count, undefined),
    (step) =>
      asOperator(connection, () =>
        waitFor({
          read: () =>
            client.replay(started.replay.id, {
              timeout: TIMEOUTS.read,
              failed: couldntReplay(name),
            }),
          now: ctx.now,
          sleep: ctx.sleep,
          step,
          hub: name,
          calls: started.replay.count,
          started: startedAt,
        }),
      ),
  );
  const last = waited.replay;
  const progress = last?.progress;
  const delivered = progress?.delivered ?? 0;
  const failedAgain = progress?.failed ?? 0;
  const stillGoing = last === undefined ? 0 : running(last);
  if (waited.settled && failedAgain === 0)
    ui.line(
      "done",
      deliveredText(delivered, started.replay.count, duration(waited.took)),
    );
  else if (delivered > 0)
    ui.line("done", deliveredText(delivered, started.replay.count, undefined));
  if (waited.lost || stillGoing > 0) {
    const offline = waited.lost
      ? undefined
      : await offlineApp(connection, replayed);
    ui.warn({
      code: "W-REPLAY-RUNNING",
      message: waited.lost ? lostTouch(name) : stillRunning(stillGoing),
      ...(offline === undefined ? {} : { context: [offlineDetail(offline)] }),
      fix: runningFix(
        offline === undefined ? follow : eventsUrl(hub, { app: offline }),
        offline !== undefined,
      ),
      details: {
        running: stillGoing,
        lost: waited.lost,
        offline: offline ?? null,
      },
    });
  }
  if (failedAgain > 0 && last !== undefined) {
    const fix = kooplaText(commandArgs(input));
    ui.next([...fixes, ...changedFixes, { command: fix }], { said: true });
    return failed(
      startedResult(last),
      new ReplayFailedError({
        count: failedAgain,
        failures: last.failures,
        seeWhy: seeWhyUrl(hub, input, last),
        again: fix,
      }),
    );
  }
  ui.next([...fixes, ...changedFixes], { said: true });
  ui.note(AUDIT_LINE, { link: auditLink(hub) });
  return done(startedResult(last));
}

/** Reads .env.local, the hub and the token, then the hub's name. */
async function connect(
  ctx: Context<Flags>,
  input: ReplayInput,
): Promise<Connection> {
  const envFile = await readEnvFile(ctx.cwd);
  const operator = operatorOf(
    ctx.flags.hub,
    ctx.env,
    envFile,
    "replay",
    "replay calls",
  );
  const { hub } = operator.candidate;
  const client = new HubClient(hub, {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command: { name: "replay", argv: commandArgs(input) },
    token: operator.token,
  });
  warnPlainHttp(ctx.ui, hub);
  const partial = {
    client,
    hub,
    candidate: operator.candidate,
    argv: commandArgs(input),
    tokenSource: operator.tokenSource,
  };
  const { name } = await asOperator(partial, () =>
    client.hubInfo({
      timeout: TIMEOUTS.read,
      unreachable: unreachableOf(partial),
    }),
  );
  return { ...partial, name };
}

/** The copy for an address that doesn't answer, by where it came from. */
function unreachableOf(
  connection: Pick<Connection, "candidate" | "argv">,
): NonNullable<RequestOptions["unreachable"]> {
  return () =>
    unreachableContext(connection.candidate, {
      name: "replay",
      argv: connection.argv,
    });
}

/** Turns the hub's replay_too_large and rules_changed into their errors. */
async function refused<T>(
  input: ReplayInput,
  again: Span,
  hub: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ReplayRefusedError) {
      if (error.conflict === "replay_too_large")
        throw new ReplayTooLargeError(input);
      if (error.conflict === "rules_changed")
        throw new ReplayRulesChangedError(hub, again);
    }
    throw error;
  }
}

/** The find line's details: where the calls came from and the oldest. */
function foundLine(plan: ReplayPlan, now: number): Text[] {
  const events = [...new Set(plan.calls.map((c) => c.event))];
  const oldest = Math.min(...plan.calls.map((c) => Date.parse(c.receivedAt)));
  return foundDetails(events, ago(oldest, now));
}

/** A group of skips: one warning (§3). */
interface SkipGroup {
  readonly code: SkipCode;
  readonly rule: string;
  readonly calls: ReplayItem[];
}

const SKIP_ORDER: readonly SkipCode[] = [
  "no_input",
  "rule_not_active",
  "rule_not_matching",
  "map_failed",
  "changed",
];

/**
 * One warning per skip code and rule (§3), before the plan, or after the
 * start for changed. Returns the fix commands, for --json's next.
 */
async function warnSkips(
  ui: Ui,
  connection: Connection,
  input: ReplayInput,
  calls: readonly ReplayItem[],
  started: boolean,
): Promise<{ readonly command: Span }[]> {
  const groups: SkipGroup[] = [];
  for (const call of calls) {
    const skip = call.skip;
    if (skip === null || (skip.code === "changed") !== started) continue;
    // no_input and changed don't name a rule, so one warning holds them all.
    const rule =
      skip.code === "no_input" || skip.code === "changed" ? "" : call.rule;
    const group = groups.find((g) => g.code === skip.code && g.rule === rule);
    if (group === undefined)
      groups.push({ code: skip.code, rule, calls: [call] });
    else group.calls.push(call);
  }
  groups.sort(
    (a, b) =>
      SKIP_ORDER.indexOf(a.code) - SKIP_ORDER.indexOf(b.code) ||
      (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0),
  );
  const fixes: { readonly command: Span }[] = [];
  for (const group of groups) {
    const n = group.calls.length;
    const [first] = group.calls;
    if (first === undefined) continue;
    const flipped =
      group.code === "no_input"
        ? kooplaText(commandArgs(input, { against: "current", short: true }))
        : group.code === "rule_not_active" || group.code === "rule_not_matching"
          ? kooplaText(commandArgs(input, { against: undefined, short: true }))
          : undefined;
    if (flipped !== undefined)
      fixes.push({
        command: kooplaText(
          commandArgs(input, {
            against: group.code === "no_input" ? "current" : undefined,
          }),
        ),
      });
    const problem = first.skip?.problems?.[0];
    const event =
      group.code === "rule_not_matching"
        ? await eventName(connection, first.event)
        : undefined;
    const warning: Warning = {
      code: "W-REPLAY-SKIPPED",
      message: skipMessage(group.code, n, { rule: group.rule, event }),
      items: [
        ...group.calls.slice(0, SKIPPED_SHOWN).map(skippedCall),
        ...(n > SKIPPED_SHOWN ? [moreSkipped(n - SKIPPED_SHOWN)] : []),
      ],
      fix: skipFix(
        group.code,
        n,
        flipped,
        problem === undefined ? undefined : problemWords(problem),
      ),
      details: {
        skip: group.code,
        rule: group.rule === "" ? null : group.rule,
        calls: group.calls.map((c) => c.call),
      },
    };
    ui.warn(warning);
  }
  return fixes;
}

/** "shop.order.paid": the event a call came from, when the hub says. */
async function eventName(
  connection: Connection,
  id: string,
): Promise<string | undefined> {
  try {
    const detail = await connection.client.event(id, {
      timeout: TIMEOUTS.read,
    });
    return `${detail.app}.${detail.event}`;
  } catch {
    // Only words depend on it: the warning says "their event".
    return undefined;
  }
}

/** The plan section, the summary and a blank line before the question. */
async function showPlan(
  ui: Ui,
  connection: Connection,
  plan: ReplayPlan,
  toReplay: readonly ReplayItem[],
): Promise<void> {
  const revision = Math.max(...toReplay.map((c) => c.ruleSet.to));
  const was =
    plan.against === "current"
      ? await actionsBefore(connection, toReplay)
      : new Map<string, string>();
  ui.blank();
  ui.section(
    planTitle(connection.name, againstWords(plan.against, revision)),
    [],
    { indent: 4 },
  );
  ui.blank();
  ui.section(null, planRows(plan, toReplay, was), { indent: 2 });
  ui.blank();
  ui.aside(planSummary(toReplay.length, plan.calls.length - toReplay.length), {
    quiet: true,
  });
  ui.blank();
}

/**
 * For current: the action each rule called in the revision a call ran
 * under, by "rule@revision", when it differs from what the replay calls.
 */
async function actionsBefore(
  connection: Connection,
  calls: readonly ReplayItem[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const revisions = [
    ...new Set(
      calls
        .filter((c) => c.ruleSet.from !== c.ruleSet.to)
        .map((c) => c.ruleSet.from),
    ),
  ];
  await Promise.all(
    revisions.map(async (revision) => {
      try {
        const set = await connection.client.ruleRevision(revision, {
          timeout: TIMEOUTS.read,
        });
        for (const rule of set.rules) {
          const call = (rule.definition as { readonly call?: unknown }).call;
          if (typeof call === "string")
            out.set(`${rule.rule}@${String(revision)}`, call);
        }
      } catch {
        // Only the "was" detail depends on it.
      }
    }),
  );
  return out;
}

/** One row per target action, most calls first, then by name (§1). */
function planRows(
  plan: ReplayPlan,
  calls: readonly ReplayItem[],
  was: ReadonlyMap<string, string>,
): Row[] {
  const groups = new Map<string, ReplayItem[]>();
  for (const call of calls) {
    const key = `${call.app}.${call.action}`;
    groups.set(key, [...(groups.get(key) ?? []), call]);
  }
  return [...groups.entries()]
    .sort(
      ([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : a > b ? 1 : 0),
    )
    .map(([action, group]): Row => {
      const rules = [...new Set(group.map((c) => c.rule))].sort();
      const before = [
        ...new Set(
          group.flatMap((c) => {
            const old = was.get(`${c.rule}@${String(c.ruleSet.from)}`);
            return old === undefined || old === action ? [] : [old];
          }),
        ),
      ];
      const froms = [
        ...new Set(
          group
            .filter((c) => c.ruleSet.from !== c.ruleSet.to)
            .map((c) => c.ruleSet.from),
        ),
      ].sort((a, b) => a - b);
      const to = group[0]?.ruleSet.to ?? 0;
      const ruleText = t.detail(
        rules.length === 1
          ? `rule ${rules[0] ?? ""}`
          : `rules ${rules.join(", ")}`,
      );
      const revisionText: Text[] =
        plan.against === "current" && froms.length > 0
          ? [
              [
                t.detail(`revision ${froms.join(", ")}`),
                " ",
                t.symbol("flowsTo"),
                " ",
                t.detail(String(to)),
              ],
            ]
          : [];
      const whys = [
        ...new Set(group.map((c) => whyOf(c.reason, c.last?.outcome))),
      ];
      return {
        cells: [
          action,
          [
            t.detail(count(group.length, "call")),
            ...(before.length > 0
              ? [t.detail(`was ${before.join(", ")}`)]
              : []),
          ],
        ],
        details: [ruleText, ...revisionText, t.detail(whys.join(", "))],
      };
    });
}

/** The app every running call waits for, when it is offline (§4.3). */
async function offlineApp(
  connection: Connection,
  replayed: readonly ReplayItem[],
): Promise<string | undefined> {
  const apps = [...new Set(replayed.map((c) => c.app))];
  const [only] = apps;
  if (apps.length !== 1 || only === undefined) return undefined;
  try {
    const app = await connection.client.app(only, { timeout: TIMEOUTS.read });
    return app.presence.status === "offline" ? only : undefined;
  } catch {
    // The warning holds without it.
    return undefined;
  }
}

/** The Events page, filtered as the replay was (§4.3, §4.4). */
function followUrl(
  hub: string,
  input: ReplayInput,
  replayed: readonly ReplayItem[],
): string {
  const events = [...new Set(replayed.map((c) => c.event))];
  const [only] = events;
  if (events.length === 1 && only !== undefined)
    return eventsUrl(hub, { event: only });
  return eventsUrl(hub, { app: input.app, rule: input.rule });
}

/** "See why": the first failure's event, or the failed calls (§4.2). */
function seeWhyUrl(hub: string, input: ReplayInput, last: Replay): string {
  const events = [...new Set(last.failures.map((f) => f.event))];
  const [only] = events;
  if (
    events.length === 1 &&
    only !== undefined &&
    last.failures.length === last.progress.failed
  )
    return eventsUrl(hub, { event: only });
  return eventsUrl(hub, { app: input.app, rule: input.rule, status: "failed" });
}

function eventsUrl(
  hub: string,
  query: Readonly<Record<string, string | undefined>>,
): string {
  const params = Object.entries(query).flatMap(([key, value]) =>
    value === undefined || value === ""
      ? []
      : [`${key}=${encodeURIComponent(value)}`],
  );
  return `${hub}/events${params.length === 0 ? "" : `?${params.join("&")}`}`;
}

function callJson(c: ReplayItem): JsonObject {
  return {
    call: c.call,
    event: c.event,
    received_at: c.receivedAt,
    rule: c.rule,
    app: c.app,
    action: c.action,
    rule_set: { from: c.ruleSet.from, to: c.ruleSet.to },
    reason: c.reason,
    attempts: c.attempts,
    skip:
      c.skip === null
        ? null
        : {
            code: c.skip.code,
            problems: (c.skip.problems ?? []).map((p): JsonValue => ({
              code: p.code,
              at: p.at,
              message: p.message,
            })),
          },
  };
}

function progressJson(r: Replay): JsonObject {
  return { ...r.progress };
}

function failureJson(f: Replay["failures"][number]): JsonObject {
  return {
    call: f.call,
    event: f.event,
    app: f.app,
    action: f.action,
    reason: f.reason,
    outcome: f.last?.outcome ?? null,
    message: plainWords(failureWords(f)),
  };
}

/** Words as JSON gives them: the separator as ", ". */
function plainWords(text: Text): string {
  if (typeof text === "string") return text;
  if ("role" in text) return text.text;
  return text
    .map((part, i) =>
      typeof part === "string" ? part : `${i > 0 ? ", " : ""}${part.text}`,
    )
    .join("");
}
