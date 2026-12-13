// What koopla dev says, built from facts (spec cli-dev). The model, the
// screen and the log decide when; this file decides the words. Like koopla
// replay, it keeps its own copy of the Events page's words for a delivery
// (spec dashboard-events §1 and §5), which test/commands/dev-words.test.ts
// checks against the outcomes and reasons in hub-api.schema.json.
import type {
  App,
  CallAttempt,
  CallOutcome,
  CompatFinding,
  DeliverySummary,
  CheckProblem,
  ReplayFailure,
  ReplaySkip,
  RulePreview,
} from "@koopla/spec/types";
import {
  clockText,
  count,
  duration,
  t,
  type ClockTime,
  type SymbolName,
  type Text,
} from "../../kit/index.js";
import type { RowStatus } from "./model/status.js";

/**
 * A line said with a symbol: a toast, a start or stop line, a log line.
 * Details follow the subject, joined with " · " on a screen and ", " in a
 * plain log.
 */
export interface Said {
  /** Null for a toast that is only a hint, such as "Press q again to quit". */
  readonly symbol: SymbolName | null;
  readonly subject: Text;
  readonly detail: readonly Text[];
}

const said = (
  symbol: SymbolName | null,
  subject: Text,
  ...detail: readonly Text[]
): Said => ({ symbol, subject, detail });

/** A delivery's reason for failing. */
export type FailReason = NonNullable<DeliverySummary["reason"]>;

// ---------------------------------------------------------------- numbers

/** "38 ms", "1.2 s" from 1,000 ms, and "12 s" from 10 s (spec §6.2). */
export function millis(ms: number): string {
  if (ms < 1_000) return `${String(Math.round(ms))} ms`;
  if (ms < 10_000) return `${(Math.floor(ms / 100) / 10).toFixed(1)} s`;
  return `${String(Math.round(ms / 1_000))} s`;
}

/** "92/m", and from 10000 "12k/m" (spec §5.1, §15). */
export function perMinute(n: number): string {
  return n < 10_000 ? `${String(n)}/m` : `${String(Math.round(n / 1_000))}k/m`;
}

/** "11.4 ev/s", a whole number from 100 (spec §3.1). */
export function rate(perSecond: number): string {
  return perSecond < 100
    ? `${perSecond.toFixed(1)} ev/s`
    : `${String(Math.round(perSecond))} ev/s`;
}

/** "12 min", "3 h": how long an app has been offline (spec §5.2). */
export function offlineFor(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60
    ? `${String(minutes)} min`
    : `${String(Math.round(minutes / 60))} h`;
}

/** "rules/x.yaml:3" (spec §8.2). */
export const fileLine = (file: string, line: number): string =>
  `${file}:${String(line)}`;

// ------------------------------------------------------ starting, stopping

export const STARTING = "Starting a hub";
export const pairing = (app: string): string => `Pairing ${app}`;
export const LOADING = "Loading rules";

/** "✓ Started a hub on localhost:7400  throwaway · nothing is kept…" (§2). */
export function startedLine(hub: string, portTaken: boolean): Said {
  return said(
    "done",
    `Started a hub on ${hub}`,
    "throwaway",
    ...(portTaken ? ["7400 is in use"] : []),
    "nothing is kept after you quit",
  );
}

/** "✓ Joined the dev hub on localhost:7400  started in ~/invoicer · …" (§2). */
export function joinedLine(hub: string, startedIn: string): Said {
  return said(
    "done",
    `Joined the dev hub on ${hub}`,
    `started in ${startedIn}`,
    "it stops when that one quits",
  );
}

/** "✓ Paired shop with localhost:7400  3 actions · 2 events · token in .env.local". */
export function pairedLine(
  app: string,
  hub: string,
  actions: number,
  events: number,
): Said {
  return said(
    "done",
    `Paired ${app} with ${hub}`,
    count(actions, "action"),
    count(events, "event"),
    "token in .env.local",
  );
}

/** "✓ Loaded 14 rules from rules/  watching for changes" (§2). */
export function loadedLine(rules: number, folder: string): Said {
  return said(
    "done",
    `Loaded ${count(rules, "rule")} from ${folder}`,
    "watching for changes",
  );
}

/** W-DEV-NO-MANIFEST (§2). */
export const NO_MANIFEST = {
  message: "No koopla.json here, so no app was paired",
  fix: ["Describe this app first: ", t.koopla("init")] as Text,
} as const;

/** W-DEV-NO-RULES (§2). */
export const noRules = (folder: string) =>
  ({
    message: `No rules in ${folder} yet`,
    fix: "Add a rule file there and it loads when you save it",
  }) as const;

/** "! 1 rule file didn't load · the hub runs without it until it does" (§2). */
export function notLoadedLine(files: number): Said {
  return said(
    "attention",
    `${count(files, "rule file")} didn't load`,
    files === 1
      ? "the hub runs without it until it does"
      : "the hub runs without them until they do",
  );
}

/** E-DEV-HUB-START's title (§2). */
export const HUB_START_FAILED = "Couldn't start a hub";

/** "✓ Stopped the hub on localhost:7400  1204 events in 12m 4s · 41 failed" (§2). */
export function stoppedLine(
  hub: string,
  events: number,
  durationMs: number,
  failed: number,
): Said {
  return said(
    "done",
    `Stopped the hub on ${hub}`,
    `${count(events, "event")} in ${duration(durationMs)}`,
    ...(failed > 0 ? [`${String(failed)} failed`] : []),
  );
}

/** "✓ Left the dev hub on localhost:7400  it keeps running for ~/invoicer" (§2). */
export function leftLine(hub: string, startedIn: string): Said {
  return said(
    "done",
    `Left the dev hub on ${hub}`,
    `it keeps running for ${startedIn}`,
  );
}

/** The closing hint after the stop line: its parts, dim, the command green (§2). */
export const CLOSING: readonly Text[] = [
  "Nothing here is kept",
  [t.koopla("rules", "apply"), " sends your rules to a real hub"],
];

/** E-DEV-HUB-STOPPED (§2). why: the hub's last error, for a hub that failed. */
export function hubStopped(
  hub: string,
  startedIn: string | null,
  why: string | null,
): { readonly title: string; readonly why: string; readonly tryLabel: string } {
  return {
    title: `The dev hub on ${hub} stopped`,
    why:
      why ??
      (startedIn === null
        ? "It stopped answering."
        : `It was started in ${startedIn}, and that koopla dev quit.`),
    tryLabel: "start your own",
  };
}

// --------------------------------------------------------------- status bar

export const TITLE = "koopla dev";
export const ONLINE = "online";
export const RECONNECTING = "reconnecting";

/** "8 apps · 1 offline" (§3.1). */
export function appsSegment(apps: number, offline: number): Text[] {
  return [
    count(apps, "app"),
    ...(offline > 0 ? [`${String(offline)} offline`] : []),
  ];
}

/** "14 rules · 1 file not loaded", or "· 2 paused" (§3.1). */
export function rulesSegment(
  rules: number,
  notLoaded: number,
  paused: number,
): Text[] {
  return [
    count(rules, "rule"),
    ...(notLoaded > 0
      ? [`${count(notLoaded, "file")} not loaded`]
      : paused > 0
        ? [`${String(paused)} paused`]
        : []),
  ];
}

// ----------------------------------------------------------------- help bar

export interface HelpKey {
  readonly key: string;
  readonly label: string;
  /** Under 120 cells (§3.3). */
  readonly short?: string;
}

/** The help bar, in order (§3.3). p's label reads "resume" while paused. */
export function helpBar(paused: boolean): readonly HelpKey[] {
  return [
    { key: "1", label: "apps" },
    { key: "2", label: "events" },
    { key: "3", label: "rules" },
    { key: "/", label: "filter" },
    { key: "p", label: paused ? "resume" : "pause" },
    { key: "r", label: "replay failed", short: "replay" },
    { key: "o", label: "open in browser", short: "open" },
    { key: "?", label: "help" },
    { key: "q", label: "quit" },
  ];
}

/** The help overlay (§4.1): its title, key rows and closing line. */
export const HELP = {
  title: "Keys",
  rows: [
    ["1 2 3", "focus apps, events, rules"],
    ["tab", "next pane · shift+tab goes back"],
    ["↑ ↓  j k", "move the selection"],
    ["pgup pgdn", "a page · g top and live · G bottom"],
    ["enter", "open the app, event or rule"],
    ["esc", "back · closes the filter and this"],
    ["/", "filter events"],
    ["p", "pause or resume the stream"],
    ["r", "replay failed calls for what's selected"],
    ["o", "open what's selected in the dashboard"],
    ["t", "test the selected rule"],
    ["e", "edit the selected rule in $EDITOR"],
    ["q", "quit · press twice · ctrl+c quits at once"],
  ],
  close: "esc close",
} as const;

// -------------------------------------------------------------------- panes

export const PANES = {
  apps: "Apps",
  events: "Live events",
  rules: "Rules",
} as const;

/** "[1] Apps" (§3.2). */
export const paneTitle = (key: string, name: string): string =>
  `[${key}] ${name}`;

export const APPS_FOOTER = "↑↓ select · enter open";
/**
 * Live events' footer: its keys, as each pane's footer names them (§14).
 * The board draws none; the Designer reviews it.
 */
export const EVENTS_FOOTER = "/ filter · p pause · enter open";

/** The right pane's title for an app: "Budget details" (§4). */
export const detailsTitle = (app: string): string => `${app} details`;

/** An app's meta column (§5.1), besides its /m. */
export const APP_META = {
  offline: "offline",
  waiting: "waiting",
  contract: "contract",
} as const;

/** The sparkline of an app with nothing to show (§5.1). */
export const NO_SPARK = "·······";

// -------------------------------------------------------------- app details

/** "web app", "desktop", "mcp" (§5.2), by transport. */
export const APP_KIND: Readonly<Record<App["transport"]["kind"], string>> = {
  http: "web app",
  websocket: "desktop",
  mcp: "mcp",
};

/** How the hub reaches an app (§5.2), by transport. */
export const APP_REACH: Readonly<Record<App["transport"]["kind"], string>> = {
  http: "HTTP + webhooks",
  websocket: "WebSocket, dials out",
  mcp: "MCP tools",
};

/** "Budget v3.1.0 · desktop": the name, then this dim (§5.2). */
export const appVersion = (app: App): string =>
  `v${app.current.version} · ${APP_KIND[app.transport.kind]}`;

/** "○ offline 12 min · 3 calls held" (§5.2). */
export function offlineLine(forMs: number, held: number): Said {
  return said(
    "offline",
    `offline ${offlineFor(forMs)}`,
    ...(held > 0 ? [`${count(held, "call")} held`] : []),
  );
}

/** A paired app that hasn't connected (§5.2). */
export const waitingFor = (app: string) =>
  ({
    title: `Waiting for ${app} to connect`,
    body: "Start it, or restart it if it's running: the SDK reads .env.local when it starts.",
  }) as const;

export const SECTIONS = {
  actions: "ACTIONS",
  events: "EVENTS",
  contract: "CONTRACT",
  lastFive: "LAST 5 MIN",
  payload: "PAYLOAD",
  inputSent: "INPUT SENT",
  input: "INPUT",
  mapProblems: "MAP PROBLEMS",
  attempts: "ATTEMPTS",
  when: "WHEN",
  then: "THEN",
} as const;

export const NONE = "none";

/** An action as the details list it: "add_row()" (§5.2). */
export const actionItem = (name: string): string => `${name}()`;

/** "✓ v2.4.1 passing" (§5.2). */
export const contractPassing = (version: string): Said =>
  said("done", t.good(`v${version} passing`));

/** "✕ v3.1.0 breaks 2 rules" (§5.2). */
export const contractBreaks = (version: string, rules: number): Said =>
  said("failed", t.bad(`v${version} breaks ${count(rules, "rule")}`));

/** "– not checked while offline" (§5.2). */
export const CONTRACT_OFFLINE: Said = said(
  "none",
  t.detail("not checked while offline"),
);

/** "add_row.output.amount": where a finding is (spec cli-test). */
export function findingPath(finding: CompatFinding): string {
  const [, , name = "", part] = finding.at.split("/");
  return [name, ...(part === undefined ? [] : [part]), ...finding.path].join(
    ".",
  );
}

/** The hub's reason, with → as the kit's symbol: "number → string". */
export function findingChange(finding: CompatFinding): Text {
  return finding.reason
    .split(" → ")
    .flatMap((part, i) =>
      i === 0 ? [part] : [" ", t.symbol("flowsTo"), " ", part],
    );
}

/** "… and 2 more · enter to see all" (§5.2). */
export const moreFindings = (n: number): string =>
  `… and ${String(n)} more · enter to see all`;

/** "0 ok  41 failed  p95 41 ms" (§5.2, §8.2): each part its own colour. */
export function lastFive(
  ok: number,
  failed: number,
  p95: number | null,
): Text[] {
  if (ok === 0 && failed === 0) return [t.detail("no calls yet")];
  return [
    t.good(`${String(ok)} ok`),
    failed > 0 ? t.bad(`${String(failed)} failed`) : t.detail("0 failed"),
    t.detail(`p95 ${p95 === null ? "none" : millis(p95)}`),
  ];
}

// -------------------------------------------------------------- live events

/** "holding · 37 new", "paused · 312 new", "paused" (§6.3, §6.4). */
export function eventsState(
  state: "holding" | "paused",
  fresh: number,
): string[] {
  return [state, ...(fresh > 0 ? [`${String(fresh)} new`] : [])];
}

/** The status words of a row (§6.2), at most 16 cells. */
export const STATUS_OUTCOME: Readonly<
  Record<Exclude<CallOutcome, "ok">, string>
> = {
  output_invalid: "schema",
  input_invalid: "input schema",
  app_error: "app error",
  bad_response: "bad response",
  timeout: "timeout",
  unreachable: "unreachable",
  refused: "refused",
  interrupted: "interrupted",
};

/** A failed row's words when its reason, not an outcome, says why (§6.2). */
export const STATUS_REASON: Readonly<
  Record<Exclude<FailReason, "not_retryable" | "attempts_exhausted">, string>
> = {
  mapping_error: "map failed",
  expired: "expired",
  outcome_unknown: "no outcome",
  rule_removed: "rule removed",
};

export interface StatusWords {
  readonly symbol: SymbolName;
  readonly words: string;
}

/** A row's status column (§6.2). */
export function statusWords(status: RowStatus): StatusWords {
  switch (status.kind) {
    case "delivered":
      return {
        symbol: "done",
        words: status.ms === null ? "delivered" : millis(status.ms),
      };
    case "retrying":
      return {
        symbol: "retrying",
        words: `retry ${String(status.attempt)}/${String(status.of)}`,
      };
    case "sending":
      return { symbol: "waiting", words: "sending" };
    case "queued":
      return { symbol: "waiting", words: "queued" };
    case "paused":
      return { symbol: "paused", words: "paused" };
    case "no-rule":
      return { symbol: "none", words: "no rule" };
    case "contract":
      return { symbol: "failed", words: "contract" };
    case "failed":
      return {
        symbol: "failed",
        words: failedWords(status.reason, status.outcome),
      };
  }
}

function failedWords(reason: FailReason, outcome: CallOutcome | null): string {
  switch (reason) {
    case "not_retryable":
    case "attempts_exhausted":
      return outcome === null || outcome === "ok"
        ? "failed"
        : STATUS_OUTCOME[outcome];
    default:
      return STATUS_REASON[reason];
  }
}

/**
 * Words a filter matches besides the status column's (§6.5): "fail",
 * "retry", "no rule" find the rows they name.
 */
export function statusTerms(status: RowStatus): string {
  const words = statusWords(status).words;
  switch (status.kind) {
    case "failed":
    case "contract":
      return `${words} failed`;
    case "retrying":
      return `${words} retrying`;
    default:
      return words;
  }
}

/** The filter line (§6.5): "filter:" dim, the text, the count. */
export const FILTER = {
  label: "filter:",
  escClears: "esc clears",
} as const;
export const matchCount = (n: number): string => `${String(n)} match`;

/** A filter that matches nothing (§6.5). */
export const noMatch = (text: string) =>
  ({
    title: `No events match "${text}"`,
    hint: "esc clears the filter",
  }) as const;

// ------------------------------------------------------------ one event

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

const STATUS_TEXT: Readonly<Record<number, string>> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
};

/** What the words of an attempt need: a CallAttempt, or a row's last. */
export type AttemptFacts = Pick<CallAttempt, "outcome" | "durationMs"> &
  Partial<
    Pick<
      CallAttempt,
      "httpStatus" | "errorCode" | "version" | "reason" | "pinned"
    >
  >;

const version = (v: string | undefined): string =>
  v === undefined ? "" : ` v${v}`;

/** "{last attempt}": how one attempt ended (dashboard-events §5). */
export function attemptWords(a: AttemptFacts): string {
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
      return a.pinned === undefined
        ? `input breaks contract${version(a.version)} · not sent`
        : `input breaks pinned contract v${a.pinned} · not sent`;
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

/** A delivery and what its sub line needs to know about it. */
export interface StepFacts {
  readonly delivery: DeliverySummary;
  /** Its newest attempt in full, when the detail was read. */
  readonly last: AttemptFacts | null;
  /** Its app is offline now. */
  readonly offline: boolean;
  /** dueAt as a local time, when it has one. */
  readonly due: ClockTime | null;
}

/** The attempts of a delivery's run: attempts − replay.base (ADR-0024 §9). */
export const runAttempts = (d: DeliverySummary): number =>
  d.attempts - (d.replay?.base ?? 0);

/**
 * A call step's sub line in the timeline, exactly as the dashboard words it
 * (dashboard-events §5.2). Parts are joined with " · " on the screen; the
 * log joins them with ", ".
 */
export function stepParts(facts: StepFacts): string[] {
  const d = facts.delivery;
  const last = facts.last ?? d.last;
  const lastWords = last === null ? "no attempt recorded" : attemptWords(last);
  const of = String(d.maxAttempts);
  const run = runAttempts(d);
  switch (d.state) {
    case "delivered": {
      const n = (d.last?.attempt ?? d.attempts) - (d.replay?.base ?? 0);
      return n <= 1
        ? [lastWords]
        : [lastWords, `attempt ${String(n)} of ${of}`];
    }
    case "paused":
      return ["rule paused", "held"];
    case "sending":
      return [`sending`, `attempt ${String(Math.max(run, 1))} of ${of}`];
    case "pending": {
      if (run === 0)
        return facts.offline
          ? ["target offline", "queued"]
          : ["sending", `attempt 1 of ${of}`];
      const at = facts.due === null ? "" : ` at ${clockText(facts.due, false)}`;
      return [
        ...(facts.offline ? ["target offline"] : lastWords.split(" · ")),
        `retry ${String(run + 1)} of ${of}${at}`,
      ];
    }
    case "failed":
      return failedParts(d, lastWords, run, of);
  }
}

function failedParts(
  d: DeliverySummary,
  lastWords: string,
  run: number,
  of: string,
): string[] {
  switch (d.reason) {
    case "mapping_error":
      return ["the rule's map failed", "nothing was sent"];
    case "expired":
      return ["expired after 72 h", `${String(run)} of ${of} attempts made`];
    case "outcome_unknown":
      return [
        `no record of attempt ${String(run)}`,
        "not retried, the action isn't idempotent",
      ];
    case "rule_removed":
      return run === 0
        ? ["rule removed while paused", "nothing was sent"]
        : [
            "rule removed while paused",
            `${String(run)} of ${of} attempts made`,
          ];
    case "attempts_exhausted":
      return [
        ...lastWords.split(" · "),
        `gave up after ${String(run)} of ${of}`,
      ];
    default:
      return [...lastWords.split(" · "), `attempt ${String(run)} of ${of}`];
  }
}

/** The event detail's title on the border: "shop.order.paid · 14:28:03" (§7.1). */
export const eventTitle = (name: string, at: ClockTime): Text[] => [
  name,
  clockText(at, false),
];

/** "from Shop · received 14:28:03", the app bold (§7.1). */
export const eventFrom = (app: string, at: ClockTime): Text[] => [
  ["from ", t.subject(app)],
  `received ${clockText(at, false)}`,
];

/** The timeline's steps (§7.1, dashboard-events §5.2). */
export const TIMELINE = {
  received: (at: ClockTime, valid: boolean, version: string | null): Said =>
    valid
      ? said("done", "Received", clockText(at, true), [
          "schema ",
          t.symbol("done"),
        ])
      : said("failed", "Received", clockText(at, true), [
          t.bad("schema "),
          t.symbol("failed"),
          t.bad(version === null ? "" : ` v${version}`),
        ]),
  matched: (rules: readonly string[]): Said =>
    said("done", `Matched ${count(rules.length, "rule")}`, rules.join(", ")),
  matchedNone: (event: string): Said =>
    said("none", "Matched no rule", `No active rule listens for ${event}`),
  notRouted: (app: string, version: string | null): Said =>
    said(
      "failed",
      "Not routed",
      t.bad(
        `The payload breaks ${app}'s contract${version === null ? "" : ` v${version}`}`,
      ),
    ),
} as const;

/** "CALL invoicer.create_invoice · rule invoice-on-order" (§7.1). */
export const callHeading = (route: string, rule: string): Text[] => [
  `CALL ${route}`,
  `rule ${rule}`,
];

/** A delivery with no input (dashboard-events §5.4). */
export function noInput(d: DeliverySummary): string {
  if (d.state === "paused")
    return "Not mapped yet. The rule's map runs when the rule resumes.";
  if (d.reason === "rule_removed") return "Never mapped. Nothing was sent.";
  return "Not mapped yet. The rule's map runs just before the call.";
}

/** "1 · 14:28:03.240 · ✕ output breaks contract v3.1.0" (§7.1). */
export function attemptLine(a: CallAttempt, at: ClockTime): Text[] {
  const words = attemptWords(a);
  return [
    String(a.attempt),
    clockText(at, true),
    [
      t.symbol(a.outcome === "ok" ? "done" : "failed"),
      " ",
      a.pinned === undefined || a.outcome === "input_invalid"
        ? words
        : `${words} · pinned to v${a.pinned}`,
    ],
  ];
}

/** "RESPONSE · attempt 5 · 14:29:10.002" (§7.1). */
export const responseHeading = (attempt: number, at: ClockTime): Text[] => [
  "RESPONSE",
  `attempt ${String(attempt)}`,
  clockText(at, true),
];

export const NO_RESPONSE_BODY = "No response body";
export const DELETED_ATTEMPTS = "Attempt details were deleted after 7 days.";

/** Whether an attempt's outcome left no response body to show. */
export const hasNoBody = (outcome: CallOutcome): boolean =>
  outcome === "timeout" ||
  outcome === "unreachable" ||
  outcome === "refused" ||
  outcome === "input_invalid" ||
  outcome === "interrupted";

/** "… 1.2 MB in all · o opens it in the dashboard" (§7.1). */
export function bodyCut(bytes: number): Text[] {
  const mb = bytes / 1_000_000;
  const size =
    mb >= 1 ? `${mb.toFixed(1)} MB` : `${String(Math.round(bytes / 1_000))} KB`;
  return [`… ${size} in all`, "o opens it in the dashboard"];
}

export const EVENT_LOADING = "Loading the event";
export const eventFailed = (problem: string) =>
  ({
    title: "Couldn't load this event",
    problem,
    retry: "enter tries again",
  }) as const;
export const EVENT_FOOTER = "esc back · r replay failed · e edit rule";

// -------------------------------------------------------------------- rules

/** A rule's meta column (§8.1), besides its /m. */
export const RULE_META = { retrying: "retrying", paused: "paused" } as const;

export const RULES_FOOTER = "t test · e edit in $EDITOR · enter open";
/** One rule's footer: its keys (§14). The board has no rule detail. */
export const RULE_FOOTER = "esc back · t test · e edit in $EDITOR";

/** "rules/invoice-to-budget.yaml didn't load" (§8.1). */
export const didntLoad = (file: string): string => `${file} didn't load`;

/**
 * "line 12 · /map/amount: $.total isn't in shop.order.paid" (§8.1). A file
 * the parser can't read has no pointer: "line 2 · bad indentation".
 */
export const fileProblem = (
  line: number,
  at: string,
  message: string,
): Text[] => [
  `line ${String(line)}`,
  at === "" ? message : `${at}: ${message}`,
];

/** The last line of a file's block (§8.1). */
export const keptRules = (since: ClockTime | null): string =>
  since === null
    ? "The hub runs without it until it loads."
    : `The hub keeps the rules it had at ${clockText(since, false)}.`;

export const moreProblems = (n: number): string => `… and ${String(n)} more`;

/** A rule's state line (§8.2). */
export function ruleState(
  state:
    | { readonly kind: "active"; readonly revision: number }
    | { readonly kind: "manual" }
    | {
        readonly kind: "contract";
        readonly app: string;
        readonly version: string;
      },
  pinned: string | null,
): Said {
  const pin = pinned === null ? [] : [`pinned to v${pinned}`];
  switch (state.kind) {
    case "active":
      return said(
        "live",
        "active",
        `revision ${String(state.revision)}`,
        ...pin,
      );
    case "manual":
      return said("paused", "paused by hand", ...pin);
    case "contract":
      return said(
        "failed",
        t.bad("paused"),
        t.bad(`${state.app} v${state.version} breaks it`),
        ...pin,
      );
  }
}

export const NO_RULES = {
  title: "No rules yet",
  body: "Add a file to rules/ and it loads when you save it.",
} as const;

/** The test (§8.3, dashboard-rules §8). */
export const TEST = {
  heading: (app: string): Text[] => ["TEST", `nothing is sent to ${app}`],
  running: (rule: string): string => `Testing ${rule}`,
  checkPasses: said("done", [
    "Passes the check ",
    t.koopla("rules", "apply"),
    " runs",
  ]),
  checkFails: (problems: number): Said =>
    said("failed", [
      t.koopla("rules", "apply"),
      ` would refuse it: ${count(problems, "problem")}`,
    ]),
  matched: (event: string, at: ClockTime): Said =>
    said("done", `Event matched ${event}`, clockText(at, false)),
  sample: (app: string, version: string): Said =>
    said("done", `Sample built from ${app} v${version}`),
  eventBreaks: (app: string, version: string): Said =>
    said(
      "failed",
      `This event breaks ${app}'s contract v${version}. A real one isn't routed.`,
    ),
  mapped: (fields: number, missing: readonly string[]): Said =>
    said(
      "done",
      `Mapping produced ${count(fields, "field")}`,
      ...(missing.length === 0
        ? []
        : [`${String(missing.length)} gave nothing: ${missing.join(", ")}`]),
    ),
  mapFailed: (failed: readonly string[], of: number): Said =>
    said(
      "failed",
      `Mapping failed on ${String(failed.length)} of ${count(of, "field")}: ${failed.join(", ")}`,
    ),
  inputMatches: (action: string, app: string, version: string): Said =>
    said("done", `Input matches ${action}'s schema in ${app} v${version}`),
  inputFails: (action: string, message: string): Said =>
    said("failed", `Input doesn't match ${action}'s schema: ${message}`),
  notRun: (why: string): Said => said("none", why),
  nothingSent: (app: string): Said =>
    said("none", `Nothing was sent to ${app}.`),
  noInput: "No input: the rule couldn't run on this event.",
  /** Why a step couldn't run (dashboard-rules §8). */
  missing: "The rule couldn't run: its app or event is missing.",
  noMap: "No input to check: the map failed.",
  unchecked: "The input wasn't checked: the rule fails the check.",
  failed: (problem: string): Said =>
    said("failed", "Couldn't run the test", problem),
} as const;

/** The title of a problem the dev hub answers an apply or a test with. */
export const RULES_FAILED = {
  apply: "The dev hub couldn't apply the rules",
  test: "The dev hub couldn't test the rule",
} as const;

/** The title of a problem the dev hub answers r or o with. */
export const VIEW_FAILED = {
  replay: "The dev hub couldn't replay the calls",
  signIn: "The dev hub couldn't make a sign-in link",
} as const;

/** A test step: what it says, and its problems, one per line, red. */
export interface TestStep {
  readonly said: Said;
  readonly problems: readonly string[];
}

/** "invoicer.create_invoice" → ["invoicer", "create_invoice"]. */
function addressParts(address: string): readonly [string, string] {
  const dot = address.indexOf(".");
  return dot < 0
    ? [address, ""]
    : [address.slice(0, dot), address.slice(dot + 1)];
}

/**
 * The steps of a rule's test (§8.3), as the Test run tab derives them from
 * the preview (dashboard-rules §8): the check, the event, the map, the
 * input, and nothing sent. fields: how many the rule's map names;
 * received: the event's time, as a local time.
 */
export function testSteps(
  rule: {
    readonly on: string;
    readonly call: string;
    readonly fields: number;
  },
  preview: RulePreview,
  received: ClockTime | null,
): TestStep[] {
  const [onApp] = addressParts(rule.on);
  const [callApp, action] = addressParts(rule.call);
  const { check, run, against } = preview;
  const where = (p: CheckProblem): string => `${p.at}: ${p.message}`;
  const step = (said: Said, problems: readonly string[] = []): TestStep => ({
    said,
    problems,
  });
  const steps: TestStep[] = [
    check.problems.length === 0
      ? step(TEST.checkPasses)
      : step(TEST.checkFails(check.problems.length), check.problems.map(where)),
  ];
  if (against === undefined) {
    steps.push(step(TEST.notRun(TEST.missing)));
  } else {
    steps.push(
      step(
        against.sample !== undefined
          ? TEST.sample(onApp, against.version)
          : against.valid === false
            ? TEST.eventBreaks(onApp, against.version)
            : received === null
              ? said("done", `Event matched ${rule.on}`)
              : TEST.matched(rule.on, received),
      ),
    );
    const problems = run?.problems ?? [];
    const mapped = problems.filter((p) => p.at.startsWith("/map/"));
    const inputs = problems.filter((p) => p.at.startsWith("/input"));
    const version = check.to?.split("@")[1];
    if (run === undefined) steps.push(step(TEST.notRun(TEST.noMap)));
    else if (mapped.length > 0)
      steps.push(
        step(
          TEST.mapFailed(
            mapped.map((p) => p.at.slice("/map/".length)),
            Math.max(rule.fields, mapped.length),
          ),
          mapped.map((p) => p.message),
        ),
        step(TEST.notRun(TEST.noMap)),
      );
    else {
      steps.push(step(TEST.mapped(Object.keys(run.input).length, run.missing)));
      const [first, ...rest] = inputs;
      if (first !== undefined)
        steps.push(
          step(
            TEST.inputFails(
              action,
              `${first.at.slice("/input".length)} ${first.message}`,
            ),
            rest.map((p) => `${p.at.slice("/input".length)}: ${p.message}`),
          ),
        );
      else if (check.problems.length > 0 && version === undefined)
        steps.push(step(TEST.notRun(TEST.unchecked)));
      else steps.push(step(TEST.inputMatches(action, callApp, version ?? "?")));
    }
  }
  steps.push(step(TEST.nothingSent(callApp)));
  return steps;
}

// ------------------------------------------------------------------- toasts

export const QUIT_AGAIN: Said = said(
  null,
  "Press q again to quit",
  "ctrl+c also works",
);

/** What a replay was asked for, by selection (§7.2). */
export type ReplayScope =
  | { readonly kind: "app"; readonly app: string }
  | { readonly kind: "event"; readonly id: string }
  | { readonly kind: "rule"; readonly rule: string };

export const REPLAY = {
  /** "↻ Replaying 3 calls to budget.add_row", or "· 2 actions" (§7.2). */
  started: (calls: number, actions: readonly string[]): Said => {
    const [only] = actions;
    return actions.length === 1 && only !== undefined
      ? said("retrying", `Replaying ${count(calls, "call")} to ${only}`)
      : said(
          "retrying",
          `Replaying ${count(calls, "call")}`,
          count(actions.length, "action"),
        );
  },
  /** "✓ Delivered 3 of 3 replayed calls in 1.2s" (§7.2). */
  delivered: (delivered: number, of: number, tookMs: number): Said =>
    said(
      "done",
      `Delivered ${String(delivered)} of ${String(of)} replayed ${of === 1 ? "call" : "calls"} in ${duration(tookMs)}`,
    ),
  /** "✕ 2 of 3 replayed calls failed again · output breaks contract v3.1.0" (§7.2). */
  failedAgain: (
    failed: number,
    of: number,
    newest: ReplayFailure | undefined,
  ): Said =>
    said(
      "failed",
      `${String(failed)} of ${String(of)} replayed ${of === 1 ? "call" : "calls"} failed again`,
      ...(newest === undefined ? [] : [failureWords(newest)]),
    ),
  /** "! 1 call can't be replayed · the current map of invoice-to-budget fails on it" (§7.2). */
  skipped: (n: number, code: ReplaySkip["code"], rule: string): Said =>
    said(
      "attention",
      `${count(n, "call")} can't be replayed`,
      skipWhy(code, rule, n),
    ),
  /** "✓ Nothing to replay for Shop", "for this event", "for rule …" (§7.2). */
  nothing: (scope: ReplayScope): Said =>
    said(
      "done",
      scope.kind === "app"
        ? `Nothing to replay for ${scope.app}`
        : scope.kind === "event"
          ? "Nothing to replay for this event"
          : `Nothing to replay for rule ${scope.rule}`,
    ),
  /** E-REPLAY-TOO-LARGE's toast (§7.2). count: when the view can tell. */
  tooLarge: (failed: number | null): Said =>
    said(
      "failed",
      failed === null
        ? "More failed calls than one replay takes"
        : `${String(failed)} failed calls is more than one replay takes`,
      "o opens the Events page",
    ),
  running: said("retrying", "A replay is running", "wait for it to finish"),
  refused: (problem: string): Said =>
    said("failed", "Couldn't replay", problem),
} as const;

function skipWhy(code: ReplaySkip["code"], rule: string, n: number): string {
  const it = n === 1 ? "it" : "them";
  switch (code) {
    case "map_failed":
      return `the current map of ${rule} fails on ${it}`;
    case "rule_not_active":
      return `rule ${rule} isn't active any more`;
    case "rule_not_matching":
      return `rule ${rule} no longer listens for ${n === 1 ? "its event" : "their events"}`;
    case "no_input":
      return `${rule}'s map failed when it ran`;
    case "changed":
      return `${n === 1 ? "it" : "they"} changed after the view read ${it}`;
  }
}

/** How a replayed call that failed again ended (cli-replay §4.2). */
function failureWords(f: ReplayFailure): string {
  switch (f.reason) {
    case "expired":
      return "expired after 72 h";
    case "outcome_unknown":
      return "outcome unknown";
    case "mapping_error":
      return "the rule's map failed";
    case "rule_removed":
      return "rule removed";
    default:
      return f.last === null ? "failed" : attemptWords(f.last);
  }
}

export const RULES = {
  /** "✓ Applied rules/x.yaml · 1 rule changed", or "Applied 3 rule files · …" (§8.5). */
  applied: (
    files: readonly string[],
    changed: number,
    added: number,
    removed: number,
  ): Said => {
    const [only] = files;
    return said(
      "done",
      files.length === 1 && only !== undefined
        ? `Applied ${only}`
        : `Applied ${count(files.length, "rule file")}`,
      ...(changed > 0 ? [`${count(changed, "rule")} changed`] : []),
      ...(added > 0 ? [`${String(added)} added`] : []),
      ...(removed > 0 ? [`${String(removed)} removed`] : []),
    );
  },
  /** "✕ rules/x.yaml:12 didn't load · $.total isn't in shop.order.paid" (§8.5). */
  didntLoad: (file: string, line: number, message: string): Said =>
    said("failed", `${fileLine(file, line)} didn't load`, message),
  /** "✕ invoice-to-budget would break · budget.add_row.input.amount number → string" (§8.5). */
  wouldBreak: (rule: string, what: Text): Said =>
    said("failed", `${rule} would break`, what),
} as const;

export const APPS = {
  /** "✓ Budget published v3.1.1 · all 2 rules compatible" (§8.5). */
  published: (app: string, version: string, rules: number): Said =>
    said(
      "done",
      `${app} published v${version}`,
      rules === 0
        ? "no rules use it"
        : rules === 1
          ? "its 1 rule is compatible"
          : `all ${String(rules)} rules compatible`,
    ),
  /**
   * "✕ Budget v3.1.0 breaks 2 rules · paused invoice-to-budget" (§8.5):
   * the rules its contract pauses, then those this publish paused, which
   * leaves out a rule already paused by hand.
   */
  breaks: (
    app: string,
    version: string,
    breaks: number,
    paused: readonly string[],
  ): Said =>
    said(
      "failed",
      `${app} v${version} breaks ${count(breaks, "rule")}`,
      ...(paused.length === 0 ? [] : [`paused ${paused.join(", ")}`]),
    ),
  /** "○ Budget went offline · its calls wait until it's back" (§8.5). */
  offline: (app: string): Said =>
    said("offline", `${app} went offline`, "its calls wait until it's back"),
  /** "● Budget is back online · 3 held calls going out" (§8.5). */
  back: (app: string, held: number): Said =>
    said(
      "live",
      `${app} is back online`,
      ...(held > 0
        ? [`${String(held)} held ${held === 1 ? "call" : "calls"} going out`]
        : []),
    ),
  /** The log's "budget connected  v3.1.0, desktop" (§13.1). */
  connected: (app: App): Said =>
    said(
      "live",
      `${app.app} connected`,
      `v${app.current.version}`,
      APP_KIND[app.transport.kind],
    ),
} as const;

/** "→ Opened http://localhost:7400/apps/budget" (§9). */
export const opened = (url: string): Said =>
  said("flowsTo", t.good(`Opened ${url}`));

/** "! Can't open a browser here · http://…" (§9). */
export const cantOpen = (url: string): Said =>
  said("attention", "Can't open a browser here", url);

/** "! Set $EDITOR to edit from here · rules/x.yaml:3" (§8.4). */
export const editorUnset = (file: string, line: number): Said =>
  said("attention", "Set $EDITOR to edit from here", fileLine(file, line));

// ----------------------------------------------------------- empty states

export const EMPTY = {
  apps: {
    title: "No apps yet",
    body: [
      "Run ",
      t.koopla("dev"),
      " in an app's folder and it joins this hub.",
    ] as Text,
  },
  events: {
    title: "No events yet",
    body: "Events show up here the moment an app publishes one.",
    noRules: "no rules yet, so nothing is routed",
  },
} as const;

/** The narrow-terminal line (§11). */
export function tooSmall(columns: number, rows: number): Said {
  return said(
    "attention",
    `The terminal is ${String(columns)}×${String(rows)}`,
    "koopla dev needs 100×24 for the full view, so it prints a log",
  );
}

// ------------------------------------------------------------------ the log

/** A failed attempt with another due, in the log (§13.1). */
export function retryParts(
  last: AttemptFacts | null,
  next: number,
  of: number,
  due: ClockTime | null,
): string[] {
  return [
    ...(last === null ? [] : attemptWords(last).split(" · ")),
    `retry ${String(next)} of ${String(of)}${due === null ? "" : ` at ${clockText(due, false)}`}`,
  ];
}

/** A delivered call's details in the log (§13.1). */
export function deliveredParts(d: DeliverySummary): string[] {
  const run = (d.last?.attempt ?? d.attempts) - (d.replay?.base ?? 0);
  return [
    d.last === null ? "delivered" : `delivered in ${millis(d.last.durationMs)}`,
    ...(run > 1 ? [`attempt ${String(run)} of ${String(d.maxAttempts)}`] : []),
    ...(d.replay === null ? [] : ["replayed"]),
  ];
}

/** An event with no delivery, in the log (§13.1). */
export const NO_RULE_PARTS: readonly string[] = ["no rule listens for it"];

/** An event that broke its contract, in the log (§13.1). */
export const contractParts = (
  app: string,
  version: string | null,
): string[] => [
  `breaks ${app}'s contract${version === null ? "" : ` v${version}`}`,
  "not routed",
];

/** A file that didn't load, in the log (§13.1). */
export const notLoadedParts = (line: number | null): string[] =>
  line === null ? [] : [`line ${String(line)}`];
