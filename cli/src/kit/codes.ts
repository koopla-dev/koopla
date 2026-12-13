// Exit codes, and the one catalogue of error and warning codes
// (ADR-0006 §5). A PR that adds a code adds its row here, its error class and
// snapshots of its rendering.

export const ExitCode = {
  Ok: 0,
  Failed: 1,
  Usage: 2,
  HubUnreachable: 3,
  Interrupted: 130,
  Terminated: 143,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

export const errorCodes = {
  "E-UNKNOWN-COMMAND": {
    exit: ExitCode.Usage,
    summary: "The command isn't one koopla has.",
  },
  "E-UNKNOWN-FLAG": {
    exit: ExitCode.Usage,
    summary: "The flag isn't one the command takes.",
  },
  "E-BAD-ARGUMENT": {
    exit: ExitCode.Usage,
    summary: "An argument or flag value is missing or invalid.",
  },
  "E-NEEDS-ANSWER": {
    exit: ExitCode.Usage,
    summary:
      "A question needs an answer, but there is no terminal to ask in and no flag answered it.",
  },
  "E-HUB-UNREACHABLE": {
    exit: ExitCode.HubUnreachable,
    summary: "Nothing answered at the hub's address.",
  },
  "E-NO-PACKAGE-JSON": {
    exit: ExitCode.Failed,
    summary:
      "There is no package.json, or Python project file, in the current folder.",
  },
  "E-FRAMEWORK-UNSUPPORTED": {
    exit: ExitCode.Failed,
    summary: "koopla init can't read this app's framework yet.",
  },
  "E-PYTHON-ENV": {
    exit: ExitCode.Failed,
    summary:
      "init needs the app's own Python, 3.11 or later, with its packages installed, to read the app's types.",
  },
  "E-PYTHON-APP": {
    exit: ExitCode.Failed,
    summary:
      "init can't load the app object it needs to read a Python app's routes and types.",
  },
  "E-MANIFEST-INVALID": {
    exit: ExitCode.Failed,
    summary: "koopla.json isn't JSON, or fails the spec's checks.",
  },
  "E-MANIFEST-YAML": {
    exit: ExitCode.Failed,
    summary: "The app has koopla.yaml, and the SDK reads only koopla.json.",
  },
  "E-INSTALL-FAILED": {
    exit: ExitCode.Failed,
    summary: "The package manager couldn't add a package.",
  },
  "E-MANIFEST-MISSING": {
    exit: ExitCode.Failed,
    summary: "There is no koopla.json in the current folder.",
  },
  "E-NOT-A-HUB": {
    exit: ExitCode.Failed,
    summary: "Something answered at the address, but not as a Koopla hub.",
  },
  "E-PAIRING-CODE-INVALID": {
    exit: ExitCode.Failed,
    summary: "The hub doesn't know the pairing code.",
  },
  "E-PAIRING-CODE-EXPIRED": {
    exit: ExitCode.Failed,
    summary: "The pairing code is older than 10 minutes.",
  },
  "E-PAIRING-CODE-USED": {
    exit: ExitCode.Failed,
    summary: "The pairing code already paired an app.",
  },
  "E-TOO-MANY-ATTEMPTS": {
    exit: ExitCode.Failed,
    summary: "The hub refuses pairing codes for now, after too many failed.",
  },
  "E-SCOPE-MISSING": {
    exit: ExitCode.Failed,
    summary:
      "The pairing code or token doesn't grant a scope the command needs.",
  },
  "E-VERSION-CONFLICT": {
    exit: ExitCode.Failed,
    summary: "The hub has this app version with a different manifest.",
  },
  "E-HUB-ERROR": {
    exit: ExitCode.Failed,
    summary: "The hub refused the request, or failed while handling it.",
  },
  "E-ENV-FILE-TRACKED": {
    exit: ExitCode.Failed,
    summary:
      "Git tracks .env.local, so a token written there would be committed.",
  },
  "E-FILE-UNWRITABLE": {
    exit: ExitCode.Failed,
    summary: "A file koopla needs to write can't be written.",
  },
  "E-RULES-INCOMPATIBLE": {
    exit: ExitCode.Failed,
    summary:
      "A rule that uses the app breaks with its new manifest, so the hub paused it.",
  },
  "E-MCP-UNREACHABLE": {
    exit: ExitCode.Failed,
    summary:
      "The hub couldn't list the tools of the MCP server at the address given.",
  },
  "E-MCP-AUTHORIZATION": {
    exit: ExitCode.Failed,
    summary:
      "The MCP server needs a sign-in or a bearer token, refused the one given, or signs in at a server the hub can't use.",
  },
  "E-MCP-SIGN-IN": {
    exit: ExitCode.Failed,
    summary:
      "The browser sign-in for an MCP server was denied, refused, or didn't finish.",
  },
  "E-APP-MANAGED": {
    exit: ExitCode.Failed,
    summary:
      "The hub's MCP config declares the app, so only the hub's operator changes it.",
  },
  "E-OPERATOR-TOKEN-MISSING": {
    exit: ExitCode.Failed,
    summary:
      "KOOPLA_OPERATOR_TOKEN isn't set, and only the operator can change a hub's rules.",
  },
  "E-OPERATOR-TOKEN-INVALID": {
    exit: ExitCode.Failed,
    summary:
      "KOOPLA_OPERATOR_TOKEN isn't an operator token, or the hub doesn't accept it.",
  },
  "E-RULE-SYNTAX": {
    exit: ExitCode.Failed,
    summary:
      "A rule file isn't valid YAML or JSON, or holds more than one rule.",
  },
  "E-RULES-INVALID": {
    exit: ExitCode.Failed,
    summary:
      "A rule breaks the rule schema, or doesn't match the live contracts.",
  },
  "E-RULES-CHANGED": {
    exit: ExitCode.Failed,
    summary:
      "Someone applied other rules to the hub after this plan, so nothing was applied.",
  },
  "E-CONTRACTS-CHANGED": {
    exit: ExitCode.Failed,
    summary:
      "Apps kept publishing new contracts while the hub checked the rules.",
  },
  "E-NOTHING-TO-ROLL-BACK": {
    exit: ExitCode.Failed,
    summary:
      "No rules have been applied to the hub, so there's no earlier set.",
  },
  "E-DRAFTS-NOT-WRITTEN": {
    exit: ExitCode.Failed,
    summary:
      "A draft couldn't be written into its rule file: the file changed, or it's outside the folder.",
  },
  "E-AUDIT-CHAIN-BROKEN": {
    exit: ExitCode.Failed,
    summary:
      "The hub's audit log has entries that were changed, rewritten or removed.",
  },
  "E-REPLAY-TOO-LARGE": {
    exit: ExitCode.Failed,
    summary:
      "More than 1000 failed calls match the replay, so nothing was replayed.",
  },
  "E-REPLAY-FAILED": {
    exit: ExitCode.Failed,
    summary: "Replayed calls failed again.",
  },
  "E-TOKEN-MISSING": {
    exit: ExitCode.Failed,
    summary:
      "Neither KOOPLA_TOKEN nor .env.local holds a token, so the hub can't check this app.",
  },
  "E-TOKEN-INVALID": {
    exit: ExitCode.Failed,
    summary:
      "KOOPLA_TOKEN isn't an app or CI token, or the hub doesn't accept it.",
  },
  "E-TOKEN-OTHER-APP": {
    exit: ExitCode.Failed,
    summary: "KOOPLA_TOKEN belongs to another app than koopla.json's.",
  },
  "E-PLATFORM-UNSUPPORTED": {
    exit: ExitCode.Failed,
    summary: "The local hub runs only on macOS, Linux and Windows.",
  },
  "E-HUB-BINARY-MISSING": {
    exit: ExitCode.Failed,
    summary: "koopla daemon start can't find the koopla-hub binary.",
  },
  "E-HUB-BINARY-INVALID": {
    exit: ExitCode.Failed,
    summary:
      "The file found as koopla-hub doesn't answer --version as a Koopla hub.",
  },
  "E-PORT-IN-USE": {
    exit: ExitCode.Failed,
    summary:
      "Another hub or another program already serves port 7400, where the local hub runs.",
  },
  "E-DAEMON-START-FAILED": {
    exit: ExitCode.Failed,
    summary: "The local hub didn't answer within 15 seconds of its start.",
  },
  "E-DAEMON-STOP-FAILED": {
    exit: ExitCode.Failed,
    summary: "The local hub was still running 10 seconds after its stop.",
  },
  "E-DAEMON-NOT-RUNNING": {
    exit: ExitCode.Failed,
    summary: "The local hub isn't running, and the command needs it.",
  },
  "E-LINK-CODE": {
    exit: ExitCode.Failed,
    summary:
      "The team hub refused the link code: unknown, expired, used, or not a link code.",
  },
  "E-LINK-UNREACHABLE": {
    exit: ExitCode.Failed,
    summary: "The local hub couldn't reach the team hub to link or unlink.",
  },
  "E-LINK-UNSUPPORTED": {
    exit: ExitCode.Failed,
    summary: "The team hub's koopla-hub is older than links.",
  },
  "E-LINK-OTHER-HUB": {
    exit: ExitCode.Failed,
    summary: "The local hub is linked to another team hub.",
  },
  "E-LINK-INSECURE-URL": {
    exit: ExitCode.Failed,
    summary: "The team hub's address is http:// and not on this machine.",
  },
  "E-LINK-APP-UNKNOWN": {
    exit: ExitCode.Failed,
    summary: "--app names an app the local hub doesn't have, or it has none.",
  },
  "E-LINK-APP-ID-TOO-LONG": {
    exit: ExitCode.Failed,
    summary:
      "An app id is longer than 42 characters, so its name on the team hub would pass 63.",
  },
  "E-LINK-NOT-FOUND": {
    exit: ExitCode.Failed,
    summary: "The team hub never had a link with that name.",
  },
  "E-DEV-HUB-START": {
    exit: ExitCode.Failed,
    summary:
      "koopla dev ran koopla-hub, but no hub was ready within 15 seconds, or it exited first.",
  },
  "E-DEV-HUB-STOPPED": {
    exit: ExitCode.Failed,
    summary:
      "The dev hub stopped under koopla dev: the koopla dev that started it quit, or the hub failed.",
  },
  "E-DEV-ALREADY-RUNNING": {
    exit: ExitCode.Failed,
    summary:
      "Another koopla dev already runs in this folder and holds its .env.local.",
  },
  "E-INTERNAL": {
    exit: ExitCode.Failed,
    summary: "koopla hit a bug.",
  },
} as const satisfies Record<`E-${string}`, { exit: ExitCode; summary: string }>;

export const warningCodes = {
  "W-SCHEMA-ANY": {
    summary:
      "A schema accepts any value, so contract checks can't see changes.",
  },
  "W-MANIFEST-MISMATCH": {
    summary:
      "koopla.json and the code's SDK declarations name different actions or events, so connect() fails.",
  },
  "W-MANIFEST-STALE": {
    summary:
      "koopla.json declares an action or event init can't find in the code, so other apps may rely on something this app no longer serves.",
  },
  "W-NOTHING-FOUND": {
    summary:
      "init found nothing in the code to offer, so koopla.json declares no actions or events.",
  },
  "W-SDK-UNRESOLVED": {
    summary:
      "The code declares actions or events with @koopla/sdk, and init can't read them until the SDK is installed.",
  },
  "W-VERSION-UNCHANGED": {
    summary:
      "koopla.json changed and its version didn't, so publishing it may get version_conflict.",
  },
  "W-AGENTS-MD-MARKERS": {
    summary: "AGENTS.md's koopla markers don't pair up, so it was left alone.",
  },
  "W-PLAIN-HTTP": {
    summary:
      "A token crosses plain HTTP to or from a hub that isn't on this machine.",
  },
  "W-CALLBACK-ADDRESS": {
    summary:
      "After an OAuth sign-in, the browser is sent to a hub address other than the one pair used.",
  },
  "W-ENV-SHADOWED": {
    summary:
      "The environment sets a variable that overrides what pair wrote to .env.local.",
  },
  "W-MCP-TOOL-SKIPPED": {
    summary: "An MCP server's tool can't be an action, so rules can't call it.",
  },
  "W-MCP-PATTERN-DROPPED": {
    summary:
      "A tool's pattern isn't portable, so the hub dropped it and accepts more there than the server does.",
  },
  "W-RULES-UNCOMMITTED": {
    summary:
      "The rules folder has uncommitted changes, so the hub would run rules that aren't in git.",
  },
  "W-DRAFT-STALE": {
    summary:
      "A draft was saved from a rule that has changed since, so rules pull left it in the dashboard.",
  },
  "W-REPLAY-SKIPPED": {
    summary:
      "Failed calls the replay takes can't be replayed with the rules it was asked for, or changed before it started.",
  },
  "W-REPLAY-RUNNING": {
    summary:
      "Replayed calls were still pending or sending when koopla replay stopped waiting. The replay goes on.",
  },
  "W-MAJOR-VERSION-NEEDED": {
    summary:
      "A breaking change that no rule uses still needs a new major version, because other callers may rely on it.",
  },
  "W-MANIFEST-DRIFT": {
    summary:
      "koopla.json is behind the code, so koopla test checked an older contract than the one the app serves.",
  },
  "W-NO-AUTOSTART": {
    summary:
      "There is no systemd user manager, so the local hub runs now but won't start at the next login.",
  },
  "W-VERSION-SKEW": {
    summary: "The koopla-hub binary isn't the same version as the koopla CLI.",
  },
  "W-DAEMON-BINARY-MISSING": {
    summary:
      "The login entry runs a koopla-hub binary that no longer exists, so the local hub won't start at the next login.",
  },
  "W-DAEMON-TOKEN-REFUSED": {
    summary:
      "The local hub didn't accept its operator-token file, so koopla pair asks for a pairing code.",
  },
  "W-LINK-RECONNECTING": {
    summary:
      "Linked, but the local hub hasn't connected within 15 seconds. It keeps trying.",
  },
  "W-LINK-FORCED": {
    summary:
      "Unlinked with --force: the link's token still works on the team hub until its operator revokes it.",
  },
  "W-LINK-REVOKED": {
    summary:
      "The team hub revoked this local hub's link. Linking again takes a new link code.",
  },
  "W-DEV-NO-MANIFEST": {
    summary:
      "There is no koopla.json where koopla dev runs, so it paired no app.",
  },
  "W-DEV-NO-RULES": {
    summary:
      "There is no rule file in rules/ yet, so the dev hub routes nothing until one is saved.",
  },
} as const satisfies Record<`W-${string}`, { summary: string }>;

export type ErrorCode = keyof typeof errorCodes;
export type WarningCode = keyof typeof warningCodes;

export const CODE_FORMAT = /^[EW](?:-[A-Z0-9]+)+$/u;

/** A code's docs page name: E-HUB-UNREACHABLE → hub-unreachable. */
export function codeSlug(code: ErrorCode | WarningCode): string {
  return code.slice(2).toLowerCase();
}

/** The docs page for a code: E-HUB-UNREACHABLE → …/errors/hub-unreachable. */
export function docsUrl(code: ErrorCode | WarningCode): string {
  return `https://koopla.dev/docs/errors/${codeSlug(code)}`;
}
