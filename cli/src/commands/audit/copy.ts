// What koopla audit verify says, built from facts (spec dashboard-audit §9).
// The command decides when; this file decides the words.
import type { AuditBreak, AuditHead } from "@koopla/spec/types";
import { count, t, type Text } from "../../kit/index.js";

/** How many hex characters of a hash are shown to be noted (§9.2). */
export const SHORT_HASH = 12;

/** The spinner's label (§9.2). */
export const checking = (hub: string): string =>
  `Checking the audit log on ${hub}`;

/** The result line of an intact log: "Verified 1204 entries on hub.local". */
export function verified(entries: number, hub: string): Text {
  return [
    "Verified ",
    t.subject(count(entries, "entry", "entries")),
    ` on ${hub}`,
  ];
}

export const INTACT = "the chain is intact";
export const NOTHING = "Nothing to verify";
export const noEntries = (hub: string): string =>
  `${hub} has no audit entries yet`;

/** The head's key-value block (§9.2): its number, local time and hash. */
export function headFields(
  head: AuditHead,
  zone: string | undefined,
): readonly (readonly [string, Text])[] {
  return [
    ["head", `#${String(head.seq)} · ${localTime(head.at, zone)}`],
    ["hash", t.subject(head.hash.slice(0, SHORT_HASH))],
  ];
}

export const NOTE_HEAD =
  "Note the head somewhere else: a later check can show a rewrite against it";

/** The error's headline: it counts every break, listed or not (§9.3). */
export function brokenTitle(hub: string, breaks: number): string {
  return `The audit log on ${hub} is broken in ${count(breaks, "place")}`;
}

export function brokenWhy(entries: number): string {
  return `${count(entries, "entry", "entries")} checked. Something changed the hub's database outside the hub.`;
}

/** What happened at a break, in words (§9.3's table). */
export function happened(b: AuditBreak): string {
  switch (b.problem) {
    case "entry_changed":
      return "changed after it was written";
    case "link_broken":
      return "the entry before it was rewritten, hash included";
    case "entries_missing": {
      const from = b.missing?.from ?? b.seq;
      const to = b.missing?.to ?? b.seq;
      return from === to
        ? `entry #${String(from)} is missing`
        : `entries #${String(from)}–#${String(to)} are missing`;
    }
  }
}

/** A break's group title: "Entry #42  aud_…". */
export function breakTitle(b: AuditBreak): Text {
  return [t.subject(`Entry #${String(b.seq)}`), "  ", b.id];
}

/** A break's second item: its local time and action, dim. */
export function breakWhen(b: AuditBreak, zone: string | undefined): Text {
  return t.detail(`${localTime(b.at, zone)} · ${b.action}`);
}

/** After the last group when the hub listed only the first 100. */
export function moreBreaks(more: number): Text {
  return t.detail(`… and ${String(more)} more · the hub lists the first 100`);
}

export const SEE_FIRST = "see the first one";
export const COMPARE =
  "compare with a copy kept outside the hub: your webhook's log, or a CSV export";

/** The dashboard's page with the entry's id as its search (§9.3). */
export function entryUrl(hub: string, id: string): string {
  return `${hub}/audit?q=${encodeURIComponent(id)}`;
}

/** When the hub answers the check with a problem (E-HUB-ERROR). */
export const couldntCheck = (hub: string): string =>
  `${hub} couldn't check its audit log`;

/**
 * An RFC 3339 time as local "YYYY-MM-DD HH:MM:SS" (§9.2). zone is the TZ
 * the command runs in; undefined is the system's.
 */
export function localTime(at: string, zone: string | undefined): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`;
}
