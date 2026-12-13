// What koopla links code, list and revoke say (ADR-0035 §9, spec cli-link
// §7). The team hub is named by its name, as rules apply names it. The
// commands decide when; this file decides the words.
import type { Link } from "@koopla/spec/types";
import { count, t, type Row, type Text } from "../../kit/index.js";
import { ago } from "../shared/time.js";

export const JOB = "make and revoke a hub's links";

// koopla links code (§7.1).

export function made(link: string, hub: string): Text {
  return ["Made a link code for ", t.subject(link), " on ", t.subject(hub)];
}
export function madeDetails(expires: string | undefined): readonly Text[] {
  return [`expires in ${expires ?? "under a minute"}`, "single use"];
}

export function runOn(link: string): string {
  return `Run on ${link}'s machine`;
}

/** Under the Next block when --hub is loopback: the command can't work as is. */
export function useTheirAddress(link: string): string {
  return `Use the address ${link}'s machine reaches this hub at.`;
}

/** When the name is linked now: a new code replaces that link. */
export function replaces(link: string): Text {
  return [
    t.subject(link),
    " is linked now. Using this code replaces that link, and its local hub is unlinked.",
  ];
}

export function cantMake(link: string, hub: string): string {
  return `${hub} can't make a link code for ${link}`;
}

// koopla links list (§7.2).

export function linksOn(hub: string): Text {
  return t.subject(`Links on ${hub}`);
}

export function noLinks(hub: string): Text {
  return ["No links on ", t.subject(hub)];
}

/** A link's two rows: its facts, then its apps at the name's column. */
export function linkRows(link: Link, now: number): readonly Row[] {
  const apps = link.apps.length;
  const used =
    link.lastUsedAt === null
      ? "never used"
      : `last used ${ago(Date.parse(link.lastUsedAt), now)}`;
  const connected =
    apps === 0
      ? "0 apps"
      : `${String(link.connected)} of ${count(apps, "app")} connected`;
  return [
    {
      symbol: link.connected > 0 ? "live" : "offline",
      cells: [t.subject(link.name), t.detail(connected)],
      details: [used, `${link.prefix}…`],
    },
    {
      symbol: null,
      cells: [
        apps === 0 ? t.detail("no apps shared yet") : link.apps.join(" · "),
      ],
    },
  ];
}

export const REVOKE_ONE: Text = [
  "Revoke one with ",
  { role: "koopla", text: "links revoke <name>" },
];

// koopla links revoke (§7.3).

export function revokeQuestion(link: string, hub: string, apps: number): Text {
  return [
    "Revoke ",
    t.subject(link),
    "'s link on ",
    t.subject(hub),
    "?",
    ...(apps === 0
      ? []
      : [" ", t.detail(`Its ${count(apps, "app")} go offline`)]),
  ];
}

export function revoked(link: string, hub: string): Text {
  return ["Revoked ", t.subject(link), "'s link on ", t.subject(hub)];
}
export function revokedDetails(apps: number): readonly Text[] {
  return apps === 0 ? [] : [`${count(apps, "app")} offline`];
}

/** The aside: the hub keeps the apps and holds their calls. */
export function kept(hub: string, apps: readonly string[]): Text | undefined {
  if (apps.length === 0) return undefined;
  return `${hub} keeps ${joinAnd(apps)}, and holds their calls.`;
}

/** The aside's last line: how to bring the link back. */
export function linkAgain(link: string): Text {
  return [`To link ${link} again: `, t.koopla("links", "code", link)];
}

export function notLinked(link: string): Text {
  return [t.subject(link), " isn't linked"];
}
export const NOTHING_TO_REVOKE = "nothing to revoke";

export function stillWorks(link: string): string {
  return `Nothing changed: ${link}'s link still works.`;
}

function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}
