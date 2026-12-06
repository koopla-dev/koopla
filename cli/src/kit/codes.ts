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
} as const satisfies Record<`W-${string}`, { summary: string }>;

export type ErrorCode = keyof typeof errorCodes;
export type WarningCode = keyof typeof warningCodes;

export const CODE_FORMAT = /^[EW](?:-[A-Z0-9]+)+$/u;

/** The docs page for a code: E-HUB-UNREACHABLE → …/errors/hub-unreachable. */
export function docsUrl(code: ErrorCode | WarningCode): string {
  return `https://koopla.dev/docs/errors/${code.slice(2).toLowerCase()}`;
}
