// Errors are classes, one per code, and each builds its own copy from facts
// (ADR-0006 §5). cli.ts is the one place that catches them.
import { formatUses, type OutputFormat } from "./annotations.js";
import { errorCodes, type ErrorCode, type ExitCode } from "./codes.js";
import {
  itemsOf,
  kooplaLine,
  shellQuote,
  t,
  type Span,
  type Text,
} from "./text.js";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type JsonObject = Readonly<Record<string, JsonValue>>;

export interface Try {
  /** "start one" */
  readonly label: Text;
  /** t.command("docker run -p 127.0.0.1:7400:7400 koopla/hub") */
  readonly command?: Span;
}

/**
 * The one thing most likely to fix it, such as a did-you-mean. A terminal
 * shows its line under the title in the default foreground; plain mode and
 * JSON give its command first among what to try.
 */
export interface Suggestion {
  /** "Did you mean koopla rules apply?" */
  readonly line: Text;
  /** Its label in JSON: "did you mean" */
  readonly label: string;
  /** The whole command to run instead. */
  readonly command: Span;
}

/** A title, such as a rule and its flow, and the facts under it. */
export interface ListGroup {
  readonly title: Text;
  readonly items: readonly Text[];
}

export interface ErrorParts {
  /** What happened, one line. */
  readonly title: Text;
  readonly suggestion?: Suggestion;
  /** The likely cause. */
  readonly why?: Text;
  /** Facts under the cause, such as each manifest problem. */
  readonly list?: readonly Text[];
  /** Titled lists of facts after list, such as each broken rule's problems. */
  readonly groups?: readonly ListGroup[];
  /** The last lines a program printed, shown as they are, dim. */
  readonly output?: readonly string[];
  /** What to try, most likely first. */
  readonly tries?: readonly Try[];
  /** Facts for --json. */
  readonly details?: JsonObject;
}

/** The text of a Text, without styles: Error.message and JSON use it. */
export function plainText(text: Text): string {
  if (typeof text === "string") return text;
  if ("role" in text)
    return text.role === "koopla" ? kooplaLine(text, "koopla") : text.text;
  return text.map(plainText).join("");
}

export abstract class CliError extends Error {
  abstract readonly code: ErrorCode;
  readonly title: Text;
  readonly suggestion: Suggestion | undefined;
  readonly why: Text | undefined;
  readonly list: readonly Text[];
  readonly groups: readonly ListGroup[];
  readonly output: readonly string[];
  readonly tries: readonly Try[];
  readonly details: JsonObject;

  constructor(parts: ErrorParts, options?: ErrorOptions) {
    super(plainText(parts.title), options);
    this.name = new.target.name;
    this.title = parts.title;
    this.suggestion = parts.suggestion;
    this.why = parts.why;
    this.list = parts.list ?? [];
    this.groups = parts.groups ?? [];
    this.output = parts.output ?? [];
    this.tries = parts.tries ?? [];
    this.details = parts.details ?? {};
  }
}

export function exitCodeOf(error: CliError): ExitCode {
  return errorCodes[error.code].exit;
}

const helpTry = (): Try => ({
  label: "see every command",
  command: t.koopla("--help"),
});

export class UnknownCommandError extends CliError {
  readonly code = "E-UNKNOWN-COMMAND";
  /** input: the words typed; suggestion: the closest command path. */
  constructor(input: string, suggestion?: string) {
    const command =
      suggestion === undefined
        ? t.koopla("--help")
        : t.koopla(...suggestion.split(" "));
    super({
      title: `Unknown command "${input}"`,
      suggestion:
        suggestion === undefined
          ? {
              line: ["Run ", command, " to see every command."],
              label: "see every command",
              command,
            }
          : {
              line: ["Did you mean ", command, "?"],
              label: "did you mean",
              command,
            },
      details: suggestion === undefined ? { input } : { input, suggestion },
    });
  }
}

export class UnknownFlagError extends CliError {
  readonly code = "E-UNKNOWN-FLAG";
  /**
   * flag: as typed, e.g. "--hbu"; command: the command's path, if any;
   * suggestion: the closest flag, with the whole command line corrected.
   */
  constructor(
    flag: string,
    command: string | undefined,
    suggestion?: { readonly flag: string; readonly argv: readonly string[] },
  ) {
    const help = t.koopla(
      ...(command === undefined ? [] : command.split(" ")),
      "--help",
    );
    super({
      title: `Unknown flag ${flag}`,
      suggestion:
        suggestion === undefined
          ? {
              line: ["Run ", help, " to see its flags."],
              label: "see its flags",
              command: help,
            }
          : {
              line: ["Did you mean ", t.subject(suggestion.flag), "?"],
              label: "did you mean",
              command: t.koopla(...suggestion.argv),
            },
      details:
        suggestion === undefined
          ? { flag }
          : { flag, suggestion: suggestion.flag },
    });
  }
}

export class BadArgumentError extends CliError {
  readonly code = "E-BAD-ARGUMENT";
  /**
   * name: the argument or flag, e.g. "--hub"; reason: why it's bad, after
   * the name; command: the command whose help to suggest; why: what a good
   * value looks like, as a sentence.
   */
  constructor(name: string, reason: Text, command?: string, why?: Text) {
    super({
      title: [t.subject(name), " ", ...itemsOf(reason)],
      ...(why === undefined ? {} : { why }),
      tries:
        command === undefined
          ? [helpTry()]
          : [
              {
                label: "see its arguments and flags",
                command: t.koopla(...command.split(" "), "--help"),
              },
            ],
      details: { argument: name },
    });
  }
}

/**
 * --format with a value the command doesn't have, or a machine format
 * beside --json (ADR-0021 §7). An E-BAD-ARGUMENT with its own copy.
 */
export class FormatError extends CliError {
  readonly code = "E-BAD-ARGUMENT";
  /**
   * command: its path, "test"; formats: the ones it declares besides text;
   * problem: the value it doesn't have, or the format given with --json.
   */
  constructor(
    command: string,
    formats: readonly Exclude<OutputFormat, "text">[],
    problem:
      | { readonly kind: "unknown"; readonly value: string }
      | {
          readonly kind: "with-json";
          readonly format: Exclude<OutputFormat, "text">;
        },
  ) {
    const path = command.split(" ");
    const use = (format: Exclude<OutputFormat, "text">): Span =>
      t.koopla(...path, "--format", format);
    super(
      problem.kind === "unknown"
        ? {
            title: `${command} has no format "${problem.value}"`,
            why: `--format takes ${["text", ...formats].join(" or ")}.`,
            tries: formats.map((format) => ({
              label: `for ${formatUses[format].what}`,
              command: use(format),
            })),
            details: { argument: "--format", value: problem.value },
          }
        : {
            title: `--format ${problem.format} and --json can't be used together`,
            why: "Each is a machine format, and a run prints one.",
            tries: [
              {
                label: formatUses[problem.format].what,
                command: use(problem.format),
              },
              { label: "or JSON", command: t.koopla(...path, "--json") },
            ],
            details: { argument: "--format", value: problem.format },
          },
    );
  }
}

export class NeedsAnswerError extends CliError {
  readonly code = "E-NEEDS-ANSWER";
  /**
   * question: what koopla would have asked; flag: the flag that answers it,
   * or undefined for a confirmation; hasDefault: whether --yes answers it;
   * value: a real answer to show with the flag, such as the defaults of a
   * choose; more: what else to try, after --yes.
   */
  constructor(
    question: Text,
    flag: string | undefined,
    hasDefault: boolean,
    value?: string,
    more: readonly Try[] = [],
  ) {
    const tries: Try[] = [];
    if (flag !== undefined) {
      tries.push({
        label: "answer it with",
        command: t.command(
          `--${flag} ${value === undefined ? "<value>" : shellQuote(value)}`,
        ),
      });
    }
    if (flag === undefined || hasDefault) {
      tries.push({
        label: flag === undefined ? "say yes with" : "take the default with",
        command: t.command("--yes"),
      });
    }
    tries.push(...more);
    super({
      title: ["Can't ask: ", ...itemsOf(question)],
      why: "There's no terminal to ask in.",
      tries,
      details: flag === undefined ? {} : { flag: `--${flag}` },
    });
  }
}

/** Why nothing answered: refused, no such host, TLS failed, or timed out. */
export type Unreachable = "refused" | "dns" | "tls" | "timeout";

/**
 * What the command knows about the address that didn't answer: a sentence
 * after the reason, such as where the address came from, the tries that fit
 * it, and facts for --json. Without it, the help artboard's copy.
 */
export interface UnreachableContext {
  /**
   * A headline in place of "Can't reach a hub at …". It says what went
   * wrong, so why then replaces the reason's words instead of following them.
   */
  readonly title?: Text;
  /** "KOOPLA_HUB points here." */
  readonly why?: string;
  readonly tries?: readonly Try[];
  readonly details?: JsonObject;
}

export class HubUnreachableError extends CliError {
  readonly code = "E-HUB-UNREACHABLE";
  constructor(
    hub: string,
    reason: Unreachable,
    context: UnreachableContext = {},
    options?: ErrorOptions,
  ) {
    const why = unreachableWhy(hub, reason);
    super(
      {
        title: context.title ?? ["Can't reach a hub at ", hub],
        why:
          context.why === undefined
            ? why
            : context.title === undefined
              ? `${why} ${context.why}`
              : context.why,
        tries: context.tries ?? [
          {
            label: "start one",
            command: t.command("docker run -p 127.0.0.1:7400:7400 koopla/hub"),
          },
          {
            label: "or use another hub",
            command: t.koopla("pair", "--hub", "https://hub.acme.internal"),
          },
        ],
        details: { hub, reason, ...context.details },
      },
      options,
    );
  }
}

function unreachableWhy(hub: string, reason: Unreachable): string {
  const url = URL.parse(hub);
  const host = url?.hostname ?? hub;
  const port =
    url === null ? "" : url.port || (url.protocol === "https:" ? "443" : "80");
  switch (reason) {
    case "refused":
      return `Nothing is listening on port ${port}.`;
    case "dns":
      return `No address found for ${host}.`;
    case "tls":
      return `The TLS handshake with ${host} failed.`;
    case "timeout":
      return `${host} didn't answer in time.`;
  }
}

export class InternalError extends CliError {
  readonly code = "E-INTERNAL";
  /** argv: the arguments koopla ran with, to run again with debugging on. */
  constructor(options: ErrorOptions, argv: readonly string[]) {
    const cause = options.cause;
    super(
      {
        title: "Something went wrong inside koopla",
        why: cause instanceof Error ? cause.message : String(cause),
        tries: [
          {
            label: "run it again with",
            command: { ...t.koopla(...argv), env: "KOOPLA_DEBUG=1" },
          },
          {
            label: "report it",
            command: t.link("https://github.com/koopla-dev/koopla/issues"),
          },
        ],
      },
      options,
    );
  }
}

export type CancelSignal = "SIGINT" | "SIGTERM";

/** A signal stopped the run. Prints nothing; exits 130 or 143. */
export class CancelledError extends Error {
  readonly signal: CancelSignal;
  constructor(signal: CancelSignal) {
    super(`cancelled by ${signal}`);
    this.name = "CancelledError";
    this.signal = signal;
  }
}
