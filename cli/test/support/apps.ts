// Fixture apps for koopla init (ADR-0014 §9): each run gets its own copy in
// a temp folder, with node_modules linked to the CLI's, so the app's imports
// of next, express, drizzle-orm and @koopla/sdk resolve to real types.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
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

/** A copy of a fixture app, or of another copy, ready to run init in. */
export function copyApp(from: string): string {
  const dir = tempDir();
  const source = from.startsWith("/") ? from : join(APPS, from);
  cpSync(source, dir, {
    recursive: true,
    filter: (path) => !path.endsWith("/node_modules"),
  });
  symlinkSync(NODE_MODULES, join(dir, "node_modules"), "dir");
  return dir;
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

/** Runs koopla init in an app, with no terminal, and returns its exit code. */
export async function runInit(
  app: string,
  argv: readonly string[],
): Promise<number> {
  return run(["init", ...argv], VERSION, fakeHost({ cwd: app }), [init]);
}
