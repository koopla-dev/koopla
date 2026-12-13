// init's errors (ADR-0014 §8), one class per code, with the copy of spec
// cli-init §8. Each builds its copy from facts.
import { CliError, shellQuote, t } from "../../kit/index.js";
import {
  ManifestInvalidError,
  ManifestYamlError,
  PYTHON_MARKERS,
  type Unreadable,
} from "../../manifest/index.js";

export class NoPackageJsonError extends CliError {
  readonly code = "E-NO-PACKAGE-JSON";
  /**
   * above: the nearest folder above with a package.json or a Python
   * project's files, relative. The code stays, since codes are public; its
   * copy names the Python markers too (ADR-0033 §12).
   */
  constructor(above: string | undefined) {
    const why = `init runs next to package.json, or in a Python app next to ${PYTHON_MARKERS.slice(0, -1).join(", ")} or ${PYTHON_MARKERS.at(-1) ?? ""}.`;
    super({
      title: "No app in this folder",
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
  /**
   * looked: the files that declare the dependencies, package.json or a
   * Python app's; pagesRouter: Next.js is a dependency, but there is no app/
   * folder.
   */
  constructor(looked: readonly string[], pagesRouter = false) {
    const files = looked.join(" and ");
    // "package.json has", "pyproject.toml lists", "… and … list" (spec §8)
    const verb =
      looked.length > 1 ? "list" : files === "package.json" ? "has" : "lists";
    super({
      title: "init can't find routes in this app yet",
      why: pagesRouter
        ? "This Next.js app has no app/ folder. init reads the app router; the pages router comes later."
        : `It reads Next.js (app router), Express, FastAPI and Flask apps. ${files} ${verb} none of them.`,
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
      details: {
        supported: ["next-app-router", "express", "fastapi", "flask"],
      },
    });
  }
}

/** init's copy for a koopla.json it can't read (spec cli-init §8). */
export function unreadableManifest(
  unreadable: Unreadable,
): ManifestInvalidError {
  const again = {
    label: "fix it and run init again",
    command: t.koopla("init"),
  };
  return new ManifestInvalidError(unreadable, {
    why: "init only merges into a koopla.json it can read. Nothing was changed.",
    tries: [again],
    notJson: [
      again,
      {
        label: "or start over",
        command: {
          ...t.koopla("init"),
          before: "mv koopla.json koopla.old.json",
        },
      },
    ],
  });
}

/** init's copy for an app with koopla.yaml (spec cli-init §8). */
export function yamlManifest(file: string): ManifestYamlError {
  return new ManifestYamlError(file, {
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
  });
}

export class InstallFailedError extends CliError {
  readonly code = "E-INSTALL-FAILED";
  /**
   * sdk: "@koopla/sdk" or "koopla"; line: the command run, "pnpm add
   * @koopla/sdk"; written: the files init wrote before it; output: the
   * program's last lines.
   */
  constructor(
    sdk: string,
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
      title: `Couldn't add ${sdk}`,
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
