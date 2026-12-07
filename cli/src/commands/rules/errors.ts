// The rules commands' errors (ADR-0017 §9), one class per code, with the
// copy of spec cli-rules §5 to §9. Each builds its copy from facts.
import {
  CliError,
  count,
  t,
  type JsonObject,
  type ListGroup,
  type Text,
  type Try,
} from "../../kit/index.js";

/** Where the operator token came from. */
export type TokenSource = "env" | "env_file";

const WHERE: Readonly<Record<TokenSource, string>> = {
  env: "the environment",
  env_file: ".env.local",
};

const RESET = {
  label: "lost it? reset it",
  command: t.command("koopla-hub --reset-operator-token"),
};

export class OperatorTokenMissingError extends CliError {
  readonly code = "E-OPERATOR-TOKEN-MISSING";
  constructor() {
    super({
      title: "No operator token",
      why: "Only the operator can change a hub's rules. Set KOOPLA_OPERATOR_TOKEN in the environment or in .env.local.",
      tries: [
        { label: "find it where the hub first started: it prints it once" },
        RESET,
        { label: "in CI, store it as a secret named KOOPLA_OPERATOR_TOKEN" },
      ],
    });
  }
}

export class OperatorTokenInvalidError extends CliError {
  readonly code = "E-OPERATOR-TOKEN-INVALID";
  /**
   * A token that isn't an operator token, by what it looks like, or one the
   * hub refused. Neither prints more of the token than a known prefix.
   */
  constructor(
    why:
      | { readonly kind: "app-token" | "other"; readonly source: TokenSource }
      | {
          readonly kind: "refused";
          readonly source: TokenSource;
          readonly hub: string;
        },
  ) {
    const where = WHERE[why.source];
    super(
      why.kind === "refused"
        ? {
            title: [
              "The hub at ",
              why.hub,
              " doesn't accept this operator token",
            ],
            why: `It may have been reset. KOOPLA_OPERATOR_TOKEN comes from ${where}.`,
            tries: [
              { label: "set it to the hub's current operator token" },
              RESET,
            ],
            details: { hub: why.hub, source: why.source },
          }
        : {
            title: "KOOPLA_OPERATOR_TOKEN isn't an operator token",
            why:
              why.kind === "app-token"
                ? `The one in ${where} looks like an app's token (kpl_live_). Operator tokens start with kpl_op_.`
                : `The one in ${where} doesn't look like a Koopla token. Operator tokens start with kpl_op_.`,
            tries: [
              {
                label:
                  "set it to the token the hub printed when it first started",
              },
            ],
            details: { source: why.source, looks_like: why.kind },
          },
    );
  }
}

/** The folder argument: missing, or a file (spec cli-rules §9). */
export class RulesFolderError extends CliError {
  readonly code = "E-BAD-ARGUMENT";
  /**
   * shown: the argument as typed; retry: the folder to suggest instead,
   * when there is one.
   */
  constructor(
    shown: string,
    kind: "missing" | "file",
    retry: string | undefined,
  ) {
    const tries: Try[] =
      retry === undefined
        ? []
        : [
            {
              label:
                kind === "file"
                  ? "apply its folder"
                  : "apply your rules folder",
              command: t.koopla("rules", "apply", retry),
            },
          ];
    super({
      title:
        kind === "file"
          ? [t.subject(shown), " is a file, and rules apply takes a folder"]
          : [t.subject(shown), " isn't a folder"],
      why:
        kind === "file"
          ? "The folder is the whole set: a rule that isn't in it is removed from the hub."
          : "Nothing is there. rules apply reads every rule file in a folder.",
      tries,
      details: { argument: "folder", folder: shown, kind },
    });
  }
}

/** A file the parser can't read, as an error's item. */
export interface SyntaxItem {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** The parser's words, cleaned: "a mapping value isn't allowed here". */
  readonly message: string;
  readonly format: "yaml" | "json";
}

export class RuleSyntaxError extends CliError {
  readonly code = "E-RULE-SYNTAX";
  /** files: every file that can't be read; again: the command to run again. */
  constructor(files: readonly SyntaxItem[], again: readonly string[]) {
    const [only] = files;
    const format = only?.format === "json" ? "JSON" : "YAML";
    super({
      title:
        files.length === 1 && only !== undefined
          ? [t.subject(only.file), ` isn't valid ${format}`]
          : `${count(files.length, "rule file")} can't be read`,
      why: "Nothing was sent to the hub.",
      list: files.map((f): Text => [
        t.subject(`${f.file}:${String(f.line)}:${String(f.column)}`),
        "  ",
        f.message,
      ]),
      tries: [
        {
          label: files.length === 1 ? "fix it, then" : "fix them, then",
          command: t.koopla(...again),
        },
      ],
      details: {
        problems: files.map((f) => ({
          file: f.file,
          line: f.line,
          column: f.column,
          message: f.message,
        })),
      },
    });
  }
}

/** A file holds more than one rule (spec cli-rules §7). */
export class RuleDocumentsError extends CliError {
  readonly code = "E-RULE-SYNTAX";
  constructor(
    file: {
      readonly file: string;
      readonly count: number;
      readonly line: number;
      readonly column: number;
    },
    again: readonly string[],
  ) {
    super({
      title: [t.subject(file.file), ` holds ${String(file.count)} rules`],
      why: "A rule file holds one rule.",
      list: [
        [
          t.subject(`${file.file}:${String(file.line)}:${String(file.column)}`),
          "  ",
          "a second document starts here",
        ],
      ],
      tries: [
        {
          label: "split it, one rule per file, then",
          command: t.koopla(...again),
        },
      ],
      details: {
        problems: [
          {
            file: file.file,
            line: file.line,
            column: file.column,
            documents: file.count,
          },
        ],
      },
    });
  }
}

/** E-RULES-INVALID's copy, built by session.ts from where the problems are. */
export interface InvalidParts {
  readonly title: Text;
  readonly why: string;
  readonly groups: readonly ListGroup[];
  readonly list?: readonly Text[];
  readonly tries: readonly Try[];
  readonly problems: readonly JsonObject[];
}

export class RulesInvalidError extends CliError {
  readonly code = "E-RULES-INVALID";
  constructor(parts: InvalidParts) {
    super({
      title: parts.title,
      why: parts.why,
      groups: parts.groups,
      ...(parts.list === undefined ? {} : { list: parts.list }),
      tries: parts.tries,
      details: { problems: parts.problems },
    });
  }
}

export class RulesChangedError extends CliError {
  readonly code = "E-RULES-CHANGED";
  /**
   * revision: the one now active, if the hub said; rollback: which command
   * lost the race, since a rollback's target moves with it.
   */
  constructor(
    hub: string,
    revision: number | undefined,
    again: readonly string[],
    rollback: boolean,
  ) {
    const now =
      revision === undefined
        ? "It now runs a newer set."
        : `It now runs revision ${String(revision)}.`;
    super({
      title: [
        "Someone applied other rules to ",
        t.subject(hub),
        " after this plan",
      ],
      why: `${now} Nothing was applied, so this run can't undo it.`,
      tries: [
        rollback
          ? {
              label: "check what runs now, then if you still want to",
              command: t.koopla(...again),
            }
          : { label: "see the new plan", command: t.koopla(...again) },
      ],
      details: revision === undefined ? {} : { revision },
    });
  }
}

export class ContractsChangedError extends CliError {
  readonly code = "E-CONTRACTS-CHANGED";
  constructor(hub: string, attempts: number, again: readonly string[]) {
    super({
      title: [
        "Apps kept publishing while ",
        t.subject(hub),
        " checked the rules",
      ],
      why: `It checked ${String(attempts)} times and an app changed its contract each time. Nothing was applied.`,
      tries: [
        { label: "run it again in a moment", command: t.koopla(...again) },
      ],
      details: { attempts },
    });
  }
}

export class NothingToRollBackError extends CliError {
  readonly code = "E-NOTHING-TO-ROLL-BACK";
  constructor(hub: string, folder: string) {
    super({
      title: ["No rules have been applied to ", t.subject(hub), " yet"],
      why: "There's no earlier set to go back to.",
      tries: [
        {
          label: "apply your rules",
          command: t.koopla("rules", "apply", folder),
        },
      ],
    });
  }
}
