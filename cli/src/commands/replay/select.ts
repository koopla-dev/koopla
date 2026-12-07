// koopla replay's arguments and flags → the ReplayRequest it sends
// (ADR-0024 §4, §10, spec cli-replay §2 and §6). Pure: the clock and the
// time zone are passed in.
import type {
  ReplayAgainst,
  ReplayRequest,
  ReplaySelection,
} from "@koopla/spec/types";
import { localTime } from "../audit/copy.js";
import { ReplayArgumentError } from "./errors.js";

/** The most ids one replay takes (ADR-0024 §4). */
export const MAX_IDS = 100;

const ID =
  /^(?:evt_[0-9A-HJKMNP-TV-Z]{26}|call_[0-9a-f]{16}(?:[0-9a-f]{16})?)$/u;
const DURATION = /^(\d+)([mhd])$/u;
const RFC3339 =
  /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})$/u;
const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** What the person typed, as the router parsed it. */
export interface ReplayInput {
  readonly ids: readonly string[];
  readonly app?: string | undefined;
  readonly rule?: string | undefined;
  readonly since?: string | undefined;
  readonly until?: string | undefined;
  readonly all: boolean;
  readonly against?: string | undefined;
  readonly hub?: string | undefined;
}

/** The request, and the ids without repeats. */
export interface Selected {
  readonly request: ReplayRequest;
  readonly ids: readonly string[];
}

/**
 * The request for the input, or a ReplayArgumentError (E-BAD-ARGUMENT) for
 * the first thing wrong with it (§6). now is the clock, in ms, for
 * durations; zone the time zone a person reads times in.
 */
export function selectionOf(
  input: ReplayInput,
  now: number,
  zone: string | undefined,
): Selected {
  const against = againstOf(input.against);
  const ids = [...new Set(input.ids)];
  if (ids.length > MAX_IDS)
    throw new ReplayArgumentError({ kind: "too-many-ids", count: ids.length });
  const bad = ids.find((id) => !ID.test(id));
  if (bad !== undefined)
    throw new ReplayArgumentError({ kind: "bad-id", id: bad, input });
  const since = timeOf("--since", input.since, now);
  const until = timeOf("--until", input.until, now);
  const filtered =
    ids.length > 0 ||
    present(input.app) ||
    present(input.rule) ||
    since !== undefined ||
    until !== undefined;
  if (input.all && filtered)
    throw new ReplayArgumentError({ kind: "all-and-more" });
  if (!input.all && !filtered)
    throw new ReplayArgumentError({ kind: "nothing-named" });
  if (since !== undefined && until !== undefined && since > until)
    throw new ReplayArgumentError({
      kind: "since-after-until",
      ...clock(since, until, zone),
    });
  const select: ReplaySelection = {
    ...(ids.length > 0 ? { ids } : {}),
    ...(present(input.app) ? { app: input.app } : {}),
    ...(present(input.rule) ? { rule: input.rule } : {}),
    ...(since === undefined ? {} : { since: new Date(since).toISOString() }),
    ...(until === undefined ? {} : { until: new Date(until).toISOString() }),
  };
  return { request: { select, against }, ids };
}

function present(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

function againstOf(value: string | undefined): ReplayAgainst {
  if (value === undefined || value === "original") return "original";
  if (value === "current") return "current";
  throw new ReplayArgumentError({ kind: "bad-against", value });
}

/**
 * A time in ms: RFC 3339, or a whole number of minutes, hours or days back
 * from now. Nothing else: no 1h30m, no w (§2).
 */
export function timeOf(
  flag: "--since" | "--until",
  value: string | undefined,
  now: number,
): number | undefined {
  if (value === undefined) return undefined;
  const duration = DURATION.exec(value);
  if (duration !== null) {
    const [, n = "0", unit = "m"] = duration;
    return now - Number(n) * UNIT_MS[unit as keyof typeof UNIT_MS];
  }
  const at = RFC3339.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(at))
    throw new ReplayArgumentError({ kind: "bad-time", flag, value });
  return at;
}

/** Both times as local HH:MM, or with their dates when the days differ. */
function clock(
  since: number,
  until: number,
  zone: string | undefined,
): { readonly since: string; readonly until: string } {
  const a = localTime(new Date(since).toISOString(), zone);
  const b = localTime(new Date(until).toISOString(), zone);
  const sameDay = a.slice(0, 10) === b.slice(0, 10);
  const shown = (s: string): string =>
    sameDay ? s.slice(11, 16) : s.slice(0, 16);
  return { since: shown(a), until: shown(b) };
}

/**
 * The command as the person ran it, for tries and fixes, with --against
 * set as given. Over 3 ids, it keeps the first and "…" when short
 * (spec cli-replay §3).
 */
export function commandArgs(
  input: ReplayInput,
  options: {
    readonly against?: ReplayAgainst | undefined;
    readonly short?: boolean;
  } = {},
): string[] {
  const ids = [...new Set(input.ids)];
  const shown =
    options.short === true && ids.length > 3 ? [ids[0] ?? "", "…"] : ids;
  const flag = (name: string, value: string | undefined): string[] =>
    present(value) ? [`--${name}`, value] : [];
  const against =
    "against" in options ? options.against : againstOrUndefined(input.against);
  return [
    "replay",
    ...shown,
    ...flag("app", input.app),
    ...flag("rule", input.rule),
    ...flag("since", input.since),
    ...flag("until", input.until),
    ...(input.all ? ["--all"] : []),
    ...(against === "current" ? ["--against", "current"] : []),
    ...flag("hub", input.hub),
  ];
}

function againstOrUndefined(
  value: string | undefined,
): ReplayAgainst | undefined {
  return value === "current" ? "current" : undefined;
}
