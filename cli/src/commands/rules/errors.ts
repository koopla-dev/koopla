// The rules commands' errors (ADR-0017 §9), one class per code, with the
// copy of spec cli-rules §5 to §9. Each builds its copy from facts. The
// operator token's errors are in src/operator.ts, shared with audit verify.
import {
  CliError,
  count,
  t,
  type JsonObject,
  type ListGroup,
  type Text,
  type Try,
} from "../../kit/index.js";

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

/**
 * rules pull's folder argument: missing, a file, or outside the repository
 * (spec cli-rules-pull §7).
 */
export class PullFolderError extends CliError {
  readonly code = "E-BAD-ARGUMENT";
  /**
   * shown: the argument as typed, or with its slash; retry: the folder to
   * pull into instead, when there is one.
   */
  constructor(
    shown: string,
    kind: "missing" | "file" | "outside",
    retry: string | undefined,
  ) {
    const copy = {
      missing: {
        title: [t.subject(shown), " isn't a folder"],
        why: "Nothing is there. rules pull writes into the folder you apply.",
        label: "pull into your rules folder",
      },
      file: {
        title: [t.subject(shown), " is a file, and rules pull takes a folder"],
        why: "Drafts go into the folder you apply, each to its own file.",
        label: "pull into its folder",
      },
      outside: {
        title: [t.subject(shown), " is outside this repository"],
        why: "rules pull writes only inside the repository it runs in.",
        label: "run it in that repository's folder",
      },
    }[kind];
    super({
      title: copy.title,
      why: copy.why,
      tries:
        kind === "outside"
          ? [{ label: copy.label }]
          : retry === undefined
            ? []
            : [
                {
                  label: copy.label,
                  command: t.koopla("rules", "pull", retry),
                },
              ],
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
