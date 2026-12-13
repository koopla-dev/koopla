import type { AuditEntry, Replay } from "@koopla/spec/types";
import { whyOf } from "../../features/events/wording.js";
import { initials as initialsOf } from "../../ui/initials.js";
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
   * GET /api/v1/replays/{id} while Details is open (spec §3.14).
   */
  | { kind: "replay"; key: "result"; replay: string };

export interface Described {
  /** "Operator", a member's name, "Hub", the app's id, or a link's name. */
  actor: string;
  /**
   * "Link" for a link, shown before its name, which looks like an app id
   * (spec §2). The name alone is set in <bdi>.
   */
  actorLabel?: "Link";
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

/** "before → after": the arrow and before in text.secondary, after in accent. */
const change = (before: string, after: string): Part[] => [
  { text: `${before} → `, tone: "secondary" },
  { text: after, id: true, tone: "accent" },
];

/** A table's words for a key, when the key is its own: never a prototype's. */
const wordFor = (
  table: Readonly<Record<string, string>>,
  key: string | undefined,
): string | undefined =>
  key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;

/**
 * A member's name, or their email when the name is empty, or "A member" when
 * the hub doesn't know them (spec §3.18).
 */
function memberName(entry: AuditEntry): string {
  const member = entry.member;
  if (member === null) return "A member";
  return member.name.trim() === "" ? member.email : member.name;
}

/** A link actor's name: detail.link (ADR-0035 §12). */
const linkName = (entry: AuditEntry): string | undefined =>
  entry.detail === null ? undefined : str(entry.detail, "link");

/**
 * Who made the change (ADR-0019 §11): ids for apps, as Events shows them,
 * a member's name, and a link's name, which follows the word "Link"
 * (ADR-0035 §12).
 */
export function actorName(entry: AuditEntry): string {
  switch (entry.actor) {
    case "operator":
      return "Operator";
    case "member":
      return memberName(entry);
    case "hub":
      return "Hub";
    case "link":
      return linkName(entry) ?? "A link";
    case "app":
      return entry.app ?? "An app";
  }
}

/**
 * The avatar's letters (spec §2, §3.18): OP, the member's initials, the
 * app's or link's first letter, or K.
 */
export function initials(entry: AuditEntry): string {
  switch (entry.actor) {
    case "operator":
      return "OP";
    case "member": {
      const member = entry.member;
      // An email gives its first letter, as a pending invite's avatar does.
      return initialsOf(
        member !== null && member.name.trim() === ""
          ? member.email.charAt(0)
          : memberName(entry),
      );
    }
    case "hub":
      return "K";
    case "link":
      return (linkName(entry) ?? "?").charAt(0).toUpperCase();
    case "app":
      return (entry.app ?? "?").charAt(0).toUpperCase();
  }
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

/** An unescaped JSON Pointer token (RFC 6901). */
const unescape = (token: string) =>
  token.replaceAll("~1", "/").replaceAll("~0", "~");

/**
 * A breaking finding as the board writes it (ADR-0022 §9): "add_row ›
 * output.amount  number → string". at names the action or event and the
 * part, path the field; the reason follows two spaces later.
 */
function findingText(f: unknown): string | undefined {
  if (typeof f !== "object" || f === null || Array.isArray(f)) return undefined;
  const at = str(f as Detail, "at");
  const reason = str(f as Detail, "reason");
  const path = strings(f as Detail, "path") ?? [];
  if (at === undefined || reason === undefined) return undefined;
  const [, name, part] = at.split("/").slice(1).map(unescape);
  if (name === undefined) return undefined;
  const field = [...(part === undefined ? [] : [part]), ...path].join(".");
  return `${field === "" ? name : `${name} › ${field}`}  ${reason}`;
}

const contractPublished: Describer = (d, entry) => {
  const version = str(d, "version");
  const previous = d["previous"];
  const first = previous === null;
  const before = typeof previous === "string" ? previous : undefined;
  const breaking = num(d, "breaking") ?? 0;
  const raw = d["findings"];
  const findings = (Array.isArray(raw) ? raw : []).flatMap((f: unknown) => {
    const text = findingText(f);
    return text === undefined ? [] : [text];
  });
  const forApp = entry.actor === "app" ? undefined : entry.apps[0];
  const sentence: Part[] = [];
  if (version === undefined) sentence.push(t("published a contract"));
  else if (first && forApp === undefined)
    sentence.push(t("published its first contract, "), id(`v${version}`));
  else sentence.push(t("published contract "), id(`v${version}`));
  if (forApp !== undefined) sentence.push(t(" for "), id(forApp));
  if (breaking > 0)
    sentence.push(t(` with ${plural(breaking, "breaking change")}`));
  const details: DetailLine[] = [];
  if (first) details.push(line("from", t("none, its first contract")));
  else if (before !== undefined) details.push(line("from", id(`v${before}`)));
  for (const f of findings) details.push(dangerLine("breaking", f));
  // The entry keeps the first 20 (ADR-0022 §9).
  if (breaking > findings.length && findings.length > 0)
    details.push(
      dangerLine(
        "breaking",
        `and ${integer.format(breaking - findings.length)} more`,
      ),
    );
  return { sentence, details, danger: breaking > 0 };
};

/** "a", "a and b", "a, b and c": ids joined as a sentence says them. */
function idList(values: readonly string[]): Part[] {
  return values.flatMap((v, i) => [
    ...(i === 0 ? [] : [t(i === values.length - 1 ? " and " : ", ")]),
    id(v),
  ]);
}

/** Up to 3 rules are named in a sentence; more are counted (spec §3.11). */
const NAMED_RULES = 3;

/** "rule a", "rules a and b", "12 rules". */
function rulesPart(rules: readonly string[] | undefined): Part[] {
  if (rules === undefined || rules.length === 0) return [t("rules")];
  if (rules.length > NAMED_RULES) return [t(plural(rules.length, "rule"))];
  return [t(rules.length === 1 ? "rule " : "rules "), ...idList(rules)];
}

/** One rules line per rule, as the board lists changed rules. */
const rulesLines = (d: Detail): DetailLine[] =>
  ids("rules", strings(d, "rules") ?? []);

const rulePaused: Describer = (d, entry) => {
  const rules = strings(d, "rules");
  const app = str(d, "app");
  const version = str(d, "version");
  const against = str(d, "against");
  const contract = str(d, "cause") === "contract";
  const sentence = [t("paused "), ...rulesPart(rules)];
  if (contract && entry.actor === "hub") sentence.push(t(" automatically"));
  const details = rulesLines(d);
  if (contract && app !== undefined && version !== undefined) {
    const them = rules?.length === 1 ? "it" : "them";
    details.push(
      dangerLine("reason", `${app} contract v${version} breaks ${them}`),
    );
  }
  if (contract)
    details.push(
      line(
        "resume",
        t(
          against === undefined
            ? "when the contract passes"
            : `when the contract passes, or pin to v${against}`,
        ),
      ),
    );
  return { sentence, details, danger: contract };
};

/** Why a rule resumed, by the detail's cause (ADR-0022 §4). */
const RESUMED_BECAUSE: Readonly<Record<string, string>> = {
  restored: "its app's new version works with it again",
  changed: "the rule changed in a deploy",
  pinned: "pinned to a version it works with",
  manual: "resumed by hand",
};

const ruleResumed: Describer = (d) => {
  const rules = strings(d, "rules");
  const cause = str(d, "cause");
  const released = num(d, "released");
  const sentence = [t("resumed "), ...rulesPart(rules)];
  if (released !== undefined && released > 0)
    sentence.push(t(`, releasing ${plural(released, "queued call")}`));
  const details = rulesLines(d);
  const because = wordFor(RESUMED_BECAUSE, cause);
  if (because !== undefined) details.push(line("reason", t(because)));
  if (released !== undefined)
    details.push(
      line(
        "released",
        t(released === 0 ? "no queued calls" : plural(released, "queued call")),
      ),
    );
  return { sentence, details };
};

const rulePinned: Describer = (d) => {
  const rule = str(d, "rule");
  const app = str(d, "app");
  const version = str(d, "version");
  const previous = str(d, "previous");
  const sentence: Part[] =
    rule === undefined ? [t("pinned a rule")] : [t("pinned rule "), id(rule)];
  if (app !== undefined && version !== undefined)
    sentence.push(t(" to "), id(`${app} v${version}`));
  const details: DetailLine[] = [];
  if (version !== undefined)
    details.push(
      line(
        "pin",
        ...change(
          previous === undefined ? "none" : `v${previous}`,
          `v${version}`,
        ),
      ),
    );
  return { sentence, details };
};

/** Why a pin ended, by the detail's cause (ADR-0022 §5). */
const UNPINNED_BECAUSE: Readonly<Record<string, string>> = {
  deleted: "unpinned by hand",
  compatible: "its app's current version works with it",
  changed: "the rule changed in a deploy",
  removed: "the rule was removed in a deploy",
};

const ruleUnpinned: Describer = (d) => {
  const rule = str(d, "rule");
  const app = str(d, "app");
  const version = str(d, "version");
  const cause = str(d, "cause");
  const sentence: Part[] =
    rule === undefined
      ? [t("unpinned a rule")]
      : [t("unpinned rule "), id(rule)];
  if (app !== undefined && version !== undefined)
    sentence.push(t(" from "), id(`${app} v${version}`));
  const details: DetailLine[] = [];
  if (version !== undefined)
    details.push(line("pin", ...change(`v${version}`, "none")));
  const because = wordFor(UNPINNED_BECAUSE, cause);
  if (because !== undefined) details.push(line("reason", t(because)));
  return { sentence, details };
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
  const link = str(d, "link");
  const code = str(d, "code");
  const scopes = strings(d, "scopes");
  const expires = str(d, "expiresAt");
  // A link code names its link in place of scopes, first (ADR-0035 §4).
  if (link !== undefined) details.push(line("link", id(link)));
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
    sentence:
      link === undefined
        ? [t("created a one-time pairing code")]
        : [t("created a one-time link code for "), id(link)],
    details,
  };
};

/** link.created (spec §3.15): the link is the actor. */
const linkCreated: Describer = (d) => {
  const token = str(d, "token");
  const prefix = str(d, "prefix");
  const code = str(d, "code");
  const replaced = strings(d, "replaced") ?? [];
  const details: DetailLine[] = [];
  if (token !== undefined) details.push(line("token", id(token)));
  if (prefix !== undefined) details.push(line("prefix", id(`${prefix}…`)));
  if (code !== undefined) details.push(line("code", id(code)));
  details.push(...ids("replaced", replaced));
  return {
    sentence: [
      t(
        replaced.length === 0
          ? "linked a local hub"
          : "linked a local hub, replacing the one linked before",
      ),
    ],
    details,
  };
};

/** link.revoked (spec §3.16): by the operator, or the link unlinking. */
const linkRevoked: Describer = (d, entry) => {
  const link = str(d, "link");
  let sentence: Part[];
  if (entry.actor === "link") sentence = [t("unlinked its local hub")];
  else if (link === undefined) sentence = [t("revoked a link")];
  else sentence = [t("revoked the link "), id(link)];
  return { sentence, details: ids("tokens", strings(d, "tokens") ?? []) };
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

/** The notification channels' names in a sentence (spec §3.19). */
const CHANNELS: Readonly<Record<string, string>> = {
  email: "email",
  slack: "Slack",
  webhook: "webhook",
};

/** The kinds of notification, as the Notifications page names them. */
const KINDS_SENT: Readonly<Record<string, string>> = {
  contract_broke: "contract breaks",
  rule_failing: "failing rules",
};

const kindsText = (kinds: readonly string[]): string =>
  kinds.length === 0
    ? "nothing"
    : kinds.map((k) => wordFor(KINDS_SENT, k) ?? k).join(", ");

/** `hub.name` (spec §3.19): "renamed the hub from hub.local to acme-hub". */
function hubRenamed(d: Detail): Said {
  const before = d["before"];
  const after = d["after"];
  if (typeof before !== "string" || typeof after !== "string")
    return { sentence: [t("renamed the hub")], details: [] };
  return {
    sentence: [t("renamed the hub from "), id(before), t(" to "), id(after)],
    details: [line("hub.name", ...change(before, after))],
  };
}

/** `events.retention` (spec §3.19): days, "7d → 30d". */
function retentionChanged(d: Detail): Said {
  const before = num(d, "before");
  const after = num(d, "after");
  if (before === undefined || after === undefined)
    return { sentence: [t("changed event retention")], details: [] };
  return {
    sentence: [
      t(
        `changed event retention from ${String(before)} to ${String(after)} days`,
      ),
    ],
    details: [
      line(
        "events.retention",
        ...change(`${String(before)}d`, `${String(after)}d`),
      ),
    ],
  };
}

/**
 * `notifications.<channel>` (spec §3.19): one sentence by the first change
 * that applies, in the order on, off, URL, kinds; Details list every change.
 */
function channelChanged(channel: string, before: Detail, after: Detail): Said {
  const name = wordFor(CHANNELS, channel) ?? channel;
  const wasOn = before["enabled"] === true;
  const isOn = after["enabled"] === true;
  const from = str(before, "origin");
  const to = str(after, "origin");
  const sent = kindsText(strings(before, "kinds") ?? []);
  const sends = kindsText(strings(after, "kinds") ?? []);
  const urlChannel = channel !== "email";
  let sentence: Part[];
  if (!wasOn && isOn)
    sentence =
      urlChannel && to !== undefined
        ? [t(`turned on ${name} notifications to `), id(to)]
        : [t(`turned on ${name} notifications`)];
  else if (wasOn && !isOn) sentence = [t(`turned off ${name} notifications`)];
  else if (urlChannel && from !== to && to !== undefined)
    sentence = [t(`moved ${name} notifications to `), id(to)];
  else if (sent !== sends)
    sentence = [t(`changed what ${name} notifications send`)];
  else sentence = [t(`changed ${name} notifications`)];
  const details: DetailLine[] = [];
  if (wasOn !== isOn)
    details.push(
      line(
        "notifications",
        ...change(wasOn ? "on" : "off", isOn ? "on" : "off"),
      ),
    );
  if (sent !== sends) details.push(line("sends", ...change(sent, sends)));
  if (urlChannel && from !== to)
    details.push(line("endpoint", ...change(from ?? "none", to ?? "none")));
  return { sentence, details };
}

const settingsChanged: Describer = (d) => {
  const setting = str(d, "setting");
  if (setting === "hub.name") return hubRenamed(d);
  if (setting === "events.retention") return retentionChanged(d);
  const before = object(d, "before");
  const after = object(d, "after");
  if (setting?.startsWith("notifications.") === true && before && after)
    return channelChanged(
      setting.slice("notifications.".length),
      before,
      after,
    );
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

/** "a viewer", "an editor", "an owner": a role with its article. */
const asRole = (role: string): string =>
  `${/^[aeiou]/i.test(role) ? "an" : "a"} ${role}`;

const email = (d: Detail): Part[] => {
  const value = str(d, "email");
  return value === undefined ? [t("a member")] : [id(value)];
};

/** One `revoked` line per token id (spec §3.19). */
const revokedLines = (d: Detail): DetailLine[] =>
  ids("revoked", strings(d, "revoked") ?? []);

/** The member's, invite's and email's own lines, when the detail has them. */
function memberLines(d: Detail, keys: readonly string[]): DetailLine[] {
  return keys.flatMap((key) => {
    const value = str(d, key);
    return value === undefined ? [] : [line(key, id(value))];
  });
}

const memberInvited: Describer = (d) => {
  const role = str(d, "role");
  const expires = str(d, "expiresAt");
  const details = memberLines(d, ["invite"]);
  if (role !== undefined) details.push(line("role", t(role)));
  if (expires !== undefined)
    details.push(line("expires", t(dayAndTime(expires))));
  return {
    sentence: [
      t("invited "),
      ...email(d),
      ...(role === undefined ? [] : [t(` as ${asRole(role)}`)]),
    ],
    details,
  };
};

const memberInviteRevoked: Describer = (d) => {
  const replacedBy = str(d, "replacedBy");
  return {
    sentence: [
      t(
        replacedBy === undefined
          ? "withdrew the invite for "
          : "replaced the invite for ",
      ),
      ...email(d),
      ...(replacedBy === undefined ? [] : [t(" with a new one")]),
    ],
    details: [
      ...memberLines(d, ["invite"]),
      ...(replacedBy === undefined
        ? []
        : [line("replaced by", id(replacedBy))]),
    ],
  };
};

const memberJoined: Describer = (d) => {
  const role = str(d, "role");
  return {
    sentence: [t(role === undefined ? "joined" : `joined as ${asRole(role)}`)],
    details: memberLines(d, ["member", "email", "invite"]),
  };
};

const memberSignedInAgain: Describer = (d) => ({
  sentence: [t("signed in again with a new sign-in link")],
  details: memberLines(d, ["member", "invite"]),
});

const memberSignInReset: Describer = (d) => {
  const revoked = strings(d, "revoked") ?? [];
  return {
    sentence: [
      t("reset the sign-in for "),
      ...email(d),
      ...(revoked.length === 0
        ? []
        : [t(` and revoked ${plural(revoked.length, "token")}`)]),
    ],
    details: [...memberLines(d, ["member", "invite"]), ...revokedLines(d)],
  };
};

const memberRoleChanged: Describer = (d) => {
  const before = str(d, "before");
  const after = str(d, "after");
  const known = before !== undefined && after !== undefined;
  return {
    sentence: [
      t("changed "),
      ...email(d),
      ...(known ? [t(` from ${before} to ${after}`)] : []),
    ],
    details: [
      ...memberLines(d, ["member"]),
      ...(known ? [line("role", ...change(before, after))] : []),
    ],
  };
};

const memberRemoved: Describer = (d) => {
  const role = str(d, "role");
  return {
    sentence: [
      t("removed "),
      ...email(d),
      ...(role === undefined ? [] : [t(`, ${asRole(role)}`)]),
    ],
    details: [
      ...memberLines(d, ["member"]),
      ...(role === undefined ? [] : [line("role", t(role))]),
      ...revokedLines(d),
    ],
  };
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

/** "Dec 7, 10:00": a selection's since and until, local (spec §3.14). */
function dayAndTime(stored: string): string {
  const ms = Date.parse(stored);
  return Number.isNaN(ms) ? stored : `${monthDay(ms)}, ${hoursMinutes(ms)}`;
}

/** What the person asked a replay for, one line per part (spec §3.14). */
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

/** How a replay's calls stand now: the result line (spec §3.14). */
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
 * schema mismatch", the event id a link (spec §3.14).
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
  "rule.paused": rulePaused,
  "rule.resumed": ruleResumed,
  "rule.pinned": rulePinned,
  "rule.unpinned": ruleUnpinned,
  "contract.published": contractPublished,
  "app.paired": appPaired,
  "token.code_created": codeCreated,
  "token.revoked": tokenRevoked,
  "token.operator_created": operatorCreated,
  "settings.changed": settingsChanged,
  "replay.started": replayStarted,
  "member.invited": memberInvited,
  "member.invite_revoked": memberInviteRevoked,
  "member.joined": memberJoined,
  "member.signed_in_again": memberSignedInAgain,
  "member.sign_in_reset": memberSignInReset,
  "member.role_changed": memberRoleChanged,
  "member.removed": memberRemoved,
  "link.created": linkCreated,
  "link.revoked": linkRevoked,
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
    ...(entry.actor === "link" &&
      linkName(entry) !== undefined && { actorLabel: "Link" as const }),
    sentence: said.sentence,
    tone: said.danger === true ? "danger" : "default",
    details: [...by(entry), ...said.details, ...shared(entry, said.details)],
  };
}

/**
 * The first line of an entry made by a member (spec §3.18): who, with the
 * email as the hub has it now, or that the hub doesn't know them.
 */
function by(entry: AuditEntry): DetailLine[] {
  if (entry.actor !== "member") return [];
  const member = entry.member;
  if (member === null)
    return [
      line(
        "member",
        t(entry.token === null ? "unknown" : `unknown (token ${entry.token})`),
      ),
    ];
  return [line("by", id(`${memberName(entry)} · ${member.email}`))];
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
