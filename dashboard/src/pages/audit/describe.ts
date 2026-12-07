import type { AuditEntry, Replay } from "@koopla/spec/types";
import { whyOf } from "../../features/events/wording.js";
import { hoursMinutes } from "../../ui/time.js";
import { monthDay } from "./time.js";

/**
 * The words of the Audit page (spec §3): who made each change, its sentence
 * and its Details, from the entry's action and detail. It never throws: a
 * field that is missing or of the wrong type drops the part that needs it.
 */

/**
 * A run of text. An id, version or commit is written as stored and set in
 * <bdi> (spec §3). Its tone is a Details value's colour.
 */
export interface Part {
  text: string;
  id?: true;
  tone?: "accent" | "secondary";
  /** An event id that links to the event on the Events page. */
  event?: string;
}

/** A line of text: a value in text.secondary, or all in status.danger. */
export interface TextLine {
  kind: "text";
  key: string;
  parts: Part[];
  danger?: true;
}

/** One line of Details. */
export type DetailLine =
  | TextLine
  /** Each app is a filter button (spec §4). */
  | { kind: "apps"; key: "apps"; apps: string[] }
  /** The first 12 hex characters, the full hash in title, and Copy. */
  | { kind: "hash"; key: "hash"; hash: string }
  /**
   * The replay's result and the calls that failed again, read from
   * GET /api/v1/replays/{id} while Details is open (spec §3.11).
   */
  | { kind: "replay"; key: "result"; replay: string };

export interface Described {
  /** "Operator", "Hub" or the app's id. */
  actor: string;
  /** What follows the actor: "deployed 2 rule changes from main@4f2a91c". */
  sentence: Part[];
  tone: "danger" | "default";
  details: DetailLine[];
}

// Readers of an untyped detail: each answers undefined for the wrong type.
type Detail = Record<string, unknown>;
const str = (d: Detail, k: string): string | undefined => {
  const v = d[k];
  return typeof v === "string" && v !== "" ? v : undefined;
};
const num = (d: Detail, k: string): number | undefined => {
  const v = d[k];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
};
const strings = (d: Detail, k: string): string[] | undefined => {
  const v = d[k];
  return Array.isArray(v) && v.every((x) => typeof x === "string")
    ? v
    : undefined;
};
const object = (d: Detail, k: string): Detail | undefined => {
  const v = d[k];
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Detail)
    : undefined;
};

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
/** "1 rule change", "2 rule changes", with en-US separators. */
const plural = (n: number, one: string, many = `${one}s`) =>
  `${integer.format(n)} ${n === 1 ? one : many}`;

const t = (text: string): Part => ({ text });
const id = (text: string): Part => ({ text, id: true });
const line = (key: string, ...parts: Part[]): TextLine => ({
  kind: "text",
  key,
  parts,
});
const dangerLine = (key: string, text: string): TextLine => ({
  ...line(key, t(text)),
  danger: true,
});
const ids = (key: string, values: readonly string[]): DetailLine[] =>
  values.map((v) => line(key, id(v)));
/** Scopes on one line, separated by two spaces, as on the board. */
const scopeLine = (scopes: readonly string[]): DetailLine =>
  line("scopes", id(scopes.join("  ")));

/** Who made the change (ADR-0019 §11): ids for apps, as Events shows them. */
export function actorName(entry: AuditEntry): string {
  if (entry.actor === "operator") return "Operator";
  if (entry.actor === "hub") return "Hub";
  return entry.app ?? "An app";
}

/** The avatar's letters (spec §2): OP, the app's first letter, or K. */
export function initials(entry: AuditEntry): string {
  if (entry.actor === "operator") return "OP";
  if (entry.actor === "hub") return "K";
  return (entry.app ?? "?").charAt(0).toUpperCase();
}

/** What an action adds before the shared lines. */
interface Said {
  sentence: Part[];
  details: DetailLine[];
  danger?: boolean;
}

type Describer = (d: Detail, entry: AuditEntry) => Said;

/** rule.applied (spec §3.1) and the shared lines of a rollback. */
function ruleLines(d: Detail): DetailLine[] {
  const out = [
    ...ids("added", strings(d, "added") ?? []),
    ...ids("changed", strings(d, "changed") ?? []),
    ...ids("removed", strings(d, "removed") ?? []),
  ];
  const unchanged = num(d, "unchanged");
  if (unchanged !== undefined)
    out.push(line("unchanged", t(plural(unchanged, "rule"))));
  const revision = num(d, "revision");
  const basedOn = num(d, "basedOn");
  if (revision !== undefined)
    out.push(
      line(
        "revision",
        t(
          basedOn === undefined
            ? String(revision)
            : `${String(revision)}, based on ${String(basedOn)}`,
        ),
      ),
    );
  const commit = str(d, "commit");
  if (commit !== undefined) out.push(line("commit", id(commit)));
  return out;
}

const ruleApplied: Describer = (d) => {
  const added = strings(d, "added");
  const changed = strings(d, "changed");
  const removed = strings(d, "removed");
  const commit = str(d, "commit");
  const n =
    added && changed && removed
      ? added.length + changed.length + removed.length
      : undefined;
  const sentence = [
    t(
      n === undefined
        ? "deployed rule changes"
        : `deployed ${plural(n, "rule change")}`,
    ),
  ];
  if (commit !== undefined) sentence.push(t(" from "), id(commit));
  return { sentence, details: ruleLines(d) };
};

const ruleRolledBack: Describer = (d) => {
  const restores = num(d, "restores");
  return {
    sentence: [
      t(
        restores === undefined
          ? "rolled back the rules"
          : `rolled back the rules to revision ${String(restores)}`,
      ),
    ],
    details: [
      ...(restores === undefined
        ? []
        : [line("restores", t(`revision ${String(restores)}`))]),
      ...ruleLines(d),
    ],
  };
};

/** A breaking change as BORG-407 stores it: its message, until worded. */
function breakingMessages(d: Detail): string[] {
  const v = d["breaking"];
  if (!Array.isArray(v)) return [];
  return v.flatMap((b: unknown) => {
    if (typeof b === "string") return [b];
    if (typeof b === "object" && b !== null) {
      const m = (b as Detail)["message"];
      if (typeof m === "string") return [m];
    }
    return [];
  });
}

const contractPublished: Describer = (d, entry) => {
  const version = str(d, "version");
  const previous = d["previous"];
  const first = previous === null;
  const before = typeof previous === "string" ? previous : undefined;
  const breaking = breakingMessages(d);
  const forApp = entry.actor === "app" ? undefined : entry.apps[0];
  const sentence: Part[] = [];
  if (version === undefined) sentence.push(t("published a contract"));
  else if (first && forApp === undefined)
    sentence.push(t("published its first contract, "), id(`v${version}`));
  else sentence.push(t("published contract "), id(`v${version}`));
  if (forApp !== undefined) sentence.push(t(" for "), id(forApp));
  if (breaking.length > 0)
    sentence.push(t(` with ${plural(breaking.length, "breaking change")}`));
  const details: DetailLine[] = [];
  if (first) details.push(line("from", t("none, its first contract")));
  else if (before !== undefined) details.push(line("from", id(`v${before}`)));
  for (const m of breaking) details.push(dangerLine("breaking", m));
  return { sentence, details, danger: breaking.length > 0 };
};

const appPaired: Describer = (d) => {
  const details: DetailLine[] = [];
  const token = str(d, "token");
  const scopes = strings(d, "scopes");
  const code = str(d, "code");
  if (token !== undefined) details.push(line("token", id(token)));
  if (scopes !== undefined) details.push(scopeLine(scopes));
  if (code !== undefined) details.push(line("code", id(code)));
  return { sentence: [t("paired with the hub")], details };
};

const MINUTE = 60_000;

const codeCreated: Describer = (d, entry) => {
  const details: DetailLine[] = [];
  const code = str(d, "code");
  const scopes = strings(d, "scopes");
  const expires = str(d, "expiresAt");
  if (code !== undefined) details.push(line("code", id(code)));
  if (scopes !== undefined) details.push(scopeLine(scopes));
  const span =
    expires === undefined ? NaN : Date.parse(expires) - Date.parse(entry.at);
  if (Number.isFinite(span) && span >= 0)
    details.push(
      line(
        "expiry",
        t(`${plural(Math.round(span / MINUTE), "minute")}, single use`),
      ),
    );
  return {
    sentence: [t("created a one-time pairing code")],
    details,
  };
};

const tokenRevoked: Describer = (d, entry) => {
  const token = str(d, "token");
  const prefix = str(d, "prefix");
  const app = entry.apps[0];
  const sentence: Part[] =
    prefix === undefined
      ? [t("revoked a token")]
      : [t("revoked the token "), id(`${prefix}…`)];
  if (prefix !== undefined && app !== undefined)
    sentence.push(t(" for "), id(app));
  const details: DetailLine[] = [];
  if (token !== undefined) details.push(line("token", id(token)));
  if (prefix !== undefined) details.push(line("prefix", id(prefix)));
  return { sentence, details };
};

const operatorCreated: Describer = (d) => {
  const reason = str(d, "reason");
  const sessions = num(d, "sessionsRevoked");
  const token = str(d, "token");
  const details: DetailLine[] = [];
  if (token !== undefined) details.push(line("token", id(token)));
  let sentence: string;
  if (reason === "first_start") {
    sentence = "created the operator token on its first start";
    details.push(line("reason", t("first start")));
  } else if (reason === "reset") {
    sentence =
      sessions !== undefined && sessions > 0
        ? `reset the operator token and signed out ${plural(sessions, "session")}`
        : "reset the operator token";
    details.push(
      line(
        "reason",
        t("reset with --reset-operator-token on the hub's machine"),
      ),
    );
    if (sessions !== undefined)
      details.push(
        line("sessions", t(`${integer.format(sessions)} signed out`)),
      );
  } else {
    sentence = "created an operator token";
  }
  return { sentence: [t(sentence)], details };
};

/** A value of an unknown setting or detail, as compact JSON. */
const json = (v: unknown): string => JSON.stringify(v);

/** "before → after": the arrow and before in text.secondary, after in accent. */
const change = (before: string, after: string): Part[] => [
  { text: `${before} → `, tone: "secondary" },
  { text: after, id: true, tone: "accent" },
];

const settingsChanged: Describer = (d) => {
  const setting = str(d, "setting");
  const before = object(d, "before");
  const after = object(d, "after");
  if (setting !== "audit.webhook" || !before || !after) {
    const name = setting ?? "a setting";
    return {
      sentence: [t("changed "), id(name)],
      details:
        setting === undefined
          ? []
          : [line(setting, ...change(json(d["before"]), json(d["after"])))],
    };
  }
  const wasOn = before["enabled"] === true;
  const isOn = after["enabled"] === true;
  const url = (o: Detail) =>
    typeof o["url"] === "string" ? o["url"] : undefined;
  const from = url(before);
  const to = url(after);
  let sentence: Part[];
  if (!wasOn && isOn)
    sentence =
      to === undefined
        ? [t("started streaming the audit log to a webhook")]
        : [t("started streaming the audit log to "), id(to)];
  else if (wasOn && !isOn)
    sentence = [t("stopped streaming the audit log to a webhook")];
  else if (to === undefined) sentence = [t("changed the audit log's webhook")];
  else
    sentence = [
      t(
        isOn
          ? "moved the audit log's webhook to "
          : "set the audit log's webhook to ",
      ),
      id(to),
    ];
  const details: DetailLine[] = [];
  if (wasOn !== isOn)
    details.push(
      line("webhook", ...change(wasOn ? "on" : "off", isOn ? "on" : "off")),
    );
  if (from !== to)
    details.push(line("endpoint", ...change(from ?? "none", to ?? "none")));
  return { sentence, details };
};

/** A replay's actions, most calls first: [["budget.add_row", 3], …]. */
function replayActions(d: Detail): [string, number][] | undefined {
  const actions = object(d, "actions");
  if (!actions) return undefined;
  const out = Object.entries(actions).filter(
    (e): e is [string, number] =>
      typeof e[1] === "number" && Number.isFinite(e[1]),
  );
  return out.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** "Dec 7, 10:00": a selection's since and until, local (spec §3.11). */
function dayAndTime(stored: string): string {
  const ms = Date.parse(stored);
  return Number.isNaN(ms) ? stored : `${monthDay(ms)}, ${hoursMinutes(ms)}`;
}

/** What the person asked a replay for, one line per part (spec §3.11). */
function selectedLines(select: Detail): DetailLine[] {
  const out: DetailLine[] = [];
  const app = str(select, "app");
  const rule = str(select, "rule");
  const q = str(select, "q");
  const since = str(select, "since");
  const until = str(select, "until");
  if (app !== undefined) out.push(line("selected", t("app "), id(app)));
  if (rule !== undefined) out.push(line("selected", t("rule "), id(rule)));
  if (q !== undefined) out.push(line("selected", t("search "), id(q)));
  if (since !== undefined)
    out.push(line("selected", t(`since ${dayAndTime(since)}`)));
  if (until !== undefined)
    out.push(line("selected", t(`until ${dayAndTime(until)}`)));
  for (const v of strings(select, "ids") ?? [])
    out.push(line("selected", t("id "), id(v)));
  if (out.length === 0) out.push(line("selected", t("every failed call")));
  return out;
}

const replayStarted: Describer = (d) => {
  const count = num(d, "count");
  const actions = replayActions(d);
  const replay = str(d, "replay");
  const select = object(d, "select");
  const skipped = num(d, "skipped");
  const current = str(d, "against") === "current";

  const sentence: Part[] = [
    t(
      count === undefined
        ? "replayed failed calls"
        : count === 1
          ? "replayed a failed call"
          : `replayed ${plural(count, "failed call")}`,
    ),
  ];
  const [first, second, ...rest] = actions ?? [];
  if (rest.length > 0 && actions)
    sentence.push(t(` to ${plural(actions.length, "action")}`));
  else if (first) {
    sentence.push(t(" to "), id(first[0]));
    if (second) sentence.push(t(" and "), id(second[0]));
  }
  if (current) sentence.push(t(" with the current rules"));

  const details: DetailLine[] = [];
  if (replay !== undefined)
    details.push({ kind: "replay", key: "result", replay });
  for (const [action, n] of actions ?? [])
    details.push(line("actions", id(action), t(` · ${plural(n, "call")}`)));
  const against = str(d, "against");
  if (against === "original" || against === "current")
    details.push(
      line("with", t(current ? "the current rules" : "the rules as they ran")),
    );
  if (select) details.push(...selectedLines(select));
  if (skipped !== undefined && skipped > 0)
    details.push(line("skipped", t(plural(skipped, "call"))));
  if (replay !== undefined) details.push(line("replay", id(replay)));
  return { sentence, details };
};

/** How a replay's calls stand now: the result line (spec §3.11). */
export interface ReplayResult {
  text: string;
  tone: "accent" | "danger" | "secondary";
}

/**
 * The result line of a replay as read now: "1 delivered · 2 failed again:
 * schema mismatch, timeout", parts at 0 left out.
 */
export function replayResult(replay: Replay): ReplayResult {
  const p = replay.progress;
  const parts: string[] = [];
  if (p.delivered > 0) parts.push(`${integer.format(p.delivered)} delivered`);
  if (p.failed > 0) {
    const whys = [
      ...new Set(replay.failures.map((f) => whyOf(f.reason, f.last?.outcome))),
    ];
    const listed =
      whys.length > 2 ? `${whys.slice(0, 2).join(", ")}, …` : whys.join(", ");
    parts.push(
      `${integer.format(p.failed)} failed again${listed === "" ? "" : `: ${listed}`}`,
    );
  }
  const runs = p.pending + p.sending;
  if (runs > 0) parts.push(`${integer.format(runs)} running`);
  if (p.untracked > 0)
    parts.push(
      `${integer.format(p.untracked)} replayed again or deleted since`,
    );
  return {
    text: parts.length === 0 ? plural(replay.count, "call") : parts.join(" · "),
    tone: p.failed > 0 ? "danger" : runs > 0 ? "secondary" : "accent",
  };
}

/**
 * The calls that failed again, up to 10: "budget.add_row · evt_01KC2D… ·
 * schema mismatch", the event id a link (spec §3.11).
 */
export function failedLines(replay: Replay): TextLine[] {
  return replay.failures.map((f) =>
    line(
      "failed",
      id(`${f.app}.${f.action}`),
      t(" · "),
      { text: f.event, id: true, event: f.event },
      t(` · ${whyOf(f.reason, f.last?.outcome)}`),
    ),
  );
}

/** An action this page doesn't know (spec §3.9). */
const unknown = (entry: AuditEntry): Said => ({
  sentence: [t(`made a ${entry.kind} change`)],
  details: [
    line("action", id(entry.action)),
    ...Object.entries(entry.detail ?? {}).map(([k, v]) => line(k, id(json(v)))),
  ],
});

const DESCRIBERS: Readonly<Record<string, Describer>> = {
  "rule.applied": ruleApplied,
  "rule.rolled_back": ruleRolledBack,
  "contract.published": contractPublished,
  "app.paired": appPaired,
  "token.code_created": codeCreated,
  "token.revoked": tokenRevoked,
  "token.operator_created": operatorCreated,
  "settings.changed": settingsChanged,
  "replay.started": replayStarted,
};

/** The sentence and Details of an entry (spec §3). */
export function describe(entry: AuditEntry): Described {
  const known = Object.hasOwn(DESCRIBERS, entry.action)
    ? DESCRIBERS[entry.action]
    : undefined;
  let said: Said;
  if (entry.detail === null) {
    said = unknown({ ...entry, detail: {} });
    said = {
      sentence: said.sentence,
      details: [
        dangerLine(
          "detail",
          "can't be read. koopla audit verify reports this entry.",
        ),
        ...said.details,
      ],
      danger: true,
    };
  } else if (known) {
    said = known(entry.detail, entry);
  } else {
    said = unknown(entry);
  }
  return {
    actor: actorName(entry),
    sentence: said.sentence,
    tone: said.danger === true ? "danger" : "default",
    details: [...said.details, ...shared(entry, said.details)],
  };
}

/**
 * The lines every entry's Details end with (spec §3): apps, the credential
 * unless a line above shows the same id, the entry's number and id, and its
 * hash.
 */
function shared(entry: AuditEntry, above: readonly DetailLine[]): DetailLine[] {
  const out: DetailLine[] = [];
  if (entry.apps.length > 0)
    out.push({ kind: "apps", key: "apps", apps: entry.apps });
  const token = entry.token;
  const shown = above.some(
    (l) => l.kind === "text" && l.parts.some((p) => p.text === token),
  );
  if (token !== null && !shown) out.push(line("credential", id(token)));
  out.push(line("entry", t(`#${String(entry.seq)} · `), id(entry.id)));
  out.push({ kind: "hash", key: "hash", hash: entry.hash });
  return out;
}

/** "Show only rule changes": the tag button's name (spec §4). */
export const kindFilterName = (kind: string) => `Show only ${kind} changes`;

/** "Show only changes that involve shop": an app button's name (spec §4). */
export const appFilterName = (app: string) =>
  `Show only changes that involve ${app}`;
