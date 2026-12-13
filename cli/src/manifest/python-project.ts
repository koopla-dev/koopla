// pyproject.toml, requirements*.txt and the lockfiles → PythonProject
// (ADR-0033 §12). Read without running anything, so the Detected line
// prints before the app's Python does.
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse as parseToml } from "smol-toml";

export type PythonPackageManager = "uv" | "poetry" | "pdm" | "pip";

export interface PythonFramework {
  readonly id: "fastapi" | "flask";
  /** "FastAPI" */
  readonly name: string;
  /** "0.115.6": the locked version, else an exact == pin, else "". */
  readonly version: string;
}

export interface PythonProject {
  /** The app's root: the folder with its Python markers. */
  readonly root: string;
  /** [project].name, or [tool.poetry].name. */
  readonly name: string | undefined;
  readonly version: string | undefined;
  /** Every declared dependency's name, normalised as PEP 503 says. */
  readonly dependencies: ReadonlySet<string>;
  /** The files that declare dependencies: pyproject.toml, requirements.txt. */
  readonly declaredIn: readonly string[];
  /**
   * The file that lists the framework, for the pip note: "requirements.txt"
   * (or the requirements*.txt that lists it), else "pyproject.toml".
   */
  readonly listedIn: string;
  /** The requirements file, when there is one, for pip install -r. */
  readonly requirements: string | undefined;
  readonly packageManager: PythonPackageManager;
  readonly frameworks: readonly PythonFramework[];
  /** The Python to make an environment with: "3.12", or "3.11" (spec §12.6). */
  readonly pythonVersion: string;
}

/** What makes a folder a Python project (ADR-0033 §12). */
export const PYTHON_MARKERS = [
  "pyproject.toml",
  "requirements.txt",
  "setup.py",
  "Pipfile",
] as const;

const FRAMEWORKS: readonly (readonly [PythonFramework["id"], string])[] = [
  ["fastapi", "FastAPI"],
  ["flask", "Flask"],
];

const LOCKFILES: readonly (readonly [string, PythonPackageManager])[] = [
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"],
  ["pdm.lock", "pdm"],
];

const MINIMUM = [3, 11] as const;

export function isPythonFolder(dir: string): boolean {
  return PYTHON_MARKERS.some((marker) => existsSync(join(dir, marker)));
}

export async function readPythonProject(root: string): Promise<PythonProject> {
  const pyproject = await readToml(join(root, "pyproject.toml"));
  const project = table(pyproject?.["project"]);
  const poetry = table(table(pyproject?.["tool"])["poetry"]);
  const requirements: { file: string; pins: Map<string, string> }[] = [];
  for (const file of requirementFiles(root)) {
    requirements.push({
      file,
      pins: requirementsOf(await readFile(join(root, file), "utf8")),
    });
  }
  const fromPyproject = new Map<string, string>([
    ...strings(project["dependencies"]).flatMap((line) => [
      ...requirementsOf(line),
    ]),
    ...Object.entries(table(poetry["dependencies"])).map(
      ([name, spec]) =>
        [normalise(name), exactPin(typeof spec === "string" ? spec : "")] as [
          string,
          string,
        ],
    ),
  ]);
  const pins = new Map([
    ...fromPyproject,
    ...requirements.flatMap((r) => [...r.pins]),
  ]);
  const { packageManager, lockfile } = packageManagerOf(
    root,
    Object.keys(poetry).length > 0,
  );
  const locked =
    lockfile === undefined
      ? new Map<string, string>()
      : await lockedIn(lockfile);
  const frameworks = FRAMEWORKS.filter(([id]) => pins.has(id)).map(
    ([id, name]) => ({
      id,
      name,
      version: locked.get(id) ?? pins.get(id) ?? "",
    }),
  );
  const framework = frameworks[0]?.id;
  const listing = requirements.find(
    (r) => framework !== undefined && r.pins.has(framework),
  );
  return {
    root,
    name: text(project["name"]) ?? text(poetry["name"]),
    version: text(project["version"]) ?? text(poetry["version"]),
    dependencies: new Set(pins.keys()),
    declaredIn: [
      ...(fromPyproject.size > 0 ? ["pyproject.toml"] : []),
      ...requirements.map((r) => r.file),
    ],
    listedIn:
      listing?.file ??
      (fromPyproject.size > 0 || requirements.length === 0
        ? "pyproject.toml"
        : (requirements[0]?.file ?? "requirements.txt")),
    requirements: listing?.file ?? requirements[0]?.file,
    packageManager,
    frameworks,
    pythonVersion: await pythonVersionOf(
      root,
      text(project["requires-python"]),
    ),
  };
}

/**
 * The version as the Detected line shows it: the major version, or major
 * and minor while the major is 0, because FastAPI's 0.x minors are its
 * breaking releases (spec cli-init §12.1).
 */
export function pythonMajorOf(version: string): string {
  const [major, minor] = version.split(".");
  if (major === undefined || major === "") return "";
  return major === "0" && minor !== undefined ? `0.${minor}` : major;
}

/** "flask_SQLAlchemy" → "flask-sqlalchemy" (PEP 503). */
export function normalise(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/gu, "-");
}

/** Each requirement's name, and its exact == pin or "". Extras are ignored. */
export function requirementsOf(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.replace(/\s+#.*$/u, "").trim();
    if (line === "" || line.startsWith("#") || line.startsWith("-")) continue;
    const name = /^([A-Za-z0-9][A-Za-z0-9._-]*)/u.exec(line)?.[1];
    if (name === undefined) continue;
    found.set(normalise(name), exactPin(line.slice(name.length)));
  }
  return found;
}

function exactPin(spec: string): string {
  return (
    /^\s*(?:\[[^\]]*\])?\s*==\s*([0-9][0-9A-Za-z.]*)\s*(?:;.*)?$/u.exec(
      spec,
    )?.[1] ?? ""
  );
}

function requirementFiles(root: string): string[] {
  return readdirSync(root)
    .filter((name) => /^requirements.*\.txt$/u.test(name))
    .sort((a, b) =>
      a === "requirements.txt"
        ? -1
        : b === "requirements.txt"
          ? 1
          : a < b
            ? -1
            : 1,
    );
}

/** The lockfile from the app root up to the repository's top, as ADR-0014 walks. */
function packageManagerOf(
  root: string,
  poetryTable: boolean,
): {
  readonly packageManager: PythonPackageManager;
  readonly lockfile: string | undefined;
} {
  for (let dir = root; ; dir = dirname(dir)) {
    const found = LOCKFILES.find(([file]) => existsSync(join(dir, file)));
    if (found !== undefined)
      return { packageManager: found[1], lockfile: join(dir, found[0]) };
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) break;
  }
  return {
    packageManager: poetryTable ? "poetry" : "pip",
    lockfile: undefined,
  };
}

/** The locked version of each package, by its normalised name. */
async function lockedIn(lockfile: string): Promise<Map<string, string>> {
  const lock = await readToml(lockfile);
  const packages = Array.isArray(lock?.["package"]) ? lock["package"] : [];
  const locked = new Map<string, string>();
  for (const entry of packages) {
    const name = text(table(entry)["name"]);
    const version = text(table(entry)["version"]);
    if (name !== undefined && version !== undefined)
      locked.set(normalise(name), version);
  }
  return locked;
}

/**
 * .python-version's when it names 3.11 or later, else requires-python's
 * lower bound when that is, else 3.11 (spec cli-init §12.6).
 */
async function pythonVersionOf(
  root: string,
  requires: string | undefined,
): Promise<string> {
  const file = join(root, ".python-version");
  const pinned = existsSync(file)
    ? /^(\d+\.\d+)/u.exec((await readFile(file, "utf8")).trim())?.[1]
    : undefined;
  const bound = /^\s*>=?\s*(\d+\.\d+)/u.exec(requires ?? "")?.[1];
  return (
    [pinned, bound].find((v) => v !== undefined && atLeastMinimum(v)) ??
    MINIMUM.join(".")
  );
}

function atLeastMinimum(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > MINIMUM[0] || (major === MINIMUM[0] && minor >= MINIMUM[1]);
}

async function readToml(
  file: string,
): Promise<Record<string, unknown> | undefined> {
  if (!existsSync(file)) return undefined;
  try {
    return parseToml(await readFile(file, "utf8"));
  } catch {
    // A file init can't read declares nothing it can use.
    return undefined;
  }
}

function table(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
