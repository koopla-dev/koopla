// E-PYTHON-ENV and E-PYTHON-APP (ADR-0033 §12), with the copy of spec
// cli-init §12.6. Each builds its copy from facts: what the scan reported,
// the project's package manager, and where init found the app's Python.
import { CliError, t, type Try } from "../../kit/index.js";
import type {
  Interpreter,
  PythonProject,
  ScanError,
  ScanFound,
} from "../../manifest/index.js";

/** At most this many lines of an exception print (spec §12.6). */
const EXCEPTION_LINES = 5;
const MINIMUM = "3.11";

const again = (label = "then run init again"): Try => ({
  label,
  command: t.koopla("init"),
});

/** "in .venv", or "for python3 on PATH": where init looked (spec §12.6). */
function where(interpreter: Interpreter): string {
  return interpreter.environment === undefined
    ? "for python3 on PATH"
    : `in ${interpreter.environment}`;
}

/** The package manager's commands, by case (spec §12.6's table). */
export function pythonCommands(
  project: PythonProject,
  interpreter: Interpreter,
): {
  readonly makeOne: string;
  readonly packages: string;
  readonly kooplaListed: string;
  readonly kooplaUnlisted: string;
} {
  const version = project.pythonVersion;
  const requirements =
    project.requirements === undefined ? "-e ." : `-r ${project.requirements}`;
  switch (project.packageManager) {
    case "uv":
      return {
        makeOne: `uv sync --python ${version}`,
        packages: "uv sync",
        kooplaListed: "uv sync",
        kooplaUnlisted: "uv add koopla",
      };
    case "poetry":
      return {
        makeOne: `poetry env use ${version} && poetry install`,
        packages: "poetry install",
        kooplaListed: "poetry install",
        kooplaUnlisted: "poetry add koopla",
      };
    case "pdm":
      return {
        makeOne: `pdm use ${version} && pdm install`,
        packages: "pdm install",
        kooplaListed: "pdm install",
        kooplaUnlisted: "pdm add koopla",
      };
    case "pip":
      return {
        makeOne: `python${version} -m venv .venv && .venv/bin/pip install ${requirements}`,
        packages:
          interpreter.environment === undefined
            ? `python3 -m venv .venv && .venv/bin/pip install ${requirements}`
            : `${interpreter.pip} install ${requirements}`,
        kooplaListed: `${interpreter.pip} install koopla`,
        kooplaUnlisted: `${interpreter.pip} install koopla`,
      };
  }
}

export type PythonEnvReason =
  "no_python" | "old_python" | "packages_missing" | "koopla_missing";

/** The app's Python can't run the scan (spec cli-init §12.6). */
export class PythonEnvError extends CliError {
  readonly code = "E-PYTHON-ENV";
  /**
   * reason: what's missing; python: the version found, if any; module: the
   * package that doesn't import; file: the app's file that imports koopla.
   */
  constructor(
    reason: PythonEnvReason,
    facts: {
      readonly project: PythonProject;
      readonly interpreter: Interpreter;
      readonly python?: string | undefined;
      readonly module?: string | undefined;
      readonly file?: string | null | undefined;
    },
  ) {
    const { project, interpreter } = facts;
    const commands = pythonCommands(project, interpreter);
    const inEnv = interpreter.environment !== undefined;
    const minor = /^\d+\.\d+/u.exec(facts.python ?? "")?.[0] ?? "";
    const install = (label: string, command: string): Try => ({
      label,
      command: t.command(command),
    });
    const parts = ((): {
      title: string;
      why: string;
      tries: Try[];
    } => {
      switch (reason) {
        case "no_python":
          return {
            title: `No Python ${MINIMUM} or later for this app`,
            why: "init imports the app in its own Python, and found none: no active virtual environment, no .venv or venv, and no python3 on PATH.",
            tries: [
              ...(project.packageManager === "uv"
                ? []
                : [
                    {
                      label: `install Python ${MINIMUM} or later`,
                      command: t.link("https://python.org/downloads"),
                    },
                  ]),
              install("make one", commands.makeOne),
            ],
          };
        case "old_python":
          return {
            title: `This app's Python is ${minor}, and init needs ${MINIMUM} or later`,
            why: `init imports the app in its own Python, the one ${where(interpreter)}.`,
            tries: [install("make one", commands.makeOne)],
          };
        case "packages_missing":
          return {
            title: inEnv
              ? `This app's packages aren't installed ${where(interpreter)}`
              : "This app's packages aren't installed",
            why: `${facts.module ?? "Its framework"} doesn't import in its Python ${minor}${inEnv ? "" : ", and init found no virtual environment"}, so init can't load the app.`,
            tries: [install("install them", commands.packages)],
          };
        case "koopla_missing": {
          const listed = project.dependencies.has("koopla");
          return {
            title: `koopla isn't installed ${where(interpreter)}`,
            why: `${facts.file ?? "The app"} imports it, so init can't load the app without it.`,
            tries: [
              listed
                ? install("install it", commands.kooplaListed)
                : install("add it", commands.kooplaUnlisted),
            ],
          };
        }
      }
    })();
    super({
      title: parts.title,
      why: parts.why,
      tries: [...parts.tries, again()],
      details: {
        reason,
        python: facts.python ?? null,
        environment: interpreter.environment ?? null,
        ...(facts.module === undefined ? {} : { module: facts.module }),
      },
    });
  }
}

/** The app object can't be loaded (spec cli-init §12.6). */
export class PythonAppError extends CliError {
  readonly code = "E-PYTHON-APP";
  /**
   * error: what the scan reported; frameworks: the project's, by name, for
   * the copy when init found no object; installAll: the "packages" command,
   * for an import that misses another module.
   */
  constructor(
    error: ScanError,
    facts: {
      readonly frameworks: readonly string[];
      readonly packages: string;
    },
  ) {
    super(appErrorParts(error, facts));
  }
}

function appErrorParts(
  error: ScanError,
  facts: { readonly frameworks: readonly string[]; readonly packages: string },
): ConstructorParameters<typeof CliError>[0] {
  const target = error.target ?? null;
  switch (error.reason) {
    case "ambiguous":
      return ambiguous(error.candidates ?? []);
    case "import_failed":
      return importFailed(error, facts.packages);
    case "several_sdk_apps": {
      const apps = error.apps ?? [];
      return {
        title: `This app makes ${String(apps.length)} Koopla objects, and init reads one`,
        why: "An app has one Koopla, which declares all of its actions and events.",
        list: apps.map((app) => `${app.file}:${String(app.line)}`),
        tries: [again("keep one, then run init again")],
        details: { reason: error.reason, target, apps: [...apps] },
      };
    }
    default:
      return target === null
        ? notFound(error.files ?? 0, facts.frameworks)
        : targetNotFound(error, target);
  }
}

function notFound(
  files: number,
  frameworks: readonly string[],
): ConstructorParameters<typeof CliError>[0] {
  const flask = frameworks.length > 0 && frameworks.every((f) => f === "Flask");
  const none =
    files === 1
      ? "The one .py file doesn't have one."
      : `None of the ${String(files)} .py files has one.`;
  return {
    title: `init can't find the app's ${flask ? "Flask" : "FastAPI"} object`,
    why: flask
      ? `It looks for a module-level Flask(…) or a create_app or make_app factory. ${none}`
      : `It looks for a module-level FastAPI(…). ${none}`,
    tries: [
      flask
        ? {
            label: "name it as flask --app takes it",
            command: t.koopla("init", "--target", "app:create_app"),
          }
        : {
            label: "name it as uvicorn takes it",
            command: t.koopla("init", "--target", "main:app"),
          },
    ],
    details: { reason: "not_found", target: null, files },
  };
}

function targetNotFound(
  error: ScanError,
  target: string,
): ConstructorParameters<typeof CliError>[0] {
  const [module = "", attr = ""] = target.split(":");
  const words = ((): { title: string; why: string } => {
    switch (error.missing) {
      case "module":
        return {
          title: `No module ${module} in this app`,
          why: "Python can't find it from the app root.",
        };
      case "attribute":
        return {
          title: `${module} has no attribute ${attr}`,
          why: "It imported, and has nothing by that name.",
        };
      default:
        return {
          title: `${target} isn't a FastAPI or Flask app`,
          why: `It's a ${error.found ?? "different object"}.`,
        };
    }
  })();
  const discovered = error.discovered ?? undefined;
  return {
    ...words,
    tries: [
      discovered === undefined
        ? { label: "let init look for it", command: t.koopla("init") }
        : {
            label: "use the one init found",
            command: t.koopla("init", "--target", discovered),
          },
    ],
    details: {
      reason: "not_found",
      target,
      files: error.files ?? 0,
      ...(error.missing === undefined ? {} : { missing: error.missing }),
    },
  };
}

function ambiguous(
  candidates: readonly ScanFound[],
): ConstructorParameters<typeof CliError>[0] {
  const kinds = new Set(candidates.map((c) => c.framework));
  const what =
    kinds.size > 1 ? "app" : kinds.has("flask") ? "Flask" : "FastAPI";
  const width = Math.max(0, ...candidates.map((c) => c.target.length)) + 3;
  const [first] = candidates;
  return {
    title: `This app has ${String(candidates.length)} ${what} objects, and init imports one`,
    why: "Choose the one your server runs.",
    list: candidates.map((c) => [
      c.target.padEnd(width),
      t.detail(`${c.file}:${String(c.line)}`),
    ]),
    tries:
      first === undefined
        ? []
        : [
            {
              label: "choose one",
              command: t.koopla("init", "--target", first.target),
            },
          ],
    details: {
      reason: "ambiguous",
      target: null,
      candidates: candidates.map((c) => ({
        target: c.target,
        file: c.file,
        line: c.line,
      })),
    },
  };
}

function importFailed(
  error: ScanError,
  packages: string,
): ConstructorParameters<typeof CliError>[0] {
  const exception = error.exception ?? {
    type: "Exception",
    message: "",
    file: null,
    line: null,
  };
  const first = `${exception.type}: ${exception.message}`.split("\n");
  const at =
    exception.file === null
      ? []
      : [
          `  at ${exception.file}${exception.line === null ? "" : `:${String(exception.line)}`}`,
        ];
  const output = [...first.slice(0, EXCEPTION_LINES - at.length), ...at];
  return {
    title: `Importing ${error.target ?? "the app"} raised ${exception.type}`,
    why: "init imports the app to read its routes and types, as uvicorn does. It loads no .env file.",
    output,
    tries: [
      ...(exception.module === undefined
        ? []
        : [
            {
              label: "install the app's packages",
              command: t.command(packages),
            },
          ]),
      again("fix it, then run init again"),
    ],
    details: {
      reason: "import_failed",
      target: error.target ?? null,
      exception: {
        type: exception.type,
        message: exception.message,
        file: exception.file,
        line: exception.line,
      },
    },
  };
}
