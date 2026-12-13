// package.json, the lockfile and tsconfig → Project (ADR-0014 §2), or a
// Python project's files → PythonProject (ADR-0033 §12). Read without
// TypeScript or Python, so the "Detected" line prints before either runs.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import manifestSchema from "@koopla/spec/manifest.schema.json" with { type: "json" };
import {
  isPythonFolder,
  readPythonProject,
  type PythonProject,
} from "./python-project.js";

export type PackageManager = "pnpm" | "npm" | "yarn" | "bun";
export type Language = "TypeScript" | "JavaScript";

export interface Framework {
  readonly id: "next" | "express";
  /** "Next.js" */
  readonly name: string;
  /** "15.2.4": the installed version, or the one package.json asks for. */
  readonly version: string;
  /** "app router" */
  readonly detail?: string;
}

export interface PackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly packageManager?: string;
  readonly scripts: Readonly<Record<string, string>>;
}

export interface Project {
  /** The app's root: the folder with package.json. */
  readonly root: string;
  readonly packageJson: PackageJson;
  /** Every dependency name, dev dependencies included. */
  readonly dependencies: ReadonlySet<string>;
  readonly packageManager: PackageManager;
  readonly language: Language;
  /** The tsconfig.json path, when there is one. */
  readonly tsconfig: string | undefined;
  readonly frameworks: readonly Framework[];
  /** Next.js's app router folder, relative to root: "app" or "src/app". */
  readonly appDir: string | undefined;
}

export type ProjectRead =
  | { readonly kind: "found"; readonly project: Project }
  | { readonly kind: "python"; readonly project: PythonProject }
  /**
   * above: the nearest folder above with a package.json or a Python marker,
   * relative to cwd.
   */
  | { readonly kind: "no-package-json"; readonly above: string | undefined };

const LOCKFILES: readonly (readonly [string, PackageManager])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/**
 * The app in cwd. A folder with package.json and Python markers is a
 * JavaScript app when a JavaScript framework applies, and a Python app when
 * only a Python framework does (ADR-0033 §12).
 */
export async function readProject(cwd: string): Promise<ProjectRead> {
  const javascript = existsSync(join(cwd, "package.json"));
  const python = isPythonFolder(cwd);
  if (!javascript && !python) {
    const above = findUp(
      dirname(cwd),
      (dir) => existsSync(join(dir, "package.json")) || isPythonFolder(dir),
    );
    return {
      kind: "no-package-json",
      above: above === undefined ? undefined : relativeDir(cwd, above),
    };
  }
  if (!javascript)
    return { kind: "python", project: await readPythonProject(cwd) };
  const found = await readJavaScriptProject(cwd);
  if (!python || found.frameworks.length > 0)
    return { kind: "found", project: found };
  const pythonProject = await readPythonProject(cwd);
  return pythonProject.frameworks.length > 0
    ? { kind: "python", project: pythonProject }
    : { kind: "found", project: found };
}

async function readJavaScriptProject(cwd: string): Promise<Project> {
  const file = join(cwd, "package.json");
  const raw = parseObject(await readFile(file, "utf8"));
  const dependencies = new Set([
    ...Object.keys(record(raw["dependencies"])),
    ...Object.keys(record(raw["devDependencies"])),
  ]);
  const ranges = {
    ...record(raw["devDependencies"]),
    ...record(raw["dependencies"]),
  };
  const packageJson: PackageJson = {
    ...stringField(raw, "name"),
    ...stringField(raw, "version"),
    ...stringField(raw, "packageManager"),
    scripts: record(raw["scripts"]),
  };
  const appDir = ["app", join("src", "app")].find((dir) =>
    existsSync(join(cwd, dir)),
  );
  const frameworks: Framework[] = [];
  if (dependencies.has("next")) {
    frameworks.push({
      id: "next",
      name: "Next.js",
      version: await versionOf(cwd, "next", ranges["next"]),
      ...(appDir === undefined ? {} : { detail: "app router" }),
    });
  }
  if (dependencies.has("express")) {
    frameworks.push({
      id: "express",
      name: "Express",
      version: await versionOf(cwd, "express", ranges["express"]),
    });
  }
  const tsconfig = join(cwd, "tsconfig.json");
  return {
    root: cwd,
    packageJson,
    dependencies,
    packageManager: packageManagerOf(cwd, packageJson),
    language: existsSync(tsconfig) ? "TypeScript" : "JavaScript",
    tsconfig: existsSync(tsconfig) ? tsconfig : undefined,
    frameworks,
    appDir: appDir?.split(sep).join("/"),
  };
}

/** The major version, as the "Detected" line shows it: "15". */
export function majorOf(version: string): string {
  return /^\d+/u.exec(version)?.[0] ?? version;
}

const appIdPattern = new RegExp(manifestSchema.$defs.appId.pattern, "u");
const versionPattern = new RegExp(
  manifestSchema.properties.version.pattern,
  "u",
);
const APP_ID_MAX = manifestSchema.$defs.appId.maxLength;

export function isAppId(value: string): boolean {
  return value.length <= APP_ID_MAX && appIdPattern.test(value);
}

/**
 * The app id from package.json's name: the name without its scope when it
 * fits the spec, and otherwise the name made to fit, offered as a default.
 */
export function appIdOf(project: Project): AppIdOf {
  return appIdFrom(project.packageJson.name);
}

export type AppIdOf =
  | { readonly fits: true; readonly id: string }
  | {
      readonly fits: false;
      readonly suggestion: string | undefined;
    };

/** The app id from a project's name: package.json's, or pyproject.toml's. */
export function appIdFrom(projectName: string | undefined): AppIdOf {
  const name = (projectName ?? "").replace(/^@[^/]+\//u, "");
  if (isAppId(name)) return { fits: true, id: name };
  const made = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^[^a-z]+/u, "")
    .slice(0, APP_ID_MAX)
    .replace(/-+$/u, "");
  return { fits: false, suggestion: isAppId(made) ? made : undefined };
}

/** package.json's version when it is semver, and 0.1.0 otherwise. */
export function versionOfApp(project: Project): string {
  return versionFrom(project.packageJson.version);
}

/** A project's version when it is semver, and 0.1.0 otherwise. */
export function versionFrom(version: string | undefined): string {
  return version !== undefined && versionPattern.test(version)
    ? version
    : "0.1.0";
}

/**
 * Where the hub reaches the app in development, at the path ADR-0011 §5
 * mounts the SDK on. The port comes from the dev script, then a literal in
 * listen(), then 3000. Production sets KOOPLA_APP_URL.
 */
export function transportUrlOf(
  project: Project,
  sources: readonly string[],
): string {
  const dev = project.packageJson.scripts["dev"] ?? "";
  const fromScript = /(?:^|\s)(?:-p|--port)[=\s]+(\d{2,5})\b/u.exec(dev)?.[1];
  const fromListen = sources
    .map((source) => /\.listen\(\s*(\d{2,5})\b/u.exec(source)?.[1])
    .find((port) => port !== undefined);
  const port = fromScript ?? fromListen ?? "3000";
  const express =
    project.frameworks.some((f) => f.id === "express") &&
    !project.frameworks.some((f) => f.id === "next");
  return `http://localhost:${port}${express ? "/koopla" : "/api/koopla"}`;
}

function packageManagerOf(cwd: string, pkg: PackageJson): PackageManager {
  const declared = /^(pnpm|npm|yarn|bun)@/u.exec(pkg.packageManager ?? "")?.[1];
  if (declared !== undefined) return declared as PackageManager;
  let found: PackageManager | undefined;
  findUp(cwd, (dir) => {
    found = LOCKFILES.find(([lockfile]) =>
      existsSync(join(dir, lockfile)),
    )?.[1];
    // The workspace root ends the walk: a repository's top.
    return found !== undefined || existsSync(join(dir, ".git"));
  });
  return found ?? "npm";
}

/**
 * Whether a package resolves from the app root: installed in its
 * node_modules or one above, as Node and TypeScript look it up.
 */
export function resolves(root: string, name: string): boolean {
  return installedAt(root, name) !== undefined;
}

/** The folder whose node_modules has the package, from dir upwards. */
function installedAt(dir: string, name: string): string | undefined {
  return findUp(dir, (at) =>
    existsSync(join(at, "node_modules", name, "package.json")),
  );
}

/** The installed version, else the first x.y.z in the range asked for. */
async function versionOf(
  cwd: string,
  name: string,
  range: string | undefined,
): Promise<string> {
  const installed = installedAt(cwd, name);
  if (installed !== undefined) {
    const pkg = parseObject(
      await readFile(
        join(installed, "node_modules", name, "package.json"),
        "utf8",
      ),
    );
    if (typeof pkg["version"] === "string") return pkg["version"];
  }
  return /\d+(?:\.\d+){0,2}/u.exec(range ?? "")?.[0] ?? "";
}

/** The first folder from dir upwards where found() holds. */
function findUp(
  dir: string,
  found: (dir: string) => boolean,
): string | undefined {
  for (let current = dir; ; current = dirname(current)) {
    if (found(current)) return current;
    if (dirname(current) === current) return undefined;
  }
}

function relativeDir(from: string, to: string): string {
  return relative(from, to).split(sep).join("/");
}

function parseObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function record(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function stringField<K extends string>(
  raw: Record<string, unknown>,
  key: K,
): Partial<Record<K, string>> {
  const value = raw[key];
  return typeof value === "string"
    ? ({ [key]: value } as Record<K, string>)
    : {};
}
