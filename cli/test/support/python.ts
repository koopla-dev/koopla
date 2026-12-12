// Python fixture apps and their recorded scans (ADR-0033 §12). init's
// command tests run on a fake host, so its exec answers the scanner's runs
// with what the real scanner printed on the same app, recorded in
// test/fixtures/python/scans/ and kept current by cli/python's tests.
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExecResult } from "../../src/router/index.js";
import { SCAN_MARKER } from "../../src/manifest/index.js";
import { tempDir, write } from "./apps.js";
import type { FakeOptions } from "./host.js";

const FIXTURES = fileURLToPath(new URL("../fixtures/python/", import.meta.url));
const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const ROOT_LOCK = fileURLToPath(new URL("../../../uv.lock", import.meta.url));

interface Recording {
  readonly name: string;
  readonly app: string;
  readonly args: readonly string[];
}

const recordings = (
  JSON.parse(readFileSync(join(FIXTURES, "recordings.json"), "utf8")) as {
    readonly recordings: readonly Recording[];
  }
).recordings;

/**
 * A copy of a Python fixture app, or of examples/invoicer-py, with a
 * .venv/pyvenv.cfg so init finds an environment unless venv is false.
 */
export function copyPythonApp(
  name: string,
  { venv = true }: { readonly venv?: boolean } = {},
): string {
  const dir = tempDir();
  if (name === "invoicer-py") {
    cpSync(join(EXAMPLES, "invoicer-py"), dir, {
      recursive: true,
      filter: (path) => !/\/(?:__pycache__|\.pytest_cache)$/u.test(path),
    });
    // The workspace's lockfile, which the example finds above it in the repo.
    cpSync(ROOT_LOCK, join(dir, "uv.lock"));
  } else {
    cpSync(join(FIXTURES, name), dir, { recursive: true });
  }
  if (venv) write(dir, ".venv/pyvenv.cfg", "home = /usr/bin\n");
  return dir;
}

/** The scanner's output for a document: its marker line. */
export function scanOutput(document: unknown): string {
  return `app output on stderr\n${SCAN_MARKER}${JSON.stringify(document)}\n`;
}

/** A recorded scan's document, by its name in recordings.json. */
export function recorded(name: string): unknown {
  return JSON.parse(
    readFileSync(join(FIXTURES, "scans", `${name}.json`), "utf8"),
  ) as unknown;
}

/**
 * An exec that answers the scanner's runs with an app's recordings: the
 * discovery with <app>.discover, --target with the recording that names it,
 * and a scan with <app>. Any other program, such as uv add, exits 0.
 */
export function recordedScans(
  app: string,
  overrides: {
    /** The documents to answer with instead, by run. */
    readonly discover?: unknown;
    readonly scan?: unknown;
    /** What the interpreter does when it can't start. */
    readonly notStarted?: boolean;
  } = {},
): NonNullable<FakeOptions["exec"]> {
  return (command, args): ExecResult => {
    if (!args.includes("koopla_scan")) return { exitCode: 0, output: "" };
    if (overrides.notStarted === true)
      return { exitCode: 127, output: `spawn ${command} ENOENT\n` };
    if (args.includes("--discover"))
      return {
        exitCode: 0,
        output: scanOutput(overrides.discover ?? recorded(`${app}.discover`)),
      };
    if (overrides.scan !== undefined)
      return { exitCode: 0, output: scanOutput(overrides.scan) };
    const target = args[args.indexOf("--target") + 1];
    const recording = args.includes("--target")
      ? recordings.find(
          (r) =>
            r.name.startsWith(app) &&
            r.args[r.args.indexOf("--target") + 1] === target,
        )
      : recordings.find((r) => r.name === app);
    if (recording === undefined)
      throw new Error(`no recording of ${app} for ${args.join(" ")}`);
    return { exitCode: 0, output: scanOutput(recorded(recording.name)) };
  };
}

/** A scan that stopped, as the scanner reports it. */
export function scanError(error: Record<string, unknown>): unknown {
  return {
    koopla_scan: 1,
    python: typeof error["python"] === "string" ? error["python"] : "3.13.1",
    result: "error",
    error,
  };
}
