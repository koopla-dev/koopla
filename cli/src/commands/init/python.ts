// A FastAPI or Flask app: koopla_scan imports it in the app's own Python and
// prints one document, which manifest/python.ts turns into ADR-0014's
// candidates (ADR-0033 §12). This file runs the scanner and words what it
// reports; the scanner ships in the package's python/ folder.
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { t, type Text } from "../../kit/index.js";
import {
  appIdFrom,
  foundOf,
  generatePython,
  interpreterOf,
  PYTHON_MARKERS,
  pythonMajorOf,
  pythonTransportUrl,
  scanDocumentOf,
  versionFrom,
  type Interpreter,
  type PythonPackageManager,
  type PythonProject,
  type ScanDocument,
  type ScanError,
  type Scanned,
} from "../../manifest/index.js";
import { pythonAgentsBlock } from "./agents-md.js";
import { PYTHON_COPY } from "./copy.js";
import { FrameworkUnsupportedError } from "./errors.js";
import { PYTHON_SDK, pythonAddCommand } from "./install.js";
import type { Language, Scan, ScanContext, Sdk } from "./language.js";
import {
  PythonAppError,
  PythonEnvError,
  pythonCommands,
  type PythonEnvReason,
} from "./python-errors.js";

/**
 * cli/python, from src/ and from dist/ alike. Resolved when a scan runs, so
 * importing the registry (koopla/reference) does nothing.
 */
function scannerPath(): string {
  return fileURLToPath(new URL("../../../python", import.meta.url));
}

/** The exit code exec gives when the program can't start. */
const NOT_STARTED = 127;

const MANAGERS: Readonly<Record<PythonPackageManager, string>> = {
  uv: "uv",
  poetry: "Poetry",
  pdm: "PDM",
  pip: "pip",
};

/**
 * target: --target as given; env: koopla's environment, which picks the
 * interpreter ($VIRTUAL_ENV) and, without KOOPLA_*, is the scanner's.
 */
export function python(
  project: PythonProject,
  target: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): Language {
  const interpreter = interpreterOf(project.root, env);
  const commands = pythonCommands(project, interpreter);
  const names = project.frameworks.map((f) =>
    `${f.name} ${pythonMajorOf(f.version)}`.trim(),
  );
  return {
    root: project.root,
    detected: {
      subject: names.length === 0 ? "a Python app" : names.join(" and "),
      details: ["Python", MANAGERS[project.packageManager]],
    },
    frameworks: project.frameworks.map((f) => ({ ...f })),
    packageManager: project.packageManager,
    appId: appIdFrom(project.name),
    nameFile: "pyproject.toml",
    version: versionFrom(project.version),
    copy: PYTHON_COPY,
    installAll: commands.packages,
    unsupported: () =>
      project.frameworks.length > 0
        ? undefined
        : new FrameworkUnsupportedError(lookedIn(project)),
    scan: (ctx) => scan(ctx, project, interpreter, target, env),
    rerunSteps: () => [],
    agentsBlock: () =>
      pythonAgentsBlock(
        project.frameworks.map((f) => f.id),
        target,
      ),
  };
}

/** The files that declare the dependencies, for E-FRAMEWORK-UNSUPPORTED. */
function lookedIn(project: PythonProject): string[] {
  if (project.declaredIn.length > 0) return [...project.declaredIn];
  return PYTHON_MARKERS.filter((marker) =>
    existsSync(join(project.root, marker)),
  ).slice(0, 1);
}

async function scan(
  ctx: ScanContext,
  project: PythonProject,
  interpreter: Interpreter,
  target: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): Promise<Scan> {
  const run = async (args: readonly string[]): Promise<ScanDocument> => {
    const ran = await ctx.exec(
      interpreter.command,
      [
        "-m",
        "koopla_scan",
        "--root",
        project.root,
        ...project.frameworks.flatMap((f) => ["--framework", f.id]),
        ...args,
      ],
      { cwd: project.root, signal: ctx.signal, env: scannerEnv(env) },
    );
    const document = scanDocumentOf(ran.output);
    if (document !== undefined) return document;
    if (ran.exitCode === NOT_STARTED)
      throw envError("no_python", project, interpreter, {});
    // The scanner always prints a document, so this is a bug in it.
    throw new Error(
      `koopla_scan exited with ${String(ran.exitCode)} and printed no result: ${ran.output.trim().split("\n").slice(-3).join(" / ")}`,
    );
  };
  const document = await ctx.ui.step("Importing the app", async (step) => {
    if (target === undefined) {
      const found = await run(["--discover"]);
      if (found.result !== "discovered") return found;
      step.progress(`Importing ${found.target.target}`);
      return run([]);
    }
    step.progress(`Importing ${target}`);
    return run(["--target", target]);
  });
  if (document.result === "error")
    throw scanError(document.error, document.python, project, interpreter);
  if (document.result === "discovered")
    throw new Error("koopla_scan answered a scan with a discovery");
  ctx.ui.line(
    "done",
    ["Imported ", t.subject(document.target)],
    [
      `Python ${minorOf(document.python)}`,
      interpreter.environment ?? "python3 on PATH",
    ],
    { spaced: true },
  );
  return scanned(document, project, interpreter);
}

function scanned(
  document: Scanned,
  project: PythonProject,
  interpreter: Interpreter,
): Scan {
  const found = foundOf(document);
  return {
    found,
    files: document.files,
    transportUrl: pythonTransportUrl(project),
    notInstalled: false,
    sdk: sdkOf(project, interpreter, document.koopla),
    resultFields: {
      python: {
        version: document.python,
        environment: interpreter.environment ?? null,
        target: document.target,
      },
    },
    generate: (actions, events) =>
      generatePython(
        document,
        found.actions.filter((a) => actions.has(a.name)),
        found.events.filter((e) => events.has(e.name)),
      ),
  };
}

/**
 * uv, Poetry and PDM add koopla as JavaScript's package managers add
 * @koopla/sdk. pip can't record a dependency: what prints depends on whether
 * a file lists koopla and whether it imports (spec cli-init §12.4's table).
 */
function sdkOf(
  project: PythonProject,
  interpreter: Interpreter,
  imports: boolean,
): Sdk {
  const listed = project.dependencies.has(PYTHON_SDK);
  const add = pythonAddCommand(project.packageManager);
  if (add !== undefined) return { name: PYTHON_SDK, present: listed, add };
  const note: Text = [
    "pip doesn't record dependencies, so add koopla to ",
    t.path(project.listedIn),
    project.listedIn === "pyproject.toml" ? "'s dependencies too." : " too.",
  ];
  const command = t.command(`${interpreter.pip} install ${PYTHON_SDK}`);
  return {
    name: PYTHON_SDK,
    present: listed && imports,
    add: undefined,
    ...(imports
      ? {}
      : {
          byHand: {
            label: listed ? "Install the SDK" : "Add the SDK",
            command,
          },
        }),
    ...(listed ? {} : { note }),
  };
}

/** The shell's environment without KOOPLA_*, with the scanner importable. */
function scannerEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const kept = Object.fromEntries(
    Object.entries(env).filter(([name]) => !name.startsWith("KOOPLA_")),
  );
  const path = env["PYTHONPATH"];
  const scanner = scannerPath();
  return {
    ...kept,
    PYTHONPATH:
      path === undefined || path === ""
        ? scanner
        : `${scanner}${delimiter}${path}`,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONIOENCODING: "utf-8",
  };
}

const ENV_REASONS: ReadonlySet<string> = new Set<PythonEnvReason>([
  "old_python",
  "packages_missing",
  "koopla_missing",
]);

function scanError(
  error: ScanError,
  python: string,
  project: PythonProject,
  interpreter: Interpreter,
): PythonEnvError | PythonAppError {
  if (ENV_REASONS.has(error.reason))
    return envError(error.reason as PythonEnvReason, project, interpreter, {
      python: error.python ?? python,
      module: error.module,
      file: error.file,
    });
  return new PythonAppError(error, {
    frameworks: project.frameworks.map((f) => f.name),
    packages: pythonCommands(project, interpreter).packages,
  });
}

function envError(
  reason: PythonEnvReason,
  project: PythonProject,
  interpreter: Interpreter,
  facts: {
    readonly python?: string | undefined;
    readonly module?: string | undefined;
    readonly file?: string | null | undefined;
  },
): PythonEnvError {
  return new PythonEnvError(reason, { project, interpreter, ...facts });
}

/** "3.13.1" → "3.13" */
function minorOf(version: string): string {
  return /^\d+\.\d+/u.exec(version)?.[0] ?? version;
}
