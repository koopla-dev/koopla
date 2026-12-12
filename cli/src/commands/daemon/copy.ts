// What koopla daemon start, stop and status say (ADR-0032 §6). The commands
// decide when; this file decides the words. There is no artboard: the
// Designer reviews the snapshots.
import type { LocalHub } from "@koopla/spec/types";
import type { AutostartKind, DaemonPlatform } from "../../daemon/index.js";
import {
  t,
  type FieldValue,
  type NextStep,
  type Text,
  type Warning,
} from "../../kit/index.js";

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
