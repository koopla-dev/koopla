// init's errors (ADR-0014 §8), one class per code, with the copy of spec
// cli-init §8. Each builds its copy from facts.
import type { Problem } from "@koopla/spec/validate";
import {
  CliError,
  shellQuote,
  t,
  type ErrorParts,
  type Text,
} from "../../kit/index.js";

export class NoPackageJsonError extends CliError {
  readonly code = "E-NO-PACKAGE-JSON";
  /** above: the nearest folder above with a package.json, relative. */
  constructor(above: string | undefined) {
    const why = "init runs in an app's root folder, next to its package.json.";
    super({
      title: "No package.json in this folder",
      why:
        above === undefined
          ? `${why} None of the folders above has one either.`
          : why,
      tries:
        above === undefined
          ? []
          : [
              {
                label: "run it in the app's root",
                command: {
                  ...t.koopla("init"),
                  before: `cd ${shellQuote(above)}`,
                },
              },
            ],
      details: above === undefined ? {} : { package_json_in: above },
    });
  }
}

export class FrameworkUnsupportedError extends CliError {
  readonly code = "E-FRAMEWORK-UNSUPPORTED";
  /** pagesRouter: Next.js is a dependency, but there is no app/ folder. */
  constructor(pagesRouter: boolean) {
    super({
      title: "init can't find routes in this app yet",
      why: pagesRouter
        ? "This Next.js app has no app/ folder. init reads the app router; the pages router comes later."
        : "It reads Next.js (app router) and Express apps. package.json has neither.",
      tries: [
        {
          label: "write koopla.json by hand",
          command: t.link("https://koopla.dev/docs/manifest"),
        },
        {
          label: "ask for your framework",
          command: t.link("https://github.com/koopla-dev/koopla/issues"),
        },
      ],
      details: { supported: ["next-app-router", "express"] },
    });
  }
}

export type Unreadable =
  | { readonly kind: "invalid"; readonly problems: readonly Problem[] }
  | {
      readonly kind: "not-json";
      readonly line: number;
      readonly column: number;
      readonly message: string;
    };

export class ManifestInvalidError extends CliError {
  readonly code = "E-MANIFEST-INVALID";
  constructor(unreadable: Unreadable) {
    super(invalidParts(unreadable));
  }
}

function invalidParts(unreadable: Unreadable): ErrorParts {
  const why =
    "init only merges into a koopla.json it can read. Nothing was changed.";
  const again = {
    label: "fix it and run init again",
    command: t.koopla("init"),
  };
  if (unreadable.kind === "not-json") {
    const { line, column, message } = unreadable;
    return {
      title: "koopla.json isn't valid JSON",
      why,
      list: [`line ${String(line)}, column ${String(column)}  ${message}`],
      tries: [
        again,
        {
          label: "or start over",
          command: {
            ...t.koopla("init"),
            before: "mv koopla.json koopla.old.json",
          },
        },
      ],
      details: { line, column, parse_error: message },
    };
  }
  const width = Math.max(...unreadable.problems.map((p) => p.at.length));
  return {
    title: "koopla.json isn't a valid manifest",
    why,
    list: unreadable.problems.map(
      (problem): Text => `${problem.at.padEnd(width)}  ${problem.message}`,
    ),
    tries: [again],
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
  constructor(file: string) {
    super({
      title: `This app has ${file}, and init writes koopla.json`,
      why: "The SDK reads koopla.json only, so init won't write a second manifest.",
      tries: [
        {
          label: "convert it to koopla.json, then run",
          command: t.koopla("init"),
        },
        {
          label: "or start over",
          command: {
            ...t.koopla("init"),
            before: `mv ${file} koopla.old${file.slice(file.lastIndexOf("."))}`,
          },
        },
      ],
      details: { file },
    });
  }
}

export class InstallFailedError extends CliError {
  readonly code = "E-INSTALL-FAILED";
  /**
   * line: the command run, "pnpm add @koopla/sdk"; written: the files init
   * wrote before it; output: the program's last lines.
   */
  constructor(
    line: string,
    exitCode: number,
    written: readonly string[],
    output: readonly string[],
    allOutput: string,
  ) {
    const files =
      written.length === 0
        ? ""
        : ` ${written.join(" and ")} ${written.length === 1 ? "is" : "are"} written.`;
    super({
      title: "Couldn't add @koopla/sdk",
      why: `${line} exited with ${String(exitCode)}.${files}`,
      output,
      tries: [
        { label: "add it yourself", command: t.command(line) },
        {
          label: "or skip this step",
          command: t.koopla("init", "--no-install"),
        },
      ],
      details: { command: line, exit_code: exitCode, output: allOutput },
    });
  }
}
