// What koopla daemon start, stop and status say (ADR-0032 §6), and link,
// unlink and status's link block (ADR-0035 §9, spec cli-link). The commands
// decide when; this file decides the words. There is no artboard: the
// Designer reviews the snapshots.
import type { LocalHub } from "@koopla/spec/types";
import type { AutostartKind, DaemonPlatform } from "../../daemon/index.js";
import {
  count,
  itemsOf,
  t,
  type FieldValue,
  type NextStep,
  type Span,
  type Text,
  type Warning,
} from "../../kit/index.js";
import { LINK_DOCS, templateCommand } from "../shared/link.js";

export const STARTING = "Starting the local hub";
export const STOPPING = "Stopping the local hub";

/** "koopla-hub 0.2.0 · pid 4242" */
export function processDetails(state: LocalHub): readonly Text[] {
  return [`koopla-hub ${state.version}`, `pid ${String(state.pid)}`];
}

export const STARTED = "Started the local hub";
export const RESTARTED = "Restarted the local hub";
export const ALREADY_RUNNING = "The local hub is already running";
export const STOPPED = "Stopped the local hub";
/** stop's line when only the login entry was there. */
export const NOT_AT_LOGIN_NOW = "The local hub won't start at login";
export const WASNT_RUNNING = "it wasn't running";
export const RUNNING = "The local hub is running";
export const NOT_RUNNING = "The local hub isn't running";
export const NOTHING_TO_STOP = "nothing to stop";

/** After a restart: what ran before, when it was another version. */
export function wasVersion(before: string): Text {
  return `was ${before}`;
}

/** Under stop's line: whether it starts at login now. */
export const NOT_AT_LOGIN = "it won't start at login";

/**
 * Under status's line when it isn't running: binaryGone, the entry runs a
 * koopla-hub that no longer exists, so the next login can't start it.
 */
export function notRunningDetail(
  installed: boolean,
  binaryGone: boolean,
): Text {
  if (installed && binaryGone) return "the next login can't start it";
  return installed
    ? "it starts at the next login"
    : "not set to start at login";
}

/** The login entry, as the "login" field shows it. */
export function loginField(
  kind: AutostartKind | null,
  installed: boolean,
): FieldValue {
  if (kind === null) return "not set up · no systemd user manager";
  if (!installed) return "not set up";
  switch (kind) {
    case "launchd":
      return ["starts it · LaunchAgent ", t.subject("dev.koopla.hub")];
    case "systemd":
      return [
        "starts it · systemd user unit ",
        t.subject("koopla-hub.service"),
      ];
    case "run-key":
      return ["starts it · Run key ", t.subject("KooplaHub")];
  }
}

/** The facts under every result: where it serves and where its files are. */
export function fields(facts: {
  readonly url: string | null;
  readonly login: FieldValue;
  readonly home: string;
  readonly log: string;
  readonly token: string;
}): readonly (readonly [string, FieldValue])[] {
  return [
    ...(facts.url === null ? [] : [["url", t.link(facts.url)] as const]),
    ["login", facts.login],
    ["home", t.path(facts.home)],
    ["log", t.path(facts.log)],
    ["token", t.path(facts.token)],
  ];
}

/** The Next block once the daemon runs. */
export function runningSteps(dashboard: string): readonly NextStep[] {
  return [
    { label: "Pair an app", command: t.koopla("pair") },
    { label: "Sign in with the token file", command: t.link(dashboard) },
  ];
}

/** The Next block while it doesn't run. */
export const START_STEP: NextStep = {
  label: "Start it",
  command: t.koopla("daemon", "start"),
};

/** After a stop: how to have it back. */
export const STOPPED_NOTE: Text = [
  t.koopla("daemon", "start"),
  t.detail(" runs it again, now and at every login"),
];

export function noAutostart(): Warning {
  return {
    code: "W-NO-AUTOSTART",
    message: "The local hub won't start at the next login",
    context: ["no systemd user manager"],
    fix: [
      "Run ",
      t.koopla("daemon", "start"),
      " after you sign in, or turn on systemd for your user",
    ],
  };
}

export function versionSkew(hub: string, cli: string, binary: string): Warning {
  return {
    code: "W-VERSION-SKEW",
    message: [
      "koopla-hub is ",
      t.subject(hub),
      " and koopla is ",
      t.subject(cli),
    ],
    fix: "Install the same version of both: they ship together",
    details: { hub, cli, binary },
  };
}

export function binaryMissing(binary: string): Warning {
  return {
    code: "W-DAEMON-BINARY-MISSING",
    message: "The login entry runs a koopla-hub that no longer exists",
    context: [binary],
    fix: [
      "Run ",
      t.koopla("daemon", "start"),
      " to use the koopla-hub installed now",
    ],
    details: { binary },
  };
}

/** A command that shows the last lines of the log. */
export function tailCommand(platform: DaemonPlatform, log: string): string {
  return platform === "win32"
    ? `Get-Content -Tail 50 "${log}"`
    : `tail -n 50 "${log}"`;
}

/** A command that finds what listens on port 7400. */
export function portCommand(platform: DaemonPlatform): string {
  return platform === "win32"
    ? "netstat -ano | findstr :7400"
    : "lsof -nP -iTCP:7400 -sTCP:LISTEN";
}

/** A command that stops a process for good. */
export function killCommand(platform: DaemonPlatform, pid: number): string {
  return platform === "win32"
    ? `Stop-Process -Id ${String(pid)} -Force`
    : `kill -9 ${String(pid)}`;
}

// Linking to a team hub (ADR-0035 §9, spec cli-link). "The local hub" and
// "the team hub", never "daemon" or "upstream"; shared apps, never
// exported; waiting to send, never outbox (spec cli-link §1).

/** The states' lines (spec cli-link §2). */
export function linkedLine(host: string, link: string): Text {
  return ["Linked to ", t.subject(host), " as ", t.subject(link)];
}
export function reconnectingLine(host: string, link: string): Text {
  return ["Reconnecting to ", t.subject(host), " as ", t.subject(link)];
}
export const NOT_LINKED = "Not linked to a team hub";
/** Under status's "Not linked" line: advice, so the feature can be found. */
export const NOT_LINKED_ADVICE: Text = [
  t.koopla("daemon", "link"),
  t.advice(" shares local apps with one"),
];

/** "for 2 hours", "for under a minute": how long it has been linked. */
export function linkedFor(span: string | undefined): string {
  return `for ${span ?? "under a minute"}`;
}
/** "down for 3 minutes". */
export function downFor(span: string | undefined): string {
  return `down for ${span ?? "under a minute"}`;
}
/** "next try in 8s", or "trying now" once retryAt has passed. */
export function nextTry(wait: string | undefined): string {
  return wait === undefined ? "trying now" : `next try in ${wait}`;
}

/** W-LINK-REVOKED (spec cli-link §3.4, §6.1). */
export function revokedWarning(facts: {
  readonly host: string | undefined;
  readonly hub: string | null;
  readonly link: string | null;
  readonly when: string | undefined;
}): Warning {
  const { host, hub, link, when } = facts;
  return {
    code: "W-LINK-REVOKED",
    message:
      host === undefined
        ? "The team hub revoked this link"
        : [t.subject(host), " revoked this link"],
    context: [
      ...(link === null ? [] : [`as ${link}`]),
      ...(when === undefined ? [] : [when]),
    ],
    fix: [
      "Ask its operator for a new link code, then run ",
      templateCommand(
        "daemon",
        "link",
        hub ?? "<team-hub-url>",
        "--code",
        "<code>",
      ),
    ],
    details: { hub, link },
  };
}

/** The link block's fields (spec cli-link §3.1, §3.2). */
export function linkFields(facts: {
  readonly hub: string;
  readonly host: string;
  readonly why: string | undefined;
  readonly waiting: number;
  readonly failed: number;
}): readonly (readonly [string, FieldValue])[] {
  return [
    ["team hub", t.link(facts.hub)],
    ...(facts.why === undefined ? [] : [["why", facts.why] as const]),
    ["outbox", outboxValue(facts.waiting, facts.failed, facts.host)],
  ];
}

/** What the outbox field says: in words, never only dim when it counts. */
function outboxValue(waiting: number, failed: number, host: string): Text {
  const waits = `${count(waiting, "event")} waiting to send`;
  if (failed === 0)
    return waiting === 0 ? t.detail("nothing waiting to send") : waits;
  if (waiting === 0)
    return [
      `${count(failed, "event")} refused by ${host} · `,
      t.link(LINK_DOCS),
    ];
  return `${waits} · ${String(failed)} refused by ${host}`;
}

export const SHARED_APPS = "Shared apps";

/** A shared app's detail (spec cli-link §3.1): none when it's connected. */
export function sharedAppDetail(
  online: boolean,
  session: boolean,
  host: string,
): string | undefined {
  if (!online) return `closed here, so ${host} holds its calls`;
  return session ? undefined : "reconnecting";
}

/** The second column of a shared app's row: its name on the team hub. */
export function sharedAs(linked: string): Text {
  return ["as ", t.subject(linked)];
}

// koopla daemon link (spec cli-link §4).

export function linking(host: string): string {
  return `Linking to ${host}`;
}

export const CODE_QUESTION = "Link code";
export function codeHint(host: string): string {
  return `from ${host}'s operator`;
}

export function appsQuestion(host: string): Text {
  return `Which local apps should join ${host}'s shared rules?`;
}

/** A row's detail in the apps prompt: "1.2.0 · closed". */
export function appChoiceDetail(version: string, online: boolean): string {
  return `${version} · ${online ? "running" : "closed"}`;
}

/** Under the prompt's hint when Enter comes with nothing selected. */
export const CHOOSE_ONE: Text = [
  "Choose at least one app · use ",
  t.koopla("daemon", "unlink"),
  " to share none",
];

/**
 * Under the prompt's hint: the ids too long to share, whole, at most 3
 * and then how many more (spec cli-link §4.2).
 */
export function notListed(ids: readonly string[]): Text {
  const shown = ids.slice(0, 3).join(", ");
  const more = ids.length > 3 ? ` … and ${String(ids.length - 3)} more` : "";
  return `Not listed: ${shown}${more} · ids over ${String(MAX_SHARED_ID)} characters can't be shared`;
}

/**
 * The longest local id a link can share: a linked id is the link's name, a
 * hyphen and the id, and a name has up to 20 characters (ADR-0035 §3).
 */
export const MAX_SHARED_ID = 63 - 20 - 1;

/** The most apps one link shares (ADR-0035 §3). */
export const MAX_SHARED_APPS = 32;

/** "in 1.4s", and for a new code "with a new link code" (§4.3). */
export function linkedDetails(
  elapsed: string,
  again: boolean,
): readonly Text[] {
  return again ? [`in ${elapsed}`, "with a new link code"] : [`in ${elapsed}`];
}
export function linkedAgainLine(host: string, link: string): Text {
  return [...itemsOf(linkedLine(host, link)), " again"];
}

/** The closing hint: what the team writes in shared rules (§4.3). */
export function rulesHint(link: string, apps: readonly string[]): Text {
  const [only] = apps;
  return apps.length === 1 && only !== undefined
    ? ["Shared rules call this app ", t.subject(only)]
    : ["Shared rules call these apps ", t.subject(`${link}-<app>`)];
}

/** W-LINK-RECONNECTING (§4.4). */
export function reconnectingWarning(why: string | undefined): Warning {
  return {
    code: "W-LINK-RECONNECTING",
    message: "Not connected yet",
    ...(why === undefined ? {} : { context: [why] }),
    fix: [
      "The local hub keeps trying on its own. ",
      t.koopla("daemon", "status"),
      " shows when it's connected.",
    ],
  };
}

/** §4.5: the apps changed without a new code. */
export function updatedLine(host: string): Text {
  return ["Updated the apps shared with ", t.subject(host)];
}
export function updatedDetails(
  shared: number,
  added: number,
  removed: number,
): readonly Text[] {
  return [
    `${String(shared)} shared`,
    ...(added > 0 ? [`${String(added)} added`] : []),
    ...(removed > 0 ? [`${String(removed)} removed`] : []),
  ];
}
export const NO_CHANGES = "No changes";
export function alreadyShared(host: string, apps: number): string {
  return `${host} already has ${apps === 1 ? "this app" : `these ${String(apps)} apps`}`;
}

/** The aside after apps stop being shared (§4.5). */
export function noLongerShared(
  host: string,
  local: readonly string[],
  linked: readonly string[],
): Text {
  const one = local.length === 1;
  return [
    `No longer shared: ${local.join(", ")}. ${host} holds calls for `,
    ...andList(linked.map((id) => t.subject(id))),
    ` until you share ${one ? "it" : "them"} again.`,
  ];
}

// koopla daemon unlink (spec cli-link §5).

export function unlinkQuestion(
  host: string,
  force: boolean,
  waiting: number,
): Text {
  if (!force)
    return [
      "Unlink from ",
      t.subject(host),
      "? ",
      t.detail("Linking again takes a new link code"),
    ];
  return [
    "Unlink from ",
    t.subject(host),
    " without telling it?",
    ...(waiting === 0
      ? []
      : [" ", t.detail(`${count(waiting, "waiting event")} are dropped`)]),
  ];
}

export function sending(waiting: number, host: string): string {
  return `Sending ${count(waiting, "waiting event")} to ${host}`;
}
export function unlinking(host: string): string {
  return `Unlinking from ${host}`;
}

export function unlinkedLine(host: string, forced: boolean): Text {
  return ["Unlinked from ", t.subject(host), ...(forced ? [" here"] : [])];
}
export function unlinkedDetails(facts: {
  readonly link: string;
  readonly sent: number;
  readonly dropped: number;
  readonly revoked: boolean;
}): readonly Text[] {
  return [
    facts.link,
    ...(facts.sent > 0 ? [`sent ${count(facts.sent, "waiting event")}`] : []),
    ...(facts.dropped > 0
      ? [`dropped ${count(facts.dropped, "waiting event")}`]
      : []),
    ...(facts.revoked ? ["revoked the link"] : []),
  ];
}

/** The "no lost calls" promise in words, naming up to 3 apps (§5). */
export function heldCalls(host: string, apps: readonly string[]): Text {
  const named = apps.slice(0, 3).map((id) => t.subject(id));
  const more = apps.length - named.length;
  return [
    `${host} holds calls for `,
    ...andList(more > 0 ? [...named, count(more, "more app")] : named),
    " until this local hub links again.",
  ];
}

export const NOTHING_TO_UNLINK: readonly [Text, Text] = [
  NOT_LINKED,
  "nothing to unlink",
];
export function alreadyRevoked(host: string | undefined): readonly Text[] {
  return [`${host ?? "The team hub"} had already revoked this link`];
}
export const UNLINKED = "Unlinked";

/** After a declined unlink: nothing changed. */
export function stillLinked(host: string): string {
  return `Nothing changed: the local hub is still linked to ${host}.`;
}

/** W-LINK-FORCED (§5.1). */
export function forcedWarning(host: string, link: string): Warning {
  return {
    code: "W-LINK-FORCED",
    message: ["The link still works on ", t.subject(host)],
    fix: [
      "Its token stays valid there until the team hub's operator revokes it. Ask them to run: ",
      t.koopla("links", "revoke", link),
    ],
    details: { link },
  };
}

/** "a, b and c". */
function andList(items: readonly Text[]): (string | Span)[] {
  const out: (string | Span)[] = [];
  items.forEach((item, i) => {
    if (i > 0) out.push(i === items.length - 1 ? " and " : ", ");
    out.push(...itemsOf(item));
  });
  return out;
}
