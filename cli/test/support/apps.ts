// Fixture apps for koopla init (ADR-0014 §9): each run gets its own copy in
// a temp folder, with node_modules linked to the CLI's, so the app's imports
// of next, express, drizzle-orm and @koopla/sdk resolve to real types.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../../src/cli.js";
import { init } from "../../src/commands/init/index.js";
import { fakeHost } from "./host.js";
import { VERSION } from "./modes.js";

const APPS = fileURLToPath(new URL("../fixtures/apps/", import.meta.url));
const NODE_MODULES = fileURLToPath(
  new URL("../../node_modules", import.meta.url),
);
const made: string[] = [];

/** A new, empty temp folder. Removed by cleanApps(). */
export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "koopla-init-")));
  made.push(dir);
  return dir;
}

/**
 * What a copy's node_modules holds: the CLI's whole node_modules (the
 * default), the CLI's without some packages, as in an app that never added
 * them, or nothing, as in a fresh clone before its install.
 */
export type Modules =
  "linked" | "none" | { readonly without: readonly string[] };

/** A copy of a fixture app, or of another copy, ready to run init in. */
export function copyApp(from: string, modules: Modules = "linked"): string {
  const dir = tempDir();
  const source = from.startsWith("/") ? from : join(APPS, from);
  cpSync(source, dir, {
    recursive: true,
    filter: (path) => !path.endsWith("/node_modules"),
  });
  if (modules === "linked")
    symlinkSync(NODE_MODULES, join(dir, "node_modules"), "dir");
  else if (modules !== "none")
    linkModules(NODE_MODULES, join(dir, "node_modules"), modules.without);
  return dir;
}

/** Links each package in from into to, except the ones left out. */
function linkModules(
  from: string,
  to: string,
  without: readonly string[],
  scope = "",
): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    if (entry.startsWith(".")) continue;
    const name = `${scope}${entry}`;
    if (without.includes(name)) continue;
    if (entry.startsWith("@"))
      linkModules(join(from, entry), join(to, entry), without, `${entry}/`);
    else symlinkSync(realpathSync(join(from, entry)), join(to, entry), "dir");
  }
}

export function cleanApps(): void {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
}

/** Writes a file in an app, creating its folders. */
export function write(app: string, path: string, text: string): void {
  mkdirSync(dirname(join(app, path)), { recursive: true });
  writeFileSync(join(app, path), text);
}

/** Deletes a file or folder in an app. */
export function remove(app: string, path: string): void {
  rmSync(join(app, path), { recursive: true });
}

export function read(app: string, path: string): string {
  return readFileSync(join(app, path), "utf8");
}

/** Changes a file in an app: the old text must be there. */
export function edit(
  app: string,
  path: string,
  old: string,
  replacement: string,
): void {
  const text = read(app, path);
  if (!text.includes(old))
    throw new Error(`${path} has no ${JSON.stringify(old)}`);
  write(app, path, text.replace(old, replacement));
}

/** Changes package.json. */
export function editPackage(
  app: string,
  change: (pkg: Record<string, unknown>) => void,
): void {
  const pkg = JSON.parse(read(app, "package.json")) as Record<string, unknown>;
  change(pkg);
  write(app, "package.json", `${JSON.stringify(pkg, null, 2)}\n`);
}

const SDK_TYPES = fileURLToPath(
  new URL("../../node_modules/@koopla/sdk/dist/index.d.ts", import.meta.url),
);

/**
 * Makes an app depend on @koopla/sdk, and on more packages if given. The SDK
 * finder reads the SDK's types from sdk-js/dist: without them it finds
 * nothing, so this fails loudly instead.
 */
export function addSdk(
  app: string,
  more: Readonly<Record<string, string>> = {},
): void {
  if (!existsSync(SDK_TYPES))
    throw new Error(
      "@koopla/sdk has no types in sdk-js/dist: run make build-sdk first.",
    );
  editPackage(app, (pkg) => {
    pkg["dependencies"] = {
      ...(pkg["dependencies"] as object),
      "@koopla/sdk": "^0.1.0",
      ...more,
    };
  });
}

/** Runs koopla init in an app, with no terminal, and returns its exit code. */
export async function runInit(
  app: string,
  argv: readonly string[],
): Promise<number> {
  return run(["init", ...argv], VERSION, fakeHost({ cwd: app }), [init]);
}
