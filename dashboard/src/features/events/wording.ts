// Every string the Events spec gives a status, a delivery or a timeline step
// (BORG-405 spec §1 and §5). The Events page and the Overview panels both
// read them from here.
import type {
  CallAttempt,
  CallOutcome,
  DeliveryDetail,
  DeliverySummary,
  EventSummary,
} from "@koopla/spec/types";
import { hoursMinutesSeconds } from "../../ui/time.js";

/** How a pill is coloured: by the row's or the delivery's status. */
export type PillTone =
  "delivered" | "retrying" | "pending" | "paused" | "unmatched" | "failed";

/** A status pill: a glyph that is aria-hidden, its text and its words. */
export interface Pill {
  glyph: string;
  text: string;
  /** What a screen reader hears, in the row's or the line's name. */
  spoken: string;
  tone: PillTone;
}

/** Apps that ["apps"] reports offline, by id. */
export type OfflineApps = ReadonlySet<string>;

/**
 * A duration as the spec writes it: "38 ms", "1.2 s" from 1,000 ms, and
 * "12 s" from 10 s.
 */
export function millis(ms: number): string {
  if (ms < 1_000) return `${String(Math.round(ms))} ms`;
  if (ms < 10_000) return `${(Math.floor(ms / 100) / 10).toFixed(1)} s`;
  return `${String(Math.round(ms / 1_000))} s`;
}

/** Where a delivery is, derived from its stored state (ADR-0015 §2). */
export type DeliveryPhase =
  "delivered" | "failed" | "paused" | "retrying" | "sending" | "queued";

/**
 * The attempts of a delivery's current run: all of them before a replay,
 * and those since its latest replay after one (ADR-0024 §2, spec §12.1).
 */
export function runAttempts(d: DeliverySummary): number {
  return d.attempts - (d.replay?.base ?? 0);
}

/**
 * A delivery's phase. Retrying is a second or later attempt of its run,
 * waited for or in flight. A first attempt that waits for an offline app is
 * queued. Paused waits for its rule to resume (ADR-0022 §6).
 */
export function phaseOf(
  d: DeliverySummary,
  offline: OfflineApps,
): DeliveryPhase {
  switch (d.state) {
    case "delivered":
      return "delivered";
    case "failed":
      return "failed";
    case "paused":
      return "paused";
    case "pending":
      if (runAttempts(d) >= 1) return "retrying";
      return offline.has(d.app) ? "queued" : "sending";
    case "sending":
      return runAttempts(d) >= 2 ? "retrying" : "sending";
  }
}

/** The attempt of the run being made or waited for: "2" of "2/5". */
function attemptNumber(d: DeliverySummary): number {
  return d.state === "pending" ? runAttempts(d) + 1 : runAttempts(d);
}

const retrying = (d: DeliverySummary): Pill => {
  const n = String(attemptNumber(d));
  const of = String(d.maxAttempts);
  return {
    glyph: "↻",
    text: `retrying ${n}/${of}`,
    spoken: `retrying, attempt ${n} of ${of}`,
    tone: "retrying",
  };
};

const waiting = (queued: boolean): Pill => ({
  glyph: "◌",
  text: queued ? "queued" : "sending",
  spoken: queued ? "queued" : "sending",
  tone: "pending",
});

const delivered = (ms: number | undefined): Pill => {
  const took = ms === undefined ? undefined : millis(ms);
  return {
    glyph: "✓",
    text: took ?? "delivered",
    spoken: took === undefined ? "delivered" : `delivered in ${took}`,
    tone: "delivered",
  };
};

/** A call delivered on replay (spec §12.2), in the delivered pill's colours. */
export const REPLAYED: Pill = {
  glyph: "✓",
  text: "replayed",
  spoken: "delivered on replay",
  tone: "delivered",
};

const failed = (why?: string): Pill => ({
  glyph: "✕",
  text: why ?? "failed",
  spoken: why === undefined ? "failed" : `failed: ${why}`,
  tone: "failed",
});

const UNMATCHED: Pill = {
  glyph: "–",
  text: "no rule",
  spoken: "no rule matched",
  tone: "unmatched",
};

/**
 * A delivery held while its rule is paused. It runs when the rule resumes:
 * never the board's "skipped", and not "queued", which is the offline
 * queue's word (ADR-0022 §6, §10).
 */
const PAUSED: Pill = {
  glyph: "❚❚",
  text: "paused",
  spoken: "paused, held until the rule resumes",
  tone: "paused",
};

/** The Events list's STATUS pill for a row (spec §1). */
export function rowPill(row: EventSummary, offline: OfflineApps): Pill {
  switch (row.status) {
    case "delivered":
      return row.deliveries.some((d) => d.replay !== null)
        ? REPLAYED
        : delivered(slowest(row.deliveries));
    case "retrying": {
      const d = row.deliveries.find((x) => phaseOf(x, offline) === "retrying");
      return d ? retrying(d) : { ...retryingPill };
    }
    case "pending":
      return waiting(
        row.deliveries
          .filter((d) => d.state === "pending")
          .every((d) => offline.has(d.app)) &&
          row.deliveries.some((d) => d.state === "pending"),
      );
    case "paused":
      return PAUSED;
    case "unmatched":
      return UNMATCHED;
    case "failed":
      return failed();
  }
}

const retryingPill: Pill = {
  glyph: "↻",
  text: "retrying",
  spoken: "retrying",
  tone: "retrying",
};

/** The slowest delivery's last attempt: how long the event took to land. */
function slowest(deliveries: readonly DeliverySummary[]): number | undefined {
  const times = deliveries.flatMap((d) =>
    d.last === null ? [] : [d.last.durationMs],
  );
  return times.length === 0 ? undefined : Math.max(...times);
}

/** Why a call failed, by its outcome (spec §1). */
const OUTCOME_WHY: Record<Exclude<CallOutcome, "ok">, string> = {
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
 * Why a call failed, from its reason and its last attempt's outcome: the
 * short words of spec §1, which the Audit page's replay result shares.
 */
export function whyOf(
  reason: DeliverySummary["reason"],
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
    default:
      return outcome === undefined || outcome === "ok"
        ? "failed"
        : OUTCOME_WHY[outcome];
  }
}

/** Why a failed delivery failed, in the words of an Overview line. */
export function failureWhy(d: DeliverySummary): string {
  return whyOf(d.reason, d.last?.outcome);
}

/** The pill at the end of an Overview line, worded for one delivery. */
export function deliveryPill(d: DeliverySummary, offline: OfflineApps): Pill {
  switch (phaseOf(d, offline)) {
    case "delivered":
      return d.replay === null ? delivered(d.last?.durationMs) : REPLAYED;
    case "retrying":
      return retrying(d);
    case "sending":
      return waiting(false);
    case "queued":
      return waiting(true);
    case "paused":
      return PAUSED;
    case "failed":
      return failed(failureWhy(d));
  }
}

/** The pill of an event that broke its contract, on an Overview line. */
export const BREAKS_CONTRACT: Pill = failed("breaks contract");

/** The pill of an event that matched no rule, on an Overview line. */
export const NO_RULE: Pill = UNMATCHED;

const STATUS_TEXT: Record<number, string> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
};

const REFUSED: Record<NonNullable<CallAttempt["reason"]>, string> = {
  app_not_found: "app not found",
  not_serving: "app isn't serving calls",
  transport_unsupported: "transport not supported",
  action_not_found: "action not in its manifest",
  url_not_allowed: "the hub won't call its URL",
};

/** What the words of an attempt need: a CallAttempt, or a row's last. */
export type AttemptFacts = Pick<CallAttempt, "outcome" | "durationMs"> &
  Partial<
    Pick<
      CallAttempt,
      "httpStatus" | "errorCode" | "version" | "reason" | "pinned"
    >
  >;

const version = (v: string | undefined) => (v === undefined ? "" : ` v${v}`);

/**
 * The contract an input was checked against: the pinned version when the
 * rule was pinned, as "pinned contract v3.0.2" (ADR-0022 §5).
 */
const inputContract = (a: AttemptFacts) =>
  a.pinned === undefined
    ? `contract${version(a.version)}`
    : `pinned contract v${a.pinned}`;

/** "{last attempt}": how one attempt ended (spec §5). */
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
      return `input breaks ${inputContract(a)} · not sent`;
    case "app_error":
      return `app error${a.errorCode === undefined ? "" : ` ${String(a.errorCode)}`} in ${took}`;
    case "bad_response":
      return a.httpStatus === undefined
        ? `bad response in ${took}`
        : `bad response (HTTP ${String(a.httpStatus)}) in ${took}`;
    case "timeout":
      return `timed out after ${millis(a.durationMs)}`;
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

/**
 * An Attempts line's words: "{last attempt}", then " · pinned to v3.0.2"
 * when the input was checked against a pinned version (ADR-0022 §5). An
 * input that broke it already names the pin.
 */
export function attemptLine(a: AttemptFacts): string {
  const words = attemptWords(a);
  return a.pinned === undefined || a.outcome === "input_invalid"
    ? words
    : `${words} · pinned to v${a.pinned}`;
}

/** Whether an attempt's outcome left no response body to show. */
export function hasNoBody(outcome: CallOutcome): boolean {
  return (
    outcome === "timeout" ||
    outcome === "unreachable" ||
    outcome === "refused" ||
    outcome === "input_invalid" ||
    outcome === "interrupted"
  );
}

/** A delivery's newest attempt in full, or its summary when the log is gone. */
function lastFacts(d: DeliveryDetail): AttemptFacts | undefined {
  return d.calls.at(-1) ?? d.last ?? undefined;
}

/** A call step's sub line in the detail's timeline (spec §5). */
export function stepSub(
  d: DeliveryDetail,
  offline: OfflineApps,
  clock: (iso: string) => string = (iso) =>
    hoursMinutesSeconds(Date.parse(iso)),
): string {
  const last = lastFacts(d);
  const lastWords = last ? attemptWords(last) : "no attempt recorded";
  const of = String(d.maxAttempts);
  // Every count reads the run: "attempt 2 of 5" is a replay's second.
  const run = runAttempts(d);
  switch (phaseOf(d, offline)) {
    case "delivered": {
      const n = (d.last?.attempt ?? d.attempts) - (d.replay?.base ?? 0);
      return n <= 1
        ? lastWords
        : `${lastWords} · attempt ${String(n)} of ${of}`;
    }
    case "sending":
      return `sending · attempt ${String(Math.max(run, 1))} of ${of}`;
    case "queued":
      return "target offline · queued";
    case "paused":
      return "rule paused · held";
    case "retrying": {
      if (d.state === "sending")
        return `sending · attempt ${String(run)} of ${of}`;
      const before = offline.has(d.app) ? "target offline" : lastWords;
      const at = d.dueAt === undefined ? "" : ` at ${clock(d.dueAt)}`;
      return `${before} · retry ${String(run + 1)} of ${of}${at}`;
    }
    case "failed":
      switch (d.reason) {
        case "mapping_error":
          return "the rule's map failed · nothing was sent";
        case "expired":
          return `expired after 72 h · ${String(run)} of ${of} attempts made`;
        case "outcome_unknown":
          return `no record of attempt ${String(run)} · not retried, the action isn't idempotent`;
        case "rule_removed":
          return run === 0
            ? "rule removed while paused · nothing was sent"
            : `rule removed while paused · ${String(run)} of ${of} attempts made`;
        case "attempts_exhausted":
          return `${lastWords} · gave up after ${String(run)} of ${of}`;
        default:
          return `${lastWords} · attempt ${String(run)} of ${of}`;
      }
  }
}

/**
 * What a call's Input says when the delivery has neither an input nor map
 * problems: a paused delivery, or a released one, waits to be mapped with
 * the rule as it is when it runs (ADR-0022 §6).
 */
export function unmappedInput(d: DeliveryDetail): string {
  switch (d.state) {
    case "paused":
      return "Not mapped yet. The rule's map runs when the rule resumes.";
    case "failed":
      return "Never mapped. Nothing was sent.";
    default:
      return "Not mapped yet. The rule's map runs just before the call.";
  }
}

/** "1 rule", "2 rules". */
export function rules(n: number): string {
  return `${String(n)} ${n === 1 ? "rule" : "rules"}`;
}

/** The timeline's "Matched …" title. */
export function matchedTitle(n: number): string {
  return n === 0 ? "Matched no rule" : `Matched ${rules(n)}`;
}

/** A row's RULES column: "–" for an event that broke its contract. */
export function rulesColumn(row: EventSummary): string {
  return row.valid ? String(row.deliveries.length) : "–";
}

const DAY = 24 * 60 * 60 * 1000;
const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Whether two times fall on the same local day. */
export function sameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

const weekdayDate = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const monthDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

/** A list's date divider: "Yesterday", or "Thu, Dec 3". */
export function dividerLabel(ms: number, now: number): string {
  if (startOfDay(now) - startOfDay(ms) === DAY) return "Yesterday";
  return weekdayDate.format(ms);
}

/** "Dec 5", for times from an earlier day. */
export function shortDate(ms: number): string {
  return monthDay.format(ms);
}

/** "19:03:11.214", the detail's receive time. */
export function withMillis(ms: number): string {
  return `${hoursMinutesSeconds(ms)}.${String(new Date(ms).getMilliseconds()).padStart(3, "0")}`;
}

/** "received 19:03:11", or "received Dec 5, 19:03:11" for an earlier day. */
export function receivedAt(ms: number, now: number): string {
  const time = hoursMinutesSeconds(ms);
  return sameDay(ms, now)
    ? `received ${time}`
    : `received ${shortDate(ms)}, ${time}`;
}

/**
 * A list option's name, in parts: the date of a row from an earlier day, the
 * time, the event, and words for the columns that show a name, a number and
 * a glyph. The row's visible cells hold the time and the event, and hidden
 * text the rest, so its name comes from its content and holds every word it
 * shows (WCAG 2.5.3).
 */
export interface OptionParts {
  date: string | undefined;
  time: string;
  event: string;
  /** "from invoicer, 1 rule, failed" */
  rest: string;
}

export function optionParts(
  row: EventSummary,
  offline: OfflineApps,
  now: number,
): OptionParts {
  const ms = Date.parse(row.receivedAt);
  const matched = row.valid
    ? rules(row.deliveries.length)
    : "not routed, breaks its contract";
  return {
    date: sameDay(ms, now) ? undefined : shortDate(ms),
    time: hoursMinutesSeconds(ms),
    event: `${row.app}.${row.event}`,
    rest: `from ${row.app}, ${matched}, ${rowPill(row, offline).spoken}`,
  };
}

/**
 * A list option's name: "19:03:11, invoicer.invoice.created, from invoicer,
 * 1 rule, failed". A row from an earlier day starts with its date.
 */
export function optionName(
  row: EventSummary,
  offline: OfflineApps,
  now: number,
): string {
  const { date, time, event, rest } = optionParts(row, offline, now);
  return `${date === undefined ? "" : `${date}, `}${time}, ${event}, ${rest}`;
}

/** The new-events button's count: "1 new event", "999+ new events". */
export function newEvents(n: number): string {
  if (n >= 1_000) return "999+ new events";
  return `${String(n)} new ${n === 1 ? "event" : "events"}`;
}
