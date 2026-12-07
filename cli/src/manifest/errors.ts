// The errors of reading koopla.json, shared by every command that reads it
// (ADR-0016 §1). Each command says what it was doing and what to try, so
// the copy stays its own: init's is in spec cli-init §8, pair's in spec
// cli-pair §6.
import type { CheckProblem } from "@koopla/spec/types";
import {
  CliError,
  type ErrorParts,
  type Text,
  type Try,
} from "../kit/index.js";

export type Unreadable =
  /** The checker's problems, or the hub's: the same shape. */
  | { readonly kind: "invalid"; readonly problems: readonly CheckProblem[] }
  | {
      readonly kind: "not-json";
      readonly line: number;
      readonly column: number;
      readonly message: string;
    };

/** What the command says about a koopla.json it can't use. */
export interface Recovery {
  /** The headline, when it isn't the problem's own. */
  readonly title?: Text;
  /** "init only merges into a koopla.json it can read. Nothing was changed." */
  readonly why: string;
  readonly tries: readonly Try[];
}

export class ManifestInvalidError extends CliError {
  readonly code = "E-MANIFEST-INVALID";
  /**
   * recovery: the command's copy, with notJson's tries for a file that
   * isn't JSON, when they differ.
   */
  constructor(
    unreadable: Unreadable,
    recovery: Recovery & { readonly notJson?: readonly Try[] },
  ) {
    super(invalidParts(unreadable, recovery));
  }
}

function invalidParts(
  unreadable: Unreadable,
  recovery: Recovery & { readonly notJson?: readonly Try[] },
): ErrorParts {
  if (unreadable.kind === "not-json") {
    const { line, column, message } = unreadable;
    return {
      title: recovery.title ?? "koopla.json isn't valid JSON",
      why: recovery.why,
      list: [`line ${String(line)}, column ${String(column)}  ${message}`],
      tries: recovery.notJson ?? recovery.tries,
      details: { line, column, parse_error: message },
    };
  }
  // A problem at the document's root shows "/", never a blank column
  // (OUTPUT.md §8), as rules apply shows it. JSON keeps the pointer as is.
  const shown = unreadable.problems.map((p) => (p.at === "" ? "/" : p.at));
  const width = Math.max(...shown.map((at) => at.length));
  return {
    title: recovery.title ?? "koopla.json isn't a valid manifest",
    why: recovery.why,
    list: unreadable.problems.map(
      (problem, i): Text =>
        `${(shown[i] ?? problem.at).padEnd(width)}  ${problem.message}`,
    ),
    tries: recovery.tries,
    // The checker's problems, unchanged (ADR-0006 §5).
    details: {
      problems: unreadable.problems.map((problem) => ({
        code: problem.code,
        at: problem.at,
        message: problem.message,
      })),
    },
  };
}

export class ManifestYamlError extends CliError {
  readonly code = "E-MANIFEST-YAML";
  /** file: koopla.yaml or koopla.yml; recovery: the command's copy. */
  constructor(file: string, recovery: Recovery & { readonly title: Text }) {
    super({
      title: recovery.title,
      why: recovery.why,
      tries: recovery.tries,
      details: { file },
    });
  }
}
