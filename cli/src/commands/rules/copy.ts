// What the rules commands say, built from facts (spec cli-rules). The
// session decides when; this file decides the words.
import type { PlannedRule } from "@koopla/spec/types";
import {
  count,
  t,
  type JsonObject,
  type JsonValue,
  type Span,
  type Text,
  type Warning,
} from "../../kit/index.js";
import type { Change } from "../../rules/index.js";

/** A missing retry.attempts is its default (spec README §9). */
const DEFAULT_ATTEMPTS = 5;
const PLAIN_PATH = /^\$(?:\.[A-Za-z_$][\w$]*)+$/u;

/** A rule's flow: shop.refund.created → mailer.send_email (§2.1). */
export function flow(on: string, call: string): Text {
  return [t.detail(on), " ", t.symbol("flowsTo"), " ", t.detail(call)];
}

/** The flow of a rule document the checker passed: on and call are strings. */
export function flowOf(document: JsonObject): Text {
  const text = (value: JsonValue | undefined) =>
    typeof value === "string" ? value : "";
  return flow(text(document["on"]), text(document["call"]));
}

/** A value as YAML writes it: numbers bare, strings without quotes. */
function shown(value: JsonValue | undefined): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** A pointer read as dots: /retry/backoff → retry.backoff. */
function dotted(at: string): string {
  return at
    .slice(1)
    .split("/")
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join(".");
}

/** One change, worded (§2.2's table). */
export function changeWords(change: Change): Text {
  const name = dotted(change.at);
  const { before, after } = change;
  const becomes = (a: string, b: string): Text => [
    t.detail(`${name} ${a}`),
    " ",
    t.symbol("flowsTo"),
    " ",
    t.detail(b),
  ];
  if (change.at === "/on" || change.at === "/call")
    return becomes(shown(before), shown(after));
  if (change.at.startsWith("/map/") && change.at.split("/").length === 3) {
    const plain = (v: JsonValue | undefined): v is string =>
      typeof v === "string" && PLAIN_PATH.test(v);
    if (before === undefined)
      return t.detail(
        plain(after) ? `adds ${name} from ${after}` : `adds ${name}`,
      );
    if (after === undefined) return t.detail(`drops ${name}`);
    return plain(before) && plain(after)
      ? becomes(before, after)
      : t.detail(`changes ${name}`);
  }
  if (change.at === "/retry/attempts")
    return becomes(
      shown(before ?? DEFAULT_ATTEMPTS),
      shown(after ?? DEFAULT_ATTEMPTS),
    );
  return t.detail(`changes ${name}`);
}

/**
 * A plan item's detail, in parts: the first always shows, and the others
 * are dropped from the end when the line is too wide (§11).
 */
export type Detail = readonly [Text, ...Text[]];

/**
 * A changed rule's detail: the first change, whether it resumes or stays
 * paused, then +N more (§2.2, §2.6). +N more goes first on a narrow line.
 */
export function changedDetail(
  changes: readonly Change[],
  movedFrom: string | undefined,
  rule: PlannedRule,
): Detail {
  const [first] = changes;
  const held = holdDetail(rule);
  if (first === undefined)
    return [
      t.detail(
        movedFrom === undefined
          ? "same fields, new document"
          : `moved from ${movedFrom}`,
      ),
      ...held,
    ];
  const more = changes.length - 1 + (movedFrom === undefined ? 0 : 1);
  return more === 0
    ? [changeWords(first), ...held]
    : [changeWords(first), ...held, t.detail(`+${String(more)} more`)];
}

/** What an apply does to a changed rule's pause (§2.6). */
function holdDetail(rule: PlannedRule): Text[] {
  const held = rule.held ?? 0;
  if (rule.resumes === true)
    return [
      t.detail(
        held === 0 ? "resumes" : `resumes with ${count(held, "held event")}`,
      ),
    ];
  if (rule.paused === true) return [...pausedDetail(rule)];
  return [];
}

/**
 * Who keeps a rule paused (§2.6): "by shop@2.4.1, slack@2.0.0" for its
 * contract pauses, "by hand" for a manual one.
 */
function pausedBy(rule: PlannedRule): string {
  const by = rule.pausedBy ?? [];
  const apps = by.flatMap((p) =>
    p.cause === "contract" && p.app !== undefined && p.version !== undefined
      ? [`${p.app}@${p.version}`]
      : [],
  );
  const parts = [
    ...(apps.length > 0 ? [apps.join(", ")] : []),
    ...(by.some((p) => p.cause === "manual") ? ["hand"] : []),
  ];
  return parts.length === 0 ? "" : ` by ${parts.join(" and by ")}`;
}

/**
 * An unchanged paused rule's detail (§2.6): stays paused and by what, its
 * held events, and the versions it is pinned to.
 */
export function pausedDetail(rule: PlannedRule): Detail {
  const held = rule.held ?? 0;
  const pinned = (rule.pinned ?? []).map(
    (app) =>
      [rule.from, rule.to].find((at) => at?.startsWith(`${app}@`)) ?? app,
  );
  return [
    t.detail(`stays paused${pausedBy(rule)}`),
    ...(held > 0 ? [t.detail(`${count(held, "event")} held`)] : []),
    ...(pinned.length > 0 ? [t.detail(`pinned to ${pinned.join(", ")}`)] : []),
  ];
}

/** A removed rule's detail (§2.3, §2.6). */
export function removedDetail(
  rule: PlannedRule,
  now: number,
  gone: string,
): Detail {
  const queued = rule.queued ?? 0;
  const held = rule.held ?? 0;
  // Queued and held calls before "last ran", so a narrow line drops
  // "last ran" first.
  return [
    t.detail(gone),
    ...(queued > 0 ? [t.detail(`${count(queued, "call")} queued`)] : []),
    ...(held > 0 ? [t.detail(`drops ${count(held, "held event")}`)] : []),
    t.detail(lastRan(rule.lastRanAt ?? null, now)),
  ];
}

/** "last ran 41 days ago", "never ran" (§2.3). */
export function lastRan(at: string | null, now: number): string {
  return at === null ? "never ran" : `last ran ${ago(Date.parse(at), now)}`;
}

/** Relative to now, in days at most: "just now", "4 minutes ago" (§2.3). */
export function ago(then: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${count(minutes, "minute")} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${count(hours, "hour")} ago`;
  return `${count(Math.floor(hours / 24), "day")} ago`;
}

/** What a rule's result line says (§2.4, §2.6). */
export function resultDetail(
  change: "added" | "changed" | "removed" | "unchanged",
  changes: readonly Change[],
  moved: boolean,
  rule: PlannedRule,
): Text {
  const parts: Span[] = [];
  const queued = rule.queued ?? 0;
  const held = rule.held ?? 0;
  const stillPaused = () => {
    parts.push(t.detail(`still paused${pausedBy(rule)}`));
    if (held > 0) parts.push(t.detail(`${count(held, "event")} held`));
  };
  switch (change) {
    case "added":
      parts.push(t.detail("live"));
      break;
    case "removed":
      parts.push(t.detail("removed"));
      if (held > 0)
        parts.push(t.detail(`${count(held, "held event")} dropped`));
      else if (queued === 0) parts.push(t.detail("no queued calls"));
      break;
    case "unchanged":
      stillPaused();
      break;
    case "changed": {
      const ats = changes.map((c) => c.at);
      if (ats.length === 0 && moved) parts.push(t.detail("moved"));
      else parts.push(t.detail("updated"));
      if (rule.resumes === true) {
        parts.push(t.detail("resumed"));
        if (held > 0)
          parts.push(
            t.detail(
              held === 1
                ? "1 held event goes out now"
                : `${String(held)} held events go out now`,
            ),
          );
      } else if (rule.paused === true) stillPaused();
      else if (ats.some((at) => at === "/map" || at.startsWith("/map/")))
        parts.push(t.detail("the next event uses the new mapping"));
      else if (ats.includes("/on") || ats.includes("/call"))
        parts.push(t.detail("the next event uses it"));
      break;
    }
  }
  if (queued > 0)
    parts.push(
      t.detail(
        queued === 1
          ? "1 queued call goes out as before"
          : `${String(queued)} queued calls go out as before`,
      ),
    );
  return parts;
}

/** The plan's header: Plan for hub.local · main@4f2a91c (§2.5, §8.1). */
export function planTitle(hub: string, where: string): Text {
  return [t.subject("Plan"), " ", t.detail(`for ${hub}`), t.detail(where)];
}

/** W-RULES-UNCOMMITTED (§3.1). */
export function uncommittedWarning(folder: string, argument: string): Warning {
  return {
    code: "W-RULES-UNCOMMITTED",
    message: [t.subject(folder), " has changes that aren't committed"],
    fix: "Commit them first, so the hub runs what's in git. Fine for a local hub.",
    details: { folder: argument },
  };
}

/** A command's docs page, as its help links it (§10). */
export type DocsPage = "rules-apply" | "rules-rollback" | "rules-pull";

/** The closing hint after no changes or a "no" (§4.1, §4.2, §8.1). */
export function docsHint(page: DocsPage): Text {
  return [
    t.detail(`Docs koopla.dev/docs/cli/${page}`),
    t.detail("add --json for machine-readable output"),
  ];
}

/** The audit line (§1): who it was logged as, and how to undo it. */
export function auditLine(): Text {
  return [
    t.detail("Logged in the audit log as"),
    " ",
    t.subject("the operator"),
    t.detail("undo with"),
    " ",
    t.koopla("rules", "rollback"),
  ];
}
